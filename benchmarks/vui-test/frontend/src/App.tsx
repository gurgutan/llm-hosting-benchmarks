import { TimezoneContext } from "./shared/timezoneContext";
import { resolveTimezone } from "./shared/timezone";
import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from "react";

import {
  absoluteDraftFromRange,
  type AbsoluteRangeDraft,
} from "./features/search/timeRange";
import { decodeSearchState, encodeSearchState, type SearchUiState } from "./features/search/urlState";
import { appendFieldQuery, exactFieldQuery } from "./features/search/drilldown";
import { createTableTransfer, decodeTableTransfer, encodeTableTransfer, eventWindow, openSessionTableTransfer, readSessionTableTransfer, transferSearchState } from "./features/search/tableTransfer";
import { useAuth } from "./features/auth/AuthGate";
import { useSearchExecution } from "./features/search/execution";
import { useRefreshScheduler } from "./features/search/refresh";
import { queryRangeError } from "./features/search/queryLimits";
import { LogExplorerView } from "./features/search/view";
import { ExportControl } from "./features/search/ExportControl";
import { useSearchSuggestions } from "./features/suggestions/suggestions";
import { switchWorkspaceSource } from "./features/workspace/sourceScope";
import { useWorkspaceController } from "./features/workspace/controller";
import type { FieldValueKind, MessageTableWidgetSpec, SearchWorkspace } from "./features/workspace/model";
import {
  apiClient,
  isQueryRangeError,
  type ContextSnapshot,
  type LogExplorerApi,
  type QueryLimits,
  type SourceCatalog,
} from "./shared/api/client";

interface AppProps {
  api?: LogExplorerApi;
}

export function App({ api = apiClient }: AppProps) {
  const auth = useAuth();
  const permissions = auth.snapshot?.permissions;
  const canSearch = !auth.enabled || Boolean(permissions?.includes("search.read"));
  const canExport = !auth.enabled || Boolean(permissions?.includes("search.export"));
  const [backendVersion, setBackendVersion] = useState<string | null | undefined>(undefined);
  const [transfer] = useState(() => auth.enabled
    ? readSessionTableTransfer(window.location.hash, auth.snapshot?.session_id ?? null)
    : decodeTableTransfer(window.location.hash));
  const [initialState] = useState(() => transfer.status === "ready" ? transferSearchState(transfer.transfer) : decodeSearchState(auth.enabled ? "" : window.location.hash));
  const [workspaceLinkPending, setWorkspaceLinkPending] = useState(() => auth.enabled && Boolean(workspaceLinkId()));
  const requestedWorkspace = useRef<string | null>(null);
  const [query, setQuery] = useState(initialState.query);
  const streamIds = useMemo<readonly string[]>(() => [], []);
  const streamRevision = undefined;
  const [restoredSource, setRestoredSource] = useState<string | undefined>(initialState.sourceId);
  const [sourceCatalog, setSourceCatalog] = useState<SourceCatalog | null>(null);
  const [sourcesLoading, setSourcesLoading] = useState(Boolean(api.sources && canSearch));
  const [sourceError, setSourceError] = useState<string | null>(null);
  const sourceId = restoredSource ?? sourceCatalog?.default_source_id ?? undefined;
  const sources = sourceCatalog?.sources ?? [];
  const queryLimits: QueryLimits | undefined = sourceCatalog?.query_limits;
  const sourceUnavailable = Boolean(sourceCatalog && !sources.some((source) => source.id === sourceId));
  const sourceBlocked = !canSearch || workspaceLinkPending || sourcesLoading || Boolean(sourceError) || sourceUnavailable;
  const [timeRange, setTimeRange] = useState<SearchUiState["timeRange"]>(initialState.timeRange);
  const [absoluteDraft, setAbsoluteDraft] = useState(() => absoluteDraftFromRange(initialState.timeRange));
  const [timeRangeError, setTimeRangeError] = useState<string | null>(null);
  const [refreshSeconds, setRefreshSeconds] = useState(initialState.refreshSeconds);
  const limit = 100;
  const [selectedFields, setSelectedFields] = useState(initialState.fields);
  const [availableFields, setAvailableFields] = useState<string[]>([]);
  const [fieldFilter, setFieldFilter] = useState("");
  const [fieldsOpen, setFieldsOpen] = useState(false);
  const [fieldsLoading, setFieldsLoading] = useState(false);
  const execution = useSearchExecution(api, true);
  const queryRangeFailure = useMemo(() => queryRangeError(timeRange, queryLimits), [queryLimits, timeRange]);
  const effectiveTimeRangeError = timeRangeError ?? queryRangeFailure?.message ?? null;
  const [exportBusy, setExportBusy] = useState(false);
  const snapshot = execution.completed?.snapshot ?? null;
  const { loading } = execution;
  const [context, setContext] = useState<ContextSnapshot | null>(null);
  const [contextLoading, setContextLoading] = useState(false);
  const [shareOpen, setShareOpen] = useState(false);
  const [shareUrl, setShareUrl] = useState<string | null>(null);
  const [shareStatus, setShareStatus] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(transfer.status === "invalid" ? transfer.message : null);
  const [queryCaret, setQueryCaret] = useState(initialState.query.length);
  const fieldsRequest = useRef<AbortController | null>(null);
  const contextRequest = useRef<AbortController | null>(null);
  const queryInput = useRef<HTMLTextAreaElement | null>(null);
  const transferExecuted = useRef(false);
  const executionGeneration = useRef<number | null>(null);
  const executionAttempt = useRef(0);
  const executionLoading = useRef(loading);
  executionGeneration.current = execution.completed?.generation ?? null;
  executionLoading.current = loading;

  useEffect(() => {
    if (!api.buildVersion) {
      setBackendVersion(null);
      return undefined;
    }
    const controller = new AbortController();
    void api.buildVersion(controller.signal)
      .then(({ backend_version }) => {
        if (!controller.signal.aborted) setBackendVersion(backend_version);
      })
      .catch(() => {
        if (!controller.signal.aborted) setBackendVersion(null);
      });
    return () => controller.abort();
  }, [api]);

  const invalidateExecutionDependents = useCallback(() => {
    executionAttempt.current += 1;
    fieldsRequest.current?.abort();
    contextRequest.current?.abort();
  }, []);

  const onRangeFailure = useCallback((reason: unknown, generation?: number) => {
    if (generation !== undefined && executionGeneration.current !== generation) return;
    execution.pause(reason);
  }, [execution.pause]);

  useEffect(() => {
    if (!api.sources) return;
    if (!canSearch) {
      setSourceCatalog(null);
      setSourcesLoading(false);
      return;
    }
    const controller = new AbortController();
    void api.sources(controller.signal).then((catalog) => {
      if (!controller.signal.aborted) { setSourceCatalog(catalog); setSourceError(null); }
    }).catch((reason) => {
      if (!controller.signal.aborted) setSourceError(errorMessage(reason, "Не удалось загрузить источники"));
    }).finally(() => { if (!controller.signal.aborted) setSourcesLoading(false); });
    return () => controller.abort();
  }, [api, canSearch, auth.snapshot]);

  function changeSource(next: string) {
    if (next === sourceId || readOnly) return;
    execution.reset();
    invalidateExecutionDependents();
    setRestoredSource(next);
    workspaceController.dispatch({ type: "replace", workspace: switchWorkspaceSource(workspaceController.workspace, next, selectedFields) });
    setAvailableFields([]);
    setFieldsLoading(false);
    setContext(null);
    setContextLoading(false);
    setError(null);
    setShareOpen(false);
    try { if (!auth.enabled) syncUrl({ sourceId: next, query, timeRange, refreshSeconds, limit, fields: selectedFields }); }
    catch (reason) { setError(errorMessage(reason, "Не удалось обновить ссылку")); }
  }

  const restoreWorkspace = useCallback((workspace: SearchWorkspace) => {
    transferExecuted.current = true;
    const restoredRange = workspace.timeRange.relativeFrom && workspace.timeRange.relativeUntil
      ? { type: "relative" as const, from: workspace.timeRange.relativeFrom, until: workspace.timeRange.relativeUntil }
      : workspace.timeRange.preset
      ? { type: "relative" as const, duration: workspace.timeRange.preset }
      : { type: "absolute" as const, start: workspace.timeRange.startIso ?? "", end: workspace.timeRange.endIso ?? "" };
    const restoredRefresh = workspace.refreshPolicy === "manual" ? 0 : Number.parseInt(workspace.refreshPolicy, 10) || 0;
    const restoredFields = workspace.fieldProfiles.filter(({ visible }) => visible).sort((a, b) => a.order - b.order).map(({ fieldName }) => fieldName);
    execution.reset();
    invalidateExecutionDependents();
    setContext(null);
    setContextLoading(false);
    setQuery(workspace.query);
    setRestoredSource(workspace.sourceId);
    setAvailableFields([]);
    setFieldsLoading(false);
    setQueryCaret(workspace.query.length);
    setTimeRange(restoredRange);
    setAbsoluteDraft(absoluteDraftFromRange(restoredRange, resolveTimezone(workspace.timeZone).zone));
    setTimeRangeError(null);
    setRefreshSeconds(restoredRefresh);
    setSelectedFields(restoredFields);
    try { if (!auth.enabled) syncUrl({ sourceId: workspace.sourceId, query: workspace.query, timeRange: restoredRange, refreshSeconds: restoredRefresh, limit, fields: restoredFields }); }
    catch (reason) { setError(errorMessage(reason, "Не удалось обновить ссылку")); }
  }, [execution.reset, invalidateExecutionDependents, limit, auth.enabled]);

  const hideResults = auth.enabled && sourceBlocked;
  const workspaceController = useWorkspaceController({
    api, query, streamIds, streamRevision, sourceId, queryLimits, timeRange, snapshot: hideResults ? null : snapshot, availableFields, initialFields: selectedFields,
    accessControlEnabled: auth.enabled, permissions,
    initialWorkspace: transfer.status === "ready" ? transfer.transfer.workspace : undefined,
    execution: hideResults ? null : execution.completed, executionPending: loading, executionStale: execution.stale,
    refreshSeconds, onRestore: restoreWorkspace, onRangeFailure,
  });
  const readOnly = workspaceLinkPending || !workspaceController.canEdit;
  useEffect(() => {
    if (!auth.enabled) return;
    const loadLinkedWorkspace = () => {
      const id = workspaceLinkId();
      if (!id || requestedWorkspace.current === id || workspaceController.persistenceBusy) return;
      requestedWorkspace.current = id;
      setWorkspaceLinkPending(true);
      void workspaceController.load(id, { fromLink: true }).finally(() => setWorkspaceLinkPending(false));
    };
    loadLinkedWorkspace();
    window.addEventListener("hashchange", loadLinkedWorkspace);
    return () => window.removeEventListener("hashchange", loadLinkedWorkspace);
  }, [auth.enabled, workspaceController.load, workspaceController.persistenceBusy]);
  const timezone = resolveTimezone(workspaceController.workspace.timeZone);
  useEffect(() => {
    setAbsoluteDraft(absoluteDraftFromRange(timeRange, timezone.zone));
    setTimeRangeError(null);
  }, [timezone.zone]);

  const fieldKinds = useMemo(
    () => Object.fromEntries(workspaceController.workspace.fieldProfiles.map(
      ({ fieldName, usageKind }) => [fieldName, usageKind],
    )) as Record<string, FieldValueKind>,
    [workspaceController.workspace.fieldProfiles],
  );
  const searchSuggestions = useSearchSuggestions({
    api,
    sourceId, streamIds, streamRevision, blocked: readOnly || sourceBlocked || Boolean(effectiveTimeRangeError),
    query,
    caret: queryCaret,
    timeRange,
    fieldKinds,
    inputRef: queryInput,
    onChange: (value, caret) => {
      setQuery(value);
      setQueryCaret(caret);
    },
  });

  const runSearch = useCallback(async (signal?: AbortSignal) => {
    if (sourceBlocked || timeRangeError) return;
    if (queryRangeFailure) {
      setError(null);
      invalidateExecutionDependents();
      execution.reject(queryRangeFailure);
      return;
    }
    try { if (!auth.enabled) syncUrl({ sourceId, query, timeRange, refreshSeconds, limit, fields: selectedFields, streamIds, streamRevision }); }
    catch (reason) { setError(errorMessage(reason, "Не удалось обновить ссылку")); return; }
    setError(null);
    transferExecuted.current = true;
    invalidateExecutionDependents();
    return execution.submit({ source_id: sourceId, query: query.trim() || "*", time_range: timeRange, limit, ...(streamIds.length ? { stream_ids: [...streamIds], stream_revision: streamRevision } : {}) }, signal);
  }, [execution.reject, execution.submit, invalidateExecutionDependents, limit, query, queryRangeFailure, refreshSeconds, selectedFields, timeRange, timeRangeError, streamIds, streamRevision, sourceId, sourceBlocked, auth.enabled]);

  useEffect(() => {
    if (transfer.status !== "ready" || transferExecuted.current || sourceBlocked) return;
    const timer = window.setTimeout(() => {
      transferExecuted.current = true;
      const rangeFailure = queryRangeError(initialState.timeRange, queryLimits);
      invalidateExecutionDependents();
      if (rangeFailure) {
        execution.reject(rangeFailure);
        return;
      }
      void execution.submit({ source_id: sourceId, query: initialState.query, time_range: initialState.timeRange, limit, ...(streamIds.length ? { stream_ids: [...streamIds], stream_revision: streamRevision } : {}) });
    }, 0);
    return () => window.clearTimeout(timer);
  }, [transfer, initialState, execution.reject, execution.submit, invalidateExecutionDependents, queryLimits, streamIds, streamRevision, sourceId, sourceBlocked]);

  const refreshSearch = useCallback(() => {
    invalidateExecutionDependents();
    return execution.refresh();
  }, [execution.refresh, invalidateExecutionDependents]);
  const refreshPaused = useRefreshScheduler(exportBusy || sourceBlocked ? 0 : refreshSeconds, execution.cycle, refreshSearch, execution.refreshPaused);
  useQueryShortcut(queryInput);

  async function loadExport(rows: number, signal: AbortSignal) {
    const requestExport = auth.enabled ? api.export : api.search;
    if (!canExport || !requestExport) throw new Error("Экспорт недоступен для этой учётной записи.");
    setExportBusy(true);
    const abort = () => setExportBusy(false);
    signal.addEventListener("abort", abort, { once: true });
    try {
      const completed = await runSearch(signal);
      signal.throwIfAborted();
      if (!completed) throw new Error("Не удалось выполнить поиск. Проверьте параметры и повторите загрузку.");
      try {
        return await requestExport({ ...completed.request, source_id: completed.snapshot.source_id,
          time_range: completed.timeRange, limit: rows, offset: 0,
          sort_field: "_time", sort_direction: "descending" }, signal);
      } catch (reason) {
        if (!signal.aborted && isQueryRangeError(reason)) onRangeFailure(reason, completed.generation);
        throw reason;
      }
    } finally {
      signal.removeEventListener("abort", abort);
      if (!signal.aborted) setExportBusy(false);
    }
  }

  useEffect(() => {
    if (!fieldsOpen || effectiveTimeRangeError || sourceBlocked) return undefined;
    const timer = window.setTimeout(() => void loadFields(), 300);
    return () => window.clearTimeout(timer);
  }, [effectiveTimeRangeError, fieldsOpen, query, timeRange, streamIds, streamRevision, sourceId, sourceBlocked]);

  useEffect(() => () => {
    fieldsRequest.current?.abort();
    contextRequest.current?.abort();
  }, []);

  useEffect(() => {
    if (!loading) return;
    fieldsRequest.current?.abort();
    contextRequest.current?.abort();
  }, [loading]);

  async function loadFields() {
    if (effectiveTimeRangeError || sourceBlocked) return;
    fieldsRequest.current?.abort();
    const controller = new AbortController();
    fieldsRequest.current = controller;
    const requestAttempt = executionAttempt.current;
    const requestGeneration = executionGeneration.current;
    const requestStartedDuringExecution = executionLoading.current;
    setFieldsLoading(true);
    try {
      const result = await api.fields({ source_id: sourceId, query: query.trim() || "*", time_range: timeRange, limit: 50, ...(streamIds.length ? { stream_ids: [...streamIds], stream_revision: streamRevision } : {}) }, controller.signal);
      if (!controller.signal.aborted && fieldsRequest.current === controller
        && !requestStartedDuringExecution && executionAttempt.current === requestAttempt
        && executionGeneration.current === requestGeneration) setAvailableFields(result.fields);
    } catch (reason) {
      if (!controller.signal.aborted && fieldsRequest.current === controller
        && !requestStartedDuringExecution && executionAttempt.current === requestAttempt
        && executionGeneration.current === requestGeneration) {
        setError(errorMessage(reason, "Не удалось загрузить поля"));
      }
    } finally {
      if (fieldsRequest.current === controller) setFieldsLoading(false);
    }
  }

  function toggleField(field: string) {
    if (readOnly) return;
    const fields = selectedFields.includes(field)
      ? selectedFields.filter((item) => item !== field)
      : [...selectedFields, field];
    setSelectedFields(fields);
    const selected = fields.includes(field);
    for (const widget of workspaceController.workspace.widgets) {
      if (widget.kind !== "message_table") continue;
      if (field === "_msg") {
        if (selected || widget.columns.length) workspaceController.dispatch({ type: "edit", widget: { ...widget, showMessageInNewRow: selected } });
        continue;
      }
      const columns = selected ? [...new Set([...widget.columns, field])] : widget.columns.filter((column) => column !== field);
      if (columns.length || widget.showMessageInNewRow) workspaceController.dispatch({ type: "edit", widget: { ...widget, columns } });
    }
    try { if (!auth.enabled) syncUrl({ sourceId, query, timeRange, refreshSeconds, limit, fields, streamIds, streamRevision }); }
    catch (reason) { setError(errorMessage(reason, "Не удалось обновить ссылку")); }
  }

  function applyTimeRange(next: SearchUiState["timeRange"]) {
    if (readOnly) return;
    setTimeRangeError(null);
    setTimeRange(next);
    if (next.type === "absolute") {
      setAbsoluteDraft(absoluteDraftFromRange(next, timezone.zone));
    }
  }

  async function loadContext(event: Record<string, unknown>) {
    const completed = execution.completed;
    if (!completed) return;
    const executedQuery = completed.request.query;
    if (typeof event._time !== "string") {
      setError("У события отсутствует корректное поле _time");
      return;
    }
    contextRequest.current?.abort();
    const controller = new AbortController();
    contextRequest.current = controller;
    const requestAttempt = executionAttempt.current;
    const requestGeneration = completed.generation;
    const requestStartedDuringExecution = executionLoading.current;
    setContextLoading(true);
    try {
      const result = await api.context({ source_id: completed.request.source_id, query: executedQuery, event_time: event._time, limit: 11, stream_ids: completed.request.stream_ids, stream_revision: completed.request.stream_revision }, controller.signal);
      if (!controller.signal.aborted && contextRequest.current === controller
        && !requestStartedDuringExecution && executionAttempt.current === requestAttempt
        && executionGeneration.current === requestGeneration) setContext(result);
    } catch (reason) {
      if (!controller.signal.aborted && contextRequest.current === controller
        && !requestStartedDuringExecution && executionAttempt.current === requestAttempt
        && executionGeneration.current === requestGeneration) {
        setError(contextError(reason, executedQuery));
      }
    } finally {
      if (contextRequest.current === controller) setContextLoading(false);
    }
  }

  async function copySearchLink() {
    if (!navigator.clipboard) {
      setShareStatus("Скопируйте адрес из строки браузера");
      return;
    }
    await navigator.clipboard.writeText(shareUrl ?? window.location.href);
    setShareStatus("Ссылка скопирована");
  }

  function openSearchLink() {
    if (auth.enabled) return;
    try {
    const hash = encodeSearchState({
      sourceId, query,
      timeRange,
      refreshSeconds,
      limit,
      fields: selectedFields,
      streamIds, streamRevision,
    });
    setShareUrl(new URL(hash, window.location.href).href);
    setShareStatus(null);
    setShareOpen((current) => !current);
    } catch (reason) { setError(errorMessage(reason, "Не удалось создать ссылку")); }
  }

  function openTableSearch(table: MessageTableWidgetSpec, query: string, range: NonNullable<ReturnType<typeof eventWindow>>, clearStreams = false) {
    if (!execution.completed) return;
    try {
      const transfer = createTableTransfer(workspaceController.workspace, table, execution.completed, query, range, clearStreams ? { streamIds: [], streamRevision: undefined } : undefined);
      if (auth.enabled && auth.snapshot?.session_id) {
        openSessionTableTransfer(transfer, auth.snapshot.session_id);
        return;
      }
      const url = new URL(encodeTableTransfer(transfer), window.location.href);
      window.open(url.href, "_blank", "noopener,noreferrer");
    } catch (reason) {
      setError(errorMessage(reason, "Не удалось открыть поиск"));
    }
  }

  function openEventLink(event: Record<string, unknown>, table: MessageTableWidgetSpec) {
    const range = eventWindow(event._time);
    if (range && execution.completed) openTableSearch(table, execution.completed.request.query, range);
  }

  function drilldown(field: string, value: unknown, table: MessageTableWidgetSpec) {
    const query = exactFieldQuery(field, value);
    if (!query || !execution.completed) return;
    const exclusive = { ...table, query: { ...table.query, filterClause: "" } };
    openTableSearch(exclusive, query, execution.completed.timeRange, true);
  }

  function appendFilter(field: string, value: unknown, exclude: boolean) {
    if (readOnly) return;
    const next = appendFieldQuery(query, field, value, exclude);
    setQuery(next);
    setQueryCaret(next.length);
  }

  const pauseAutoRefresh = useCallback(() => {
    execution.cancelAutomatic();
    setRefreshSeconds((current) => current > 0 ? 0 : current);
  }, [execution.cancelAutomatic]);

  function useField(field: string) {
    if (readOnly) return;
    setQuery((current) => {
      const value = `${current}${current.endsWith(" ") ? "" : " "}${field}: `;
      setQueryCaret(value.length);
      return value;
    });
    queryInput.current?.focus();
  }

  const visibleFields = availableFields.filter((field) =>
    field.toLocaleLowerCase().includes(fieldFilter.trim().toLocaleLowerCase()),
  );
  const sourceMessage = sourceUnavailable
    ? sourceId ? `Источник «${sourceId}» недоступен.${readOnly ? "" : " Выберите другой источник."}` : "Нет доступных источников."
    : null;
  return <TimezoneContext.Provider value={timezone.zone}><LogExplorerView searchHeaderActions={auth.searchHeaderActions} {...{
    backendVersion,
    query, timeRange, absoluteDraft, timeRangeError: effectiveTimeRangeError, refreshSeconds,
    refreshPaused, stale: execution.stale, limit,
    selectedFields, visibleFields, fieldFilter, fieldsOpen, fieldsLoading,
    snapshot: hideResults ? null : snapshot, count: hideResults ? undefined : execution.completed?.count,
    context: hideResults ? null : context, contextLoading, shareOpen, shareUrl, shareStatus,
    error: !canSearch ? "Поиск недоступен для этой учётной записи." : sourceError ?? sourceMessage ?? error ?? execution.error,
    accessControlEnabled: auth.enabled, readOnly, workspaceLinkPending,
    sources, sourceId, sourcesLoading, changeSource,
    streamsBlocked: sourceBlocked,
    loading, queryInput, searchSuggestions, setQuery: (value: string) => {
      if (readOnly) return;
      setQuery(value);
      setQueryCaret(value.length);
    }, setQueryCaret, setRefreshSeconds, pauseAutoRefresh, setFieldFilter,
    runSearch, applyTimeRange, toggleField, useField,
    loadContext, openEventLink, drilldown, appendFilter, openSearchLink, copySearchLink,
    workspaceController,
  }} exportControl={canExport ? <ExportControl fields={workspaceController.workspace.fieldProfiles}
    disabled={sourceBlocked || Boolean(effectiveTimeRangeError) || loading}
    contextKey={JSON.stringify([sourceId, query, timeRange, absoluteDraft, workspaceController.workspace.workspaceId])}
    load={loadExport} /> : undefined}
    openFields={() => setFieldsOpen(true)} closeFields={() => setFieldsOpen(false)} closeContext={() => setContext(null)} /></TimezoneContext.Provider>;
}

function workspaceLinkId(): string | null {
  return /^#workspace=([a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})$/i.exec(window.location.hash)?.[1] ?? null;
}

function useQueryShortcut(queryInput: RefObject<HTMLTextAreaElement | null>) {
  useEffect(() => {
    function focusQuery(event: KeyboardEvent) {
      const target = event.target as HTMLElement | null;
      if (event.key !== "/" || target?.matches("input, textarea, select")) return;
      event.preventDefault();
      queryInput.current?.focus();
    }
    window.addEventListener("keydown", focusQuery);
    return () => window.removeEventListener("keydown", focusQuery);
  }, [queryInput]);
}

function syncUrl(state: SearchUiState) {
  window.history.replaceState(null, "", encodeSearchState(state));
}

function contextError(reason: unknown, query: string) {
  const message = errorMessage(reason, "Не удалось загрузить контекст");
  return /(^|\s)\|/.test(query)
    ? `${message} Для контекста используйте запрос без агрегации.`
    : message;
}

function errorMessage(reason: unknown, fallback: string) {
  return reason instanceof Error ? reason.message : fallback;
}
