import { useEffect, useRef, useState } from "react";

import { isQueryRangeError, type EventPageSnapshot, type LogExplorerApi } from "../../shared/api/client";
import type { EventCountState } from "../search/eventCount";
import type { SearchExecution } from "../search/execution";
import type { WidgetSpec } from "./model";
import { useTableCounts } from "./tableCounts";
import { maximumPage, TABLE_PAGE_SIZE } from "./pagination";

export interface TableResult {
  readonly page: number;
  readonly maxPage: number;
  readonly setPage: (page: number) => void;
  readonly status: "loading" | "ready" | "error" | "stale";
  readonly snapshot?: EventPageSnapshot;
  readonly count?: EventCountState;
  readonly message?: string;
}

interface TableQuery { id: string; filter: string; page: number; sortField: string; sortDirection: "ascending" | "descending" }
type LoadedResult = Omit<TableResult, "page" | "setPage" | "maxPage">;

export function useMessageTables(
  api: LogExplorerApi,
  execution: SearchExecution | null | undefined,
  pending: boolean | undefined,
  widgets: readonly WidgetSpec[],
  stale = false,
  onRangeFailure?: (reason: unknown, generation: number) => void,
  maxPageOffset?: number,
): Record<string, TableResult> {
  const maxPage = maximumPage(maxPageOffset);
  const cache = useRef(new Map<string, LoadedResult>());
  const scope = JSON.stringify([execution?.generation, execution?.request, execution?.timeRange]);
  const cacheScope = useRef(scope);
  if (cacheScope.current !== scope) { cache.current = new Map(); cacheScope.current = scope; }
  const [pages, setPages] = useState<Record<string, { key: string; page: number }>>({});
  const tables = widgets.filter((widget) => widget.kind === "message_table").map((widget) => {
    const key = JSON.stringify([scope, widget.query.filterClause, widget.sortField, widget.sortDirection]);
    return { id: widget.id, filter: widget.query.filterClause, sortField: widget.sortField,
      sortDirection: widget.sortDirection, page: Math.min(maxPage, pages[widget.id]?.key === key ? pages[widget.id].page : 1),
      key };
  });
  const projection = JSON.stringify(tables);
  const counts = useTableCounts(api, execution, tables.map(({ filter }) => filter), pending, stale, onRangeFailure);
  const context = JSON.stringify({ projection, generation: execution?.generation, request: execution?.request });
  const [state, setState] = useState<{ context: string; results: Record<string, LoadedResult> }>({ context: "", results: {} });
  const stateRef = useRef(state);
  stateRef.current = state;
  const generation = useRef<number | null>(null);
  const registeredGeneration = useRef<number | null>(null);
  const rangeFailure = useRef(onRangeFailure);
  rangeFailure.current = onRangeFailure;
  generation.current = execution?.generation ?? null;
  useEffect(() => {
    if (!execution || execution.cycle?.signal.aborted) return;
    const controller = new AbortController();
    const tables = JSON.parse(projection) as TableQuery[];
    if (stale) {
      controller.abort();
      setState((current) => ({ context, results: Object.fromEntries(tables.map((table) => {
        const previous = current.results[table.id] ?? cache.current.get(tableKey(table));
        return [table.id, previous ? { ...previous, status: "stale" as const } : { status: "stale" as const }];
      })) }));
      return () => controller.abort();
    }
    if (pending) return () => controller.abort();
    const automatic = registeredGeneration.current !== execution.generation && Boolean(execution.cycle?.automaticPending);
    registeredGeneration.current = execution.generation;
    const previousResults = stateRef.current.results;
    setState({ context, results: Object.fromEntries(tables.map((table) => [table.id,
      cache.current.get(tableKey(table)) ?? reusablePage(execution, table) ?? preservedResult(previousResults[table.id]) ?? { status: "loading" }])) });
    const finish = tables.length ? execution.cycle?.begin(controller, automatic) : undefined;
    const abort = () => {
      if (!automatic || !execution.cycle?.automaticCanceled || generation.current !== execution.generation) return;
      setState((current) => current.context !== context ? current : { ...current,
        results: Object.fromEntries(Object.entries(current.results).map(([id, result]) =>
          [id, result.status === "loading" ? { ...result, status: "stale" as const } : result])) });
    };
    controller.signal.addEventListener("abort", abort, { once: true });
    void loadTables(api, execution, tables, cache.current, previousResults, controller.signal, (results) =>
      setState((current) => ({ context, results: { ...current.results, ...results } })),
      (reason) => {
        if (generation.current === execution.generation) rangeFailure.current?.(reason, execution.generation);
      }).finally(() => { controller.signal.removeEventListener("abort", abort); finish?.(); });
    return () => controller.abort();
  }, [api, context, pending, projection, stale]);
  if (!execution) return {};
  return Object.fromEntries(tables.map((table) => [table.id, {
    ...(state.context === context ? state.results[table.id] : reusablePage(execution, table) ?? { status: "loading" as const }),
    status: stale ? "stale" : state.context === context ? state.results[table.id]?.status ?? "loading" : reusablePage(execution, table)?.status ?? "loading",
    count: counts.get(table.filter.trim()),
    page: table.page,
    maxPage,
    setPage: (page: number) => {
      if (!Number.isFinite(page)) return;
      setPages((current) => ({ ...current,
        [table.id]: { key: table.key, page: Math.min(maxPage, Math.max(1, Math.floor(page))) } }));
    },
  }]));
}

async function loadTables(api: LogExplorerApi, execution: SearchExecution, tables: TableQuery[], cache: Map<string, LoadedResult>,
  previousResults: Record<string, LoadedResult>,
  signal: AbortSignal, publish: (results: Record<string, LoadedResult>) => void,
  onRangeFailure: (reason: unknown) => void) {
  const groups = new Map<string, TableQuery[]>();
  tables.forEach((table) => {
    const key = tableKey(table);
    groups.set(key, [...(groups.get(key) ?? []), table]);
  });
  const queue = [...groups.values()];
  const worker = async () => {
    while (queue.length && !signal.aborted) {
      const group = queue.shift()!;
      const key = tableKey(group[0]);
      const previous = group.map(({ id }) => previousResults[id]).find((item) => item?.snapshot);
      const result = cache.get(key) ?? reusablePage(execution, group[0]) ?? await queryTable(api, execution, group[0], previous, signal, onRangeFailure);
      if (!signal.aborted) {
        if (result.status === "ready") cache.set(key, result);
        if (cache.size > 100) cache.delete(cache.keys().next().value!);
        publish(Object.fromEntries(group.map(({ id }) => [id, result])));
      }
    }
  };
  await Promise.all([worker(), worker()]);
}

async function queryTable(api: LogExplorerApi, execution: SearchExecution, table: TableQuery, previous: LoadedResult | undefined,
  signal: AbortSignal,
  onRangeFailure: (reason: unknown) => void): Promise<LoadedResult> {
  try {
    const request = { ...execution.request, source_id: execution.snapshot.source_id, time_range: execution.timeRange,
      filter_clause: table.filter, limit: TABLE_PAGE_SIZE, offset: (table.page - 1) * TABLE_PAGE_SIZE,
      sort_field: table.sortField, sort_direction: table.sortDirection };
    const snapshot = api.page ? await api.page(request, signal) : await api.search(request, signal);
    if (!signal.aborted) execution.cycle?.reportSnapshot(snapshot);
    return { status: "ready", snapshot };
  } catch (reason) {
    if (!signal.aborted) execution.cycle?.reportFailure(reason);
    if (isQueryRangeError(reason)) {
      if (!signal.aborted) onRangeFailure(reason);
      return previous?.snapshot
        ? { ...previous, status: "stale", message: reason.message }
        : { status: "stale", message: reason.message };
    }
    return { status: "error", message: reason instanceof Error ? reason.message : "Не удалось загрузить таблицу" };
  }
}

function reusablePage(execution: SearchExecution, table: TableQuery): LoadedResult | undefined {
  const request = execution.pageRequest;
  if (!request || table.page !== 1 || request.limit !== 100 || request.offset !== 0
    || (request.filter_clause?.trim() ?? "") !== table.filter.trim()
    || request.sort_field !== table.sortField || request.sort_direction !== table.sortDirection) return;
  return { status: "ready", snapshot: execution.snapshot };
}

function tableKey(table: TableQuery): string {
  return JSON.stringify([table.filter.trim(), table.page, table.sortField, table.sortDirection]);
}

function preservedResult(result: LoadedResult | undefined): LoadedResult | undefined {
  return result?.snapshot ? { ...result, status: "stale" } : undefined;
}
