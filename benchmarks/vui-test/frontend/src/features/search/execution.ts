import { useCallback, useEffect, useRef, useState } from "react";

import {
  ApiRequestError,
  isQueryRangeError,
  type LogExplorerApi,
  type SearchRequest,
  type EventPageSnapshot,
} from "../../shared/api/client";
import { countFailure, countFromResponse, type EventCountState } from "./eventCount";
import { SearchCycle } from "./refreshCycle";

export interface SearchExecution {
  readonly generation: number;
  readonly request: Readonly<SearchRequest>;
  readonly timeRange: { readonly type: "absolute"; readonly start: string; readonly end: string };
  readonly snapshot: EventPageSnapshot;
  readonly cycle?: SearchCycle;
  readonly pageRequest?: Readonly<SearchRequest>;
  readonly count?: EventCountState;
  readonly countSettled?: Promise<EventCountState>;
}

export function useSearchExecution(api: LogExplorerApi, waitForDependents = false) {
  const [completed, setCompleted] = useState<SearchExecution | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [failure, setFailure] = useState<ApiRequestError | null>(null);
  const [stale, setStale] = useState(false);
  const [refreshPaused, setRefreshPaused] = useState(false);
  const submitted = useRef<SearchRequest | null>(null);
  const active = useRef<SearchCycle | null>(null);
  const [cycle, setCycle] = useState<SearchCycle | null>(null);
  const generation = useRef(0);
  const completedRef = useRef<SearchExecution | null>(null);

  const markCountStale = useCallback(() => {
    const previous = completedRef.current;
    if (!previous?.count || previous.count.status === "stale") return;
    const next = { ...previous, count: { ...previous.count, status: "stale" as const } };
    completedRef.current = next;
    setCompleted(next);
  }, []);

  const recordFailure = useCallback((reason: unknown) => {
    const normalized = normalizeError(reason, "Не удалось выполнить поиск");
    setError(normalized.message);
    setFailure(normalized);
    if (completedRef.current) { setStale(true); markCountStale(); }
    if (isQueryRangeError(normalized)) setRefreshPaused(true);
    return normalized;
  }, [markCountStale]);

  const execute = useCallback(async (request: SearchRequest, signal?: AbortSignal, automatic = false) => {
    if (signal?.aborted) return;
    active.current?.abort();
    const currentCycle = new SearchCycle(automatic);
    active.current = currentCycle;
    setCycle(currentCycle);
    const controller = new AbortController();
    const finishPage = currentCycle.begin(controller);
    let published = false;
    const current = ++generation.current;
    markCountStale();
    setLoading(true);
    setError(null);
    setFailure(null);
    const abort = () => {
      if (active.current === currentCycle) { setLoading(false); markCountStale(); }
    };
    const abortCycle = () => currentCycle.abort();
    const detach = () => {
      signal?.removeEventListener("abort", abortCycle);
      controller.signal.removeEventListener("abort", abort);
    };
    signal?.addEventListener("abort", abortCycle, { once: true });
    controller.signal.addEventListener("abort", abort, { once: true });
    try {
      const pageRequest = { ...request, limit: request.limit ?? 100, offset: request.offset ?? 0,
        sort_field: request.sort_field ?? "_time", sort_direction: request.sort_direction ?? "descending" as const };
      const snapshot = api.page ? await api.page(pageRequest, controller.signal) : await api.search(request, controller.signal);
      if (controller.signal.aborted || current !== generation.current) return;
      currentCycle.reportSnapshot(snapshot);
      let resolveCount: (count: EventCountState) => void = () => {};
      const countSettled = api.page ? new Promise<EventCountState>((resolve) => { resolveCount = resolve; }) : undefined;
      const finishCount = api.page ? currentCycle.begin(controller) : undefined;
      const result: SearchExecution = { generation: current, request, snapshot, cycle: currentCycle,
        timeRange: { type: "absolute", ...snapshot.resolved_time_range },
        ...(api.page ? { pageRequest, count: { status: "loading" as const }, countSettled } : {}) };
      completedRef.current = result;
      setCompleted(result);
      setStale(false);
      setRefreshPaused(false);
      published = true;
      if (api.page) {
        const abortCount = () => { resolveCount({ status: "stale" }); finishCount?.(); detach(); };
        controller.signal.addEventListener("abort", abortCount, { once: true });
        const loadCount = async () => {
          let count: EventCountState;
          try {
            if (!api.hits) throw new ApiRequestError("API подсчёта недоступен");
            count = countFromResponse(await api.hits({ query: request.query, source_id: snapshot.source_id,
              stream_ids: request.stream_ids, stream_revision: request.stream_revision,
              filter_clause: request.filter_clause, time_range: result.timeRange }, controller.signal), snapshot);
            if (!controller.signal.aborted && count.status === "unavailable") currentCycle.reportFailure(new ApiRequestError(count.message!));
          } catch (reason) {
            count = countFailure(reason);
            if (!controller.signal.aborted) {
              currentCycle.reportFailure(normalizeError(reason, "Не удалось подсчитать события"));
              if (current === generation.current && isQueryRangeError(reason)) setRefreshPaused(true);
            }
          }
          resolveCount(count);
          if (!controller.signal.aborted && active.current === currentCycle
            && current === generation.current && completedRef.current?.generation === current) {
            const next = { ...completedRef.current, count };
            completedRef.current = next;
            setCompleted(next);
          }
          controller.signal.removeEventListener("abort", abortCount);
          finishCount?.();
          detach();
        };
        void loadCount();
      }
      return result;
    } catch (reason) {
      if (!controller.signal.aborted) currentCycle.reportFailure(recordFailure(reason));
    } finally {
      if (!api.page || !published || controller.signal.aborted) detach();
      finishPage();
      if (!waitForDependents || !published) currentCycle.seal();
      if (active.current === currentCycle) setLoading(false);
    }
  }, [api, markCountStale, recordFailure, waitForDependents]);

  const submit = useCallback((request: SearchRequest, signal?: AbortSignal) => {
    submitted.current = structuredClone(request);
    return execute(submitted.current, signal);
  }, [execute]);
  const refresh = useCallback(async () => {
    if (refreshPaused || !submitted.current || !active.current?.settled) return;
    await execute(submitted.current, undefined, true);
  }, [execute, refreshPaused]);
  const reject = useCallback((reason: unknown) => {
    active.current?.abort();
    setLoading(false);
    recordFailure(reason);
  }, [recordFailure]);
  const pause = useCallback((reason: unknown) => {
    active.current?.abort();
    setLoading(false);
    recordFailure(reason);
    setStale(true);
    setRefreshPaused(true);
  }, [recordFailure]);
  const reset = useCallback(() => {
    active.current?.abort();
    active.current = null;
    submitted.current = null;
    completedRef.current = null;
    setCompleted(null);
    setLoading(false);
    setError(null);
    setFailure(null);
    setStale(false);
    setRefreshPaused(false);
    setCycle(null);
  }, []);
  const cancelAutomatic = useCallback(() => {
    if (!active.current?.automaticPending) return;
    const preservedCycle = active.current;
    preservedCycle.cancelAutomatic();
    markCountStale();
    if (completedRef.current) {
      const preserved = { ...completedRef.current, cycle: preservedCycle };
      completedRef.current = preserved;
      setCompleted(preserved);
    }
    setLoading(false);
  }, [markCountStale]);
  useEffect(() => () => active.current?.abort(), []);

  return { completed, cycle, loading, error, failure, stale, refreshPaused, submit, refresh, reject, pause, reset, cancelAutomatic };
}

function normalizeError(reason: unknown, fallback: string): ApiRequestError {
  if (reason instanceof ApiRequestError) return reason;
  if (reason instanceof Error) {
    const code = (reason as Error & { code?: unknown }).code;
    return new ApiRequestError(reason.message, { code: typeof code === "string" ? code : undefined });
  }
  return new ApiRequestError(fallback);
}
