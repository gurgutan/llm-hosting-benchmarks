import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from "react";

import { ApiRequestError, isQueryRangeError, type AggregateBatchSnapshot, type EventPageSnapshot, type LogExplorerApi, type QueryLimits } from "../../shared/api/client";
import { createIdentifier } from "../../shared/identifiers";
import type { SearchExecution } from "../search/execution";
import { canReuseEventCount, waitForEventCount, type EventCountState } from "../search/eventCount";
import type { SearchUiState } from "../search/urlState";
import {
  type AggregatorKind,
  type FieldProfile,
  type FieldValueKind,
  type SearchWorkspace,
  type WidgetSpec,
} from "./model";
import { createPreset, type WidgetPresetKind } from "./presets";
import { workspaceReducer, type WorkspaceAction } from "./reducer";
import { useMessageTables } from "./messageTables";
import type { WidgetPreviewResult } from "./editor";
import type { AggregateRenderResult } from "./renderers";
import { useWorkspacePersistence } from "./persistence";
import { requiresPercentileConfirmation } from "./compatibility";
import type { ExecutedTimeRange } from "./autoInterval";

interface WorkspaceControllerInput {
  readonly api: LogExplorerApi;
  readonly initialWorkspace?: SearchWorkspace;
  readonly query: string;
  readonly streamIds?: readonly string[];
  readonly streamRevision?: string;
  readonly sourceId?: string;
  readonly queryLimits?: QueryLimits;
  readonly persistenceError?: string;
  readonly accessControlEnabled?: boolean;
  readonly permissions?: readonly string[];
  readonly timeRange: SearchUiState["timeRange"];
  readonly snapshot: EventPageSnapshot | null;
  readonly execution: SearchExecution | null;
  readonly executionPending?: boolean;
  readonly executionStale?: boolean;
  readonly onRangeFailure?: (reason: unknown, generation: number) => void;
  readonly availableFields: readonly string[];
  readonly initialFields: readonly string[];
  readonly refreshSeconds: number;
  readonly onRestore?: (workspace: SearchWorkspace) => void;
}

export interface WorkspaceController extends ReturnType<typeof useWorkspacePersistence> {
  readonly executedTimeRange?: ExecutedTimeRange;
  readonly workspace: SearchWorkspace;
  readonly executedQuery: string;
  readonly aggregateMaxGroups?: number;
  readonly previewContextKey: string;
  readonly results: Readonly<Record<string, AggregateRenderResult>>;
  readonly tableResults: ReturnType<typeof useMessageTables>;
  readonly dirty: boolean;
  readonly isInitialWorkspace: boolean;
  dispatch(action: WorkspaceAction): void;
  addWidget(widget: WidgetSpec): void;
  addPreset(kind: WidgetPresetKind): void;
  preview(widget: WidgetSpec): Promise<WidgetPreviewResult>;
}

export function useWorkspaceController(input: WorkspaceControllerInput): WorkspaceController {
  const [workspace, rawDispatch] = useReducer(workspaceReducer, input, (initial) => initial.initialWorkspace ?? createWorkspace(initial.initialFields));
  const [dirty, setDirty] = useState(false);
  const [isInitialWorkspace, setIsInitialWorkspace] = useState(!input.initialWorkspace);
  const [results, setResults] = useState<Record<string, AggregateRenderResult>>({});
  const persistence = useWorkspacePersistence(input.api.workspaces, workspace, (restored) => {
    setIsInitialWorkspace(false);
    input.onRestore?.(restored);
    rawDispatch({ type: "replace", workspace: restored });
    setDirty(false);
  }, (saved) => {
    setIsInitialWorkspace(false);
    rawDispatch({ type: "replace", workspace: saved });
    setDirty(false);
  }, input.persistenceError, input.accessControlEnabled, input.permissions);
  const { setPersistenceStatus } = persistence;
  const previewRequest = useRef<AbortController | null>(null);
  const aggregateRequest = useRef<AbortController | null>(null);
  const executionGeneration = useRef<number | null>(null);
  executionGeneration.current = input.execution?.generation ?? null;
  const completedExecution = useRef<{ contextKey: string; widgetKeys: Record<string, string> } | null>(null);
  const registeredGeneration = useRef<number | null>(null);

  const dispatch = useCallback((action: WorkspaceAction) => {
    if (!persistence.canEdit) return;
    setIsInitialWorkspace(false);
    rawDispatch(action);
    setDirty(true);
  }, [persistence.canEdit]);

  useEffect(() => {
    if (!persistence.canEdit) return;
    const next = synchronizeWorkspace(workspace, input);
    if (next !== workspace) {
      rawDispatch({ type: "replace", workspace: next });
      setDirty(true);
    }
  }, [input.availableFields, input.initialFields, input.query, input.streamIds, input.streamRevision, input.sourceId, input.refreshSeconds, input.snapshot, input.timeRange, persistence.canEdit, workspace]);

  const projection = useMemo(() => executionProjection({ ...workspace, query: input.execution?.request.query ?? "" }, input.execution), [workspace, input.execution]);
  const projectionKey = useMemo(() => JSON.stringify(projection), [projection]);
  const timeRangeKey = JSON.stringify(input.execution?.timeRange);
  const snapshotKey = input.execution?.generation ?? null;

  useEffect(() => {
    if (!input.execution) {
      completedExecution.current = null;
      setResults({});
      return undefined;
    }
    if (input.executionStale) {
      aggregateRequest.current?.abort();
      setResults((current) => staleResults(current));
      return undefined;
    }
    if (input.executionPending || input.execution.cycle?.signal.aborted) return undefined;
    const generation = input.execution.generation;
    const automatic = registeredGeneration.current !== generation && Boolean(input.execution.cycle?.automaticPending);
    registeredGeneration.current = generation;
    if (!input.api.aggregate || !projection.widgets.length) return undefined;
    const contextKey = JSON.stringify({ query: projection.query, timeRange: input.execution.timeRange, snapshot: snapshotKey });
    const widgetKeys = Object.fromEntries(projection.widgets.map((widget) => [widget.widget_id, JSON.stringify(widget)]));
    const previous = completedExecution.current;
    const changed = previous?.contextKey === contextKey
      ? projection.widgets.filter((widget) => previous.widgetKeys[widget.widget_id] !== widgetKeys[widget.widget_id])
      : projection.widgets;
    setResults((current) => Object.fromEntries(Object.entries(current).filter(([id]) => projection.widgets.some((widget) => widget.widget_id === id))));
    if (!changed.length) return undefined;
    aggregateRequest.current?.abort();
    const controller = new AbortController();
    aggregateRequest.current = controller;
    const cycle = input.execution.cycle;
    const finish = cycle?.begin(controller, automatic);
    setResults((current) => loadingResults(current, changed.map(({ widget_id }) => widget_id)));
    const abort = () => {
      if (!automatic || !cycle?.automaticCanceled || aggregateRequest.current !== controller
        || executionGeneration.current !== generation) return;
      setResults((current) => ({ ...current, ...Object.fromEntries(changed
        .filter(({ widget_id }) => current[widget_id]?.status === "loading")
        .map(({ widget_id }) => [widget_id, { ...current[widget_id], status: "stale" as const }])) }));
    };
    controller.signal.addEventListener("abort", abort, { once: true });
    void input.api.aggregate({
      query: projection.query,
      source_id: input.execution.request.source_id,
      stream_ids: input.execution.request.stream_ids,
      stream_revision: input.execution.request.stream_revision,
      time_range: input.execution.timeRange,
      widgets: changed,
    }, controller.signal).then((response) => {
      if (controller.signal.aborted || aggregateRequest.current !== controller) return;
      response.results.forEach((result) => {
        if (result.status === "error") cycle?.reportFailure(new ApiRequestError(result.message, { code: result.code, retryable: result.retryable }));
      });
      completedExecution.current = { contextKey, widgetKeys };
      const rangeFailure = response.results.find((result) => result.status === "error" && isRangeCode(result.code));
      setResults((current) => ({ ...current, ...Object.fromEntries(response.results.map((result) => result.status === "ready"
        ? [result.widget_id, renderReadyAggregate(result)]
        : [result.widget_id, failedAggregateResult(current[result.widget_id], aggregationErrorMessage(result, input.queryLimits?.aggregate_max_groups), isRangeCode(result.code))])) }));
      if (rangeFailure && rangeFailure.status === "error" && executionGeneration.current === generation) {
        input.onRangeFailure?.(new ApiRequestError(aggregationErrorMessage(rangeFailure), { status: 400, code: rangeFailure.code, retryable: rangeFailure.retryable }), generation);
      }
    }).catch((reason: unknown) => {
      if (controller.signal.aborted) return;
      cycle?.reportFailure(reason);
      const message = reason instanceof Error ? reason.message : "Не удалось выполнить агрегации";
      const rangeFailure = isQueryRangeError(reason);
      setResults((current) => ({ ...current, ...Object.fromEntries(changed.map(({ widget_id }) => [widget_id, failedAggregateResult(current[widget_id], message, rangeFailure)])) }));
      if (rangeFailure && executionGeneration.current === generation) input.onRangeFailure?.(reason, generation);
    }).finally(() => { controller.signal.removeEventListener("abort", abort); finish?.(); });
    return () => controller.abort();
  }, [input.api, input.executionPending, input.executionStale, input.onRangeFailure, projectionKey, snapshotKey, timeRangeKey]);

  useEffect(() => {
    previewRequest.current?.abort();
    return () => previewRequest.current?.abort();
  }, [snapshotKey, input.executionPending, input.executionStale]);
  useEffect(() => () => aggregateRequest.current?.abort(), []);

  function addWidget(widget: WidgetSpec) {
    dispatch({ type: "prepend", widget });
    setPersistenceStatus(null);
  }

  function addPreset(kind: WidgetPresetKind) {
    try {
      const widget = createPreset(kind, {
        id: `widget-${createIdentifier()}`,
        fields: workspace.fieldProfiles,
      });
      addWidget(widget);
    } catch (error) {
      setPersistenceStatus(error instanceof Error ? error.message : "Не удалось добавить виджет");
    }
  }

  async function preview(widget: WidgetSpec): Promise<WidgetPreviewResult> {
    if (!input.execution || input.executionPending) return { status: "error", rows: [], message: "Сначала выполните поиск" };
    if (input.executionStale) return { status: "stale", rows: [], message: "Выполните поиск снова: предыдущий результат устарел" };
    const controller = new AbortController();
    previewRequest.current?.abort();
    previewRequest.current = controller;
    if (widget.kind === "message_table") {
      let response;
      try {
        const request = { ...input.execution.request, source_id: input.execution.snapshot.source_id,
          time_range: input.execution.timeRange, filter_clause: widget.query.filterClause, limit: 100, offset: 0,
          sort_field: widget.sortField, sort_direction: widget.sortDirection,
        };
        response = input.api.page ? await input.api.page(request, controller.signal) : await input.api.search(request, controller.signal);
      } catch (reason) {
        if (!controller.signal.aborted && isQueryRangeError(reason)) input.onRangeFailure?.(reason, input.execution.generation);
        throw reason;
      }
      if (controller.signal.aborted) throw new Error("Предпросмотр отменён: изменился поиск");
      return { status: "ready", rows: [], logs: response.logs };
    }
    if (canReuseEventCount(widget, input.execution) && input.execution.count) {
      const count = input.execution.count.status === "loading"
        ? input.execution.countSettled ? await waitForEventCount(input.execution.countSettled, controller.signal)
          : { status: "unavailable" as const, message: "Подсчёт ещё выполняется. Повторите предпросмотр" }
        : input.execution.count;
      if (controller.signal.aborted) throw new Error("Предпросмотр отменён: изменился поиск");
      return countResult(widget, count);
    }
    if (!input.api.aggregate) return { status: "error", rows: [], message: "Aggregate API недоступен" };
    const projected = executionProjection({ ...workspace, query: input.execution.request.query, widgets: [widget] }).widgets[0];
    if (!projected) return { status: "error", rows: [], message: "Preview не содержит aggregation spec" };
    let response;
    try {
      response = await input.api.aggregate({
        query: input.execution.request.query,
        source_id: input.execution.request.source_id,
        stream_ids: input.execution.request.stream_ids,
        stream_revision: input.execution.request.stream_revision,
        time_range: input.execution.timeRange,
        widgets: [projected],
      }, controller.signal);
    } catch (reason) {
      if (!controller.signal.aborted && isQueryRangeError(reason)) input.onRangeFailure?.(reason, input.execution.generation);
      throw reason;
    }
    if (controller.signal.aborted) throw new Error("Предпросмотр отменён: изменился поиск");
    const result = response.results[0];
    if (!result || result.status === "error") {
      if (result && result.status === "error" && isRangeCode(result.code)) {
        input.onRangeFailure?.(new ApiRequestError(aggregationErrorMessage(result), { status: 400, code: result.code, retryable: result.retryable }), input.execution.generation);
      }
      return { status: "error", rows: [], message: result ? aggregationErrorMessage(result, input.queryLimits?.aggregate_max_groups) : "Предпросмотр не вернул результат" };
    }
    return renderReadyAggregate(result);
  }

  const onTableRangeFailure = useCallback((reason: unknown, generation: number) => {
      if (executionGeneration.current === generation) input.onRangeFailure?.(reason, generation);
  }, [input.onRangeFailure]);
  const tableResults = useMessageTables(input.api, input.execution, input.executionPending, workspace.widgets,
    Boolean(input.executionStale), onTableRangeFailure, input.queryLimits?.max_page_offset);
  useEffect(() => {
    if (!input.executionPending) input.execution?.cycle?.seal();
  });
  const previewContextKey = JSON.stringify([input.sourceId ?? workspace.sourceId, input.execution?.generation, input.execution?.request, input.execution?.timeRange, input.executionPending, input.executionStale]);
  const visibleCount = input.execution?.count && (input.executionStale || input.executionPending)
    ? { ...input.execution.count, status: "stale" as const } : input.execution?.count;
  const countResults = visibleCount ? Object.fromEntries(workspace.widgets
    .filter((widget): widget is Extract<WidgetSpec, { kind: "aggregation" }> => widget.kind === "aggregation" && canReuseEventCount(widget, input.execution!))
    .map((widget) => [widget.id, countResult(widget, visibleCount)])) : {};
  return { ...persistence, workspace, aggregateMaxGroups: input.queryLimits?.aggregate_max_groups, executedTimeRange: input.execution?.timeRange, previewContextKey, executedQuery: input.execution?.request.query ?? "", results: { ...results, ...countResults }, tableResults, dirty, isInitialWorkspace, dispatch, addPreset, addWidget, preview };
}

function createWorkspace(initialFields: readonly string[]): SearchWorkspace {
  const names = [...new Set(["_time", "_msg", ...initialFields])];
  const fieldProfiles = names.map((fieldName, order) => createProfile(fieldName, order));
  const base: SearchWorkspace = {
    timeZone: "browser",
    schemaVersion: 1,
    workspaceId: "default-workspace",
    title: "Статистика лэйблов",
    sourceId: "victorialogs",
    query: "",
    timeRange: { preset: "15m", startIso: null, endIso: null },
    refreshPolicy: "manual",
    fieldProfiles,
    widgets: [],
  };
  const table = createPreset("message_table", { id: "message-table", fields: fieldProfiles });
  if (table.kind !== "message_table") throw new Error("Message table preset expected");
  return {
    ...base,
    widgets: [
      createPreset("message_count", { id: "message-count", fields: fieldProfiles }),
      { ...table, columns: [...new Set(["_time", ...initialFields])].filter((field) => field !== "_msg") },
    ],
  };
}

function synchronizeWorkspace(workspace: SearchWorkspace, input: WorkspaceControllerInput) {
  const names = new Set(input.availableFields);
  input.snapshot?.logs.forEach((event) => Object.keys(event).forEach((field) => names.add(field)));
  const existing = new Set(workspace.fieldProfiles.map(({ fieldName }) => fieldName));
  const nextOrder = workspace.fieldProfiles.reduce((next, profile) => Math.max(next, profile.order + 1), 0);
  const additions = [...names].filter((field) => !existing.has(field)).map((field, index) =>
    createProfile(field, nextOrder + index, observedKind(field, input.snapshot?.logs)));
  const profiles = workspace.fieldProfiles.map((profile) => enrichProfile(profile, input.snapshot?.logs));
  const profilesChanged = profiles.some((profile, index) => profile !== workspace.fieldProfiles[index]);
  const timeRange = toWorkspaceRange(input.timeRange);
  const sourceId = input.sourceId ?? input.snapshot?.source_id ?? workspace.sourceId;
  const refreshPolicy = input.refreshSeconds > 0 ? `${input.refreshSeconds}s` : "manual";
  if (!additions.length && !profilesChanged && workspace.query === input.query
    && JSON.stringify(workspace.streamIds ?? []) === JSON.stringify(input.streamIds ?? []) && workspace.streamRevision === input.streamRevision
    && workspace.sourceId === sourceId && workspace.refreshPolicy === refreshPolicy
    && equalRange(workspace.timeRange, timeRange)) return workspace;
  return {
    ...workspace,
    query: input.query,
    streamIds: input.streamIds,
    streamRevision: input.streamRevision,
    timeRange,
    sourceId,
    refreshPolicy,
    fieldProfiles: [...profiles, ...additions],
  };
}

function executionProjection(workspace: SearchWorkspace, execution?: SearchExecution | null) {
  return {
    query: workspace.query,
    widgets: workspace.widgets.filter((widget): widget is Extract<WidgetSpec, { kind: "aggregation" }> => widget.kind === "aggregation" && !requiresPercentileConfirmation(widget)
      && (!execution || !canReuseEventCount(widget, execution))).map((widget) => ({
      widget_id: widget.id,
      filter_clause: widget.query.filterClause,
      data: {
        groupings: widget.data.groupings.map((item) => ({ id: item.id, kind: item.kind, field_name: item.fieldName, interval: item.interval })),
        metrics: widget.data.metrics.map((item) => ({ id: item.id, aggregator: item.aggregator, field_name: item.fieldName, percentile: item.percentile, exclude_empty: item.excludeEmpty ?? true })),
        sort: widget.data.sort.map((item) => ({ target_id: item.targetId, direction: item.direction })),
        row_limit: widget.data.groupings.some((group) => group.kind === "time") ? null : widget.data.rowLimit,
      },
    })),
  };
}

function countResult(widget: Extract<WidgetSpec, { kind: "aggregation" }>, count: EventCountState): AggregateRenderResult {
  if (count.status === "ready" && count.hits) return { status: "ready", rows: [{ [widget.data.metrics[0].id]: count.hits.total }] };
  if (count.status === "unavailable") return { status: "error", rows: [], message: `Количество недоступно${count.message ? `: ${count.message}` : ""}` };
  return { status: count.status === "stale" ? "stale" : "loading", rows: [], message: count.status === "stale" ? "Количество устарело" : "Загрузка количества…" };
}

function loadingResults(current: Record<string, AggregateRenderResult>, ids: readonly string[]) {
  return Object.fromEntries(ids.map((id): [string, AggregateRenderResult] => [id, current[id]
    ? { ...current[id], status: "stale" as const }
    : { status: "loading", rows: [] }]));
}

function staleResults(current: Record<string, AggregateRenderResult>) {
  return Object.fromEntries(Object.entries(current).map(([id, result]) => [id, { ...result, status: "stale" as const }]));
}

function renderReadyAggregate(
  result: Extract<AggregateBatchSnapshot["results"][number], { status: "ready" }>,
): AggregateRenderResult {
  return {
    status: result.truncated ? "partial" : "ready",
    rows: result.rows.map(({ values }) => values),
    truncated: result.truncated,
    totalGroups: result.total_groups,
    timeIntervals: result.time_intervals,
  };
}

function failedAggregateResult(previous: AggregateRenderResult | undefined, message: string, stale: boolean): AggregateRenderResult {
  if (stale && previous) return { ...previous, status: "stale", message };
  return { status: stale ? "stale" : "error", rows: [], message };
}

function isRangeCode(code: string): boolean {
  return code === "QUERY_RANGE_INVALID" || code === "QUERY_RANGE_EXCEEDED";
}

function createProfile(fieldName: string, order: number, kind: FieldValueKind = fieldName === "_time" ? "timestamp" : "string"): FieldProfile {
  return {
    fieldName,
    displayName: fieldName,
    observedKind: kind,
    usageKind: kind,
    formatterHint: null,
    unit: null,
    visible: true,
    order,
    allowedAggregators: compatibleAggregators(kind),
  };
}

function enrichProfile(profile: FieldProfile, logs: EventPageSnapshot["logs"] | undefined): FieldProfile {
  if (profile.observedKind !== "string" || profile.usageKind !== "string") return profile;
  const generated = createProfile(profile.fieldName, profile.order);
  if (profile.displayName !== generated.displayName || profile.formatterHint !== null || profile.unit !== null
    || !profile.visible || profile.allowedAggregators.join() !== generated.allowedAggregators.join()) return profile;
  const kind = observedKind(profile.fieldName, logs);
  return kind === "string" ? profile : createProfile(profile.fieldName, profile.order, kind);
}

function observedKind(fieldName: string, logs: EventPageSnapshot["logs"] | undefined): FieldValueKind {
  if (fieldName === "_time") return "timestamp";
  if (fieldName === "_msg") return "string";
  const values = logs?.map((event) => event[fieldName]).filter((value) => value !== null && value !== undefined && value !== "") ?? [];
  if (!values.length) return "string";
  const numbers = values.map(numericValue).filter((value): value is number => value !== null);
  if (numbers.length) return numbers.every(Number.isInteger) ? "integer" : "float";
  if (values.every((value) => typeof value === "boolean")) return "boolean";
  if (values.every((value) => typeof value === "object")) return "json";
  return "string";
}

function numericValue(value: unknown): number | null {
  if (typeof value !== "number" && typeof value !== "string") return null;
  if (typeof value === "string" && !/^[+-]?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?$/.test(value)) return null;
  const number = Number(value);
  return Number.isFinite(number) && (!Number.isInteger(number) || Number.isSafeInteger(number)) ? number : null;
}

function compatibleAggregators(kind: FieldValueKind): readonly AggregatorKind[] {
  if (["integer", "float", "duration_ms"].includes(kind)) return ["count", "sum", "avg", "min", "max", "percentile", "cardinality"];
  if (kind === "timestamp") return ["count", "min", "max", "cardinality"];
  if (kind === "json") return ["count"];
  return ["count", "cardinality"];
}

function toWorkspaceRange(range: SearchUiState["timeRange"]) {
  if (range.type === "relative") {
    if (typeof range.from === "string" && typeof range.until === "string") {
      return {
        preset: null,
        startIso: null,
        endIso: null,
        relativeFrom: range.from,
        relativeUntil: range.until,
      };
    }
    return { preset: range.duration ?? "15m", startIso: null, endIso: null };
  }
  return { preset: null, startIso: range.start, endIso: range.end };
}

function equalRange(left: SearchWorkspace["timeRange"], right: SearchWorkspace["timeRange"]) {
  return left.preset === right.preset && left.startIso === right.startIso && left.endIso === right.endIso
    && (left.relativeFrom ?? null) === (right.relativeFrom ?? null)
    && (left.relativeUntil ?? null) === (right.relativeUntil ?? null);
}

function aggregationErrorMessage(error: { code: string; message: string }, maxGroups?: number) {
  if (error.code === "AGGREGATION_GROUPS_EXCEEDED") return maxGroups === undefined ? error.message : `Превышен предел ${maxGroups} групп. Сузьте фильтр или диапазон времени.`;
  if (error.code === "AGGREGATION_ROW_LIMIT_EXCEEDED") return maxGroups === undefined ? error.message : `Количество строк превышает предел ${maxGroups}. Уменьшите количество строк.`;
  const budgetMessages: Readonly<Record<string, string>> = {
    INVALID_AGGREGATION_QUERY: "Агрегация требует полного фильтра LogsQL без query options и завершающего разделителя.",
    UNSUPPORTED_AGGREGATION_QUERY: "Агрегация поддерживает фильтры LogsQL без query options, меняющих временные границы.",
    AGGREGATION_SCOPE_REQUIRED: 'Группировка по полю требует конечного набора значений. Задайте точный фильтр LogsQL для каждого поля, например level:in("INFO","WARN"), в запросе workspace или фильтре виджета. Поддерживаются текстовые значения с латинской буквы, пустое значение и строки JSON-массивов; числовые, IP/time значения и wildcard-поля пока не поддерживаются.',
    AGGREGATION_SERIES_EXCEEDED: "Превышен бюджет серий. Сузьте фильтр или диапазон времени.",
    AGGREGATION_HEAVY_RANGE_EXCEEDED: "Диапазон для percentile/cardinality превышает допустимый предел. Сузьте диапазон времени.",
    AGGREGATION_CARDINALITY_SCOPE_REQUIRED: 'Cardinality требует конечного набора значений поля метрики. Задайте точный фильтр LogsQL, например service:in("api","worker"). Числовые, IP/time значения и wildcard-поля пока не поддерживаются.',
    AGGREGATION_CARDINALITY_EXCEEDED: "Превышен бюджет различных значений cardinality или источник нарушил точный фильтр. Сократите набор значений поля метрики; частичный результат недоступен.",
    AGGREGATION_BUSY: "Очередь тяжёлых агрегаций заполнена. Дождитесь завершения других виджетов и повторите запрос.",
    AGGREGATION_CAPACITY_UNAVAILABLE: "Тяжёлая агрегация недоступна: для неё нужны минимум два слота транспорта. Проверьте настройки сервера.",
    AGGREGATION_SCOPE_VIOLATION: "Источник вернул категорию за пределами точного фильтра. Частичный результат недоступен; проверьте источник и фильтр.",
  };
  if (budgetMessages[error.code]) return budgetMessages[error.code];
  if (error.code === "UPSTREAM_RESPONSE_TOO_LARGE") return "Объём результата превысил техническое ограничение. Сузьте диапазон или фильтр, либо увеличьте шаг времени.";
  if (["UPSTREAM_TIMEOUT", "AGGREGATION_TIMEOUT"].includes(error.code)) return "Время выполнения агрегации истекло. Сузьте диапазон или фильтр и повторите запрос.";
  return error.message;
}
