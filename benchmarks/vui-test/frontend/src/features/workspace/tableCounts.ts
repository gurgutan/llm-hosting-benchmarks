import { useEffect, useRef, useState } from "react";

import { ApiRequestError, isQueryRangeError, type LogExplorerApi } from "../../shared/api/client";
import { countFailure, countFromResponse, type EventCountState } from "../search/eventCount";
import type { SearchExecution } from "../search/execution";

export function useTableCounts(api: LogExplorerApi, execution: SearchExecution | null | undefined,
  filters: readonly string[], pending: boolean | undefined, stale: boolean,
  onRangeFailure?: (reason: unknown, generation: number) => void): ReadonlyMap<string, EventCountState> {
  const scope = JSON.stringify([execution?.generation, execution?.request, execution?.timeRange]);
  const cache = useRef({ scope, counts: new Map<string, EventCountState>() });
  const rangeFailure = useRef(onRangeFailure);
  const registeredScope = useRef<string | null>(null);
  rangeFailure.current = onRangeFailure;
  if (cache.current.scope !== scope) cache.current = { scope, counts: new Map() };
  const baseFilter = execution?.request.filter_clause?.trim() ?? "";
  const customFilters = JSON.stringify([...new Set(filters.map((filter) => filter.trim()))].filter((filter) => filter !== baseFilter).sort());
  const [, redraw] = useState(0);

  useEffect(() => {
    if (!execution?.count || !api.hits || pending || stale || execution.cycle?.signal.aborted) return;
    const controller = new AbortController();
    const counts = cache.current.counts;
    const automatic = registeredScope.current !== scope && Boolean(execution.cycle?.automaticPending);
    registeredScope.current = scope;
    const queue = (JSON.parse(customFilters) as string[]).filter((filter) => !counts.has(filter));
    if (!queue.length) return;
    queue.forEach((filter) => counts.set(filter, { status: "loading" }));
    const finish = execution.cycle?.begin(controller, automatic);
    const abort = () => {
      for (const [filter, count] of counts) {
        if (count.status !== "loading") continue;
        if (execution.cycle?.signal.aborted || automatic && execution.cycle?.automaticCanceled) counts.set(filter, { status: "stale" });
        else counts.delete(filter);
      }
      finish?.();
      redraw((value) => value + 1);
    };
    controller.signal.addEventListener("abort", abort, { once: true });
    const worker = async () => {
      while (queue.length && !controller.signal.aborted) {
        const filter = queue.shift()!;
        let result: EventCountState;
        try {
          const response = await api.hits!({ query: execution.request.query, source_id: execution.snapshot.source_id,
            stream_ids: execution.request.stream_ids, stream_revision: execution.request.stream_revision,
            time_range: execution.timeRange, filter_clause: filter }, controller.signal);
          result = countFromResponse(response, execution.snapshot);
          if (!controller.signal.aborted && result.status === "unavailable") execution.cycle?.reportFailure(new ApiRequestError(result.message!));
        } catch (reason) {
          result = countFailure(reason);
          if (!controller.signal.aborted) execution.cycle?.reportFailure(reason);
          if (!controller.signal.aborted && cache.current.scope === scope && isQueryRangeError(reason)) rangeFailure.current?.(reason, execution.generation);
        }
        if (controller.signal.aborted || cache.current.scope !== scope) return;
        counts.set(filter, result);
        redraw((value) => value + 1);
      }
    };
    void Promise.all([worker(), worker()]).finally(() => {
      controller.signal.removeEventListener("abort", abort);
      finish?.();
    });
    return () => controller.abort();
  }, [api, customFilters, pending, scope, stale, execution?.cycle]);

  const counts = new Map(cache.current.counts);
  if (execution?.count) counts.set(baseFilter, execution.count);
  for (const filter of filters.map((filter) => filter.trim())) {
    const count = counts.get(filter) ?? (execution?.count ? { status: "loading" as const } : undefined);
    if (count) counts.set(filter, pending || stale ? { ...count, status: "stale" } : count);
  }
  return counts;
}
