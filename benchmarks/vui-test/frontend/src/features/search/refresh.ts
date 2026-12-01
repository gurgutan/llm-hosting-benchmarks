import { useCallback, useEffect, useRef, useSyncExternalStore } from "react";

import type { SearchCycle } from "./refreshCycle";

/** Applies exponential backoff and bounded jitter without shortening the interval. */
export function refreshDelay(intervalMs: number, failures: number, random = Math.random()): number {
  if (!failures) return intervalMs;
  const ceiling = Math.max(intervalMs, 60_000);
  const delay = Math.min(ceiling, intervalMs * 2 ** Math.min(failures, 10));
  return Math.min(ceiling, Math.max(intervalMs, delay * (0.8 + random * 0.4)));
}

/** Schedules a single refresh after the complete, sealed cycle has settled. */
export function useRefreshScheduler(
  refreshSeconds: number,
  cycle: SearchCycle | null,
  runSearch: () => Promise<unknown>,
  externallyPaused: boolean,
): boolean {
  const subscribe = useCallback((listener: () => void) => cycle?.subscribe(listener) ?? (() => {}), [cycle]);
  const read = useCallback(() => cycle?.revision ?? 0, [cycle]);
  const revision = useSyncExternalStore(subscribe, read);
  const retries = useRef({ cycle: null as SearchCycle | null, outcome: "success", count: 0 });
  const paused = externallyPaused || cycle?.outcome === "permanent";

  useEffect(() => {
    if (!cycle?.settled || refreshSeconds <= 0 || paused) return undefined;
    const previous = retries.current;
    if (previous.cycle !== cycle || previous.outcome !== cycle.outcome) {
      const count = cycle.outcome === "retryable"
        ? (previous.cycle !== cycle && !cycle.automatic ? 0 : previous.count) + 1 : 0;
      retries.current = { cycle, outcome: cycle.outcome, count };
    }
    const delay = refreshDelay(refreshSeconds * 1000, retries.current.count);
    let timer: number | undefined;
    const cancel = () => { window.clearTimeout(timer); timer = undefined; };
    const schedule = () => {
      cancel();
      if (!document.hidden) timer = window.setTimeout(() => {
        if (!document.hidden && cycle.settled) void runSearch();
      }, delay);
    };
    schedule();
    document.addEventListener("visibilitychange", schedule);
    return () => { cancel(); document.removeEventListener("visibilitychange", schedule); };
  }, [cycle, externallyPaused, paused, refreshSeconds, revision, runSearch]);
  return paused;
}
