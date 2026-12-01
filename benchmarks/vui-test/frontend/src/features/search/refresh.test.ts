import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ApiRequestError } from "../../shared/api/client";
import { refreshDelay, useRefreshScheduler } from "./refresh";
import { SearchCycle } from "./refreshCycle";

beforeEach(() => {
  vi.useFakeTimers();
  Object.defineProperty(document, "hidden", { configurable: true, value: false });
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.useRealTimers(); });

function setup(cycle = new SearchCycle(false)) {
  const run = vi.fn().mockResolvedValue(undefined);
  const hook = renderHook(({ interval, paused }) => useRefreshScheduler(interval, cycle, run, paused), {
    initialProps: { interval: 5, paused: false },
  });
  return { cycle, run, ...hook };
}

describe("complete refresh cycles", () => {
  it("waits for the registration barrier and all terminal operations", async () => {
    const { cycle, run } = setup();
    let root!: () => void;
    act(() => { root = cycle.begin(); });
    act(root);
    await act(() => vi.advanceTimersByTimeAsync(15_000));
    expect(run).not.toHaveBeenCalled();
    let table!: () => void;
    let aggregate!: () => void;
    act(() => { table = cycle.begin(); aggregate = cycle.begin(); cycle.seal(); });
    await act(() => vi.advanceTimersByTimeAsync(15_000));
    expect(run).not.toHaveBeenCalled();
    act(table);
    await act(() => vi.advanceTimersByTimeAsync(5000));
    expect(run).not.toHaveBeenCalled();
    act(aggregate);
    await act(() => vi.advanceTimersByTimeAsync(4999));
    expect(run).not.toHaveBeenCalled();
    await act(() => vi.advanceTimersByTimeAsync(1));
    expect(run).toHaveBeenCalledOnce();
  });

  it("settles an empty workspace and replaces the timer when the interval changes", async () => {
    const { cycle, run, rerender } = setup();
    act(() => cycle.seal());
    await act(() => vi.advanceTimersByTimeAsync(4000));
    rerender({ interval: 15, paused: false });
    await act(() => vi.advanceTimersByTimeAsync(14_999));
    expect(run).not.toHaveBeenCalled();
    await act(() => vi.advanceTimersByTimeAsync(1));
    expect(run).toHaveBeenCalledOnce();
    rerender({ interval: 0, paused: false });
    await act(() => vi.advanceTimersByTimeAsync(30_000));
    expect(run).toHaveBeenCalledOnce();
  });

  it("cancels the waiting timer when pagination or widget edits register new work", async () => {
    const { cycle, run } = setup();
    act(() => cycle.seal());
    await act(() => vi.advanceTimersByTimeAsync(4000));
    let finish!: () => void;
    act(() => { finish = cycle.begin(); cycle.seal(); });
    await act(() => vi.advanceTimersByTimeAsync(10_000));
    expect(run).not.toHaveBeenCalled();
    act(finish);
    await act(() => vi.advanceTimersByTimeAsync(5000));
    expect(run).toHaveBeenCalledOnce();
  });

  it("aborts descendant controllers and never schedules an aborted cycle", async () => {
    const { cycle, run } = setup();
    const controller = new AbortController();
    act(() => { cycle.begin(controller); cycle.seal(); cycle.abort(); });
    expect(controller.signal.aborted).toBe(true);
    await act(() => vi.advanceTimersByTimeAsync(30_000));
    expect(run).not.toHaveBeenCalled();
  });

  it("keeps the hidden tab idle and waits the full interval after it becomes visible", async () => {
    const { cycle, run } = setup();
    act(() => cycle.seal());
    await act(() => vi.advanceTimersByTimeAsync(4000));
    act(() => {
      Object.defineProperty(document, "hidden", { configurable: true, value: true });
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await act(() => vi.advanceTimersByTimeAsync(20_000));
    expect(run).not.toHaveBeenCalled();
    act(() => {
      Object.defineProperty(document, "hidden", { configurable: true, value: false });
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await act(() => vi.advanceTimersByTimeAsync(5000));
    expect(run).toHaveBeenCalledOnce();
  });
});

describe("refresh failures", () => {
  it.each([
    new ApiRequestError("Busy", { status: 429 }),
    new ApiRequestError("Busy", { code: "UPSTREAM_OVERLOADED", retryable: true }),
    new ApiRequestError("Timeout", { code: "SEARCH_TIMEOUT", retryable: true }),
    new ApiRequestError("Timeout", { code: "AGGREGATION_TIMEOUT", retryable: true }),
  ])("backs off retryable failure %s", async (reason) => {
    vi.spyOn(Math, "random").mockReturnValue(0.5);
    const { cycle, run, result } = setup();
    act(() => { cycle.reportFailure(reason); cycle.seal(); });
    expect(result.current).toBe(false);
    await act(() => vi.advanceTimersByTimeAsync(9999));
    expect(run).not.toHaveBeenCalled();
    await act(() => vi.advanceTimersByTimeAsync(1));
    expect(run).toHaveBeenCalledOnce();
  });

  it.each([
    new ApiRequestError("Invalid", { code: "QUERY_RANGE_EXCEEDED", retryable: false }),
    new ApiRequestError("Invalid", { status: 400, code: "INVALID_QUERY", retryable: false }),
    new ApiRequestError("Timeout", { code: "SEARCH_TIMEOUT", retryable: false }),
  ])("does not retry permanent failure %s", async (reason) => {
    const { cycle, run, result } = setup();
    act(() => { cycle.reportFailure(reason); cycle.seal(); });
    expect(result.current).toBe(true);
    await act(() => vi.advanceTimersByTimeAsync(120_000));
    expect(run).not.toHaveBeenCalled();
  });

  it("increments backoff across automatic cycles and resets after success or manual search", async () => {
    vi.spyOn(Math, "random").mockReturnValue(0.5);
    const run = vi.fn().mockResolvedValue(undefined);
    const makeCycle = (automatic: boolean, failed: boolean) => {
      const cycle = new SearchCycle(automatic);
      if (failed) cycle.reportFailure(new ApiRequestError("Busy", { status: 429 }));
      cycle.seal();
      return cycle;
    };
    const { rerender } = renderHook(({ cycle }) => useRefreshScheduler(5, cycle, run, false), {
      initialProps: { cycle: makeCycle(false, true) },
    });
    await act(() => vi.advanceTimersByTimeAsync(10_000));
    rerender({ cycle: makeCycle(true, true) });
    await act(() => vi.advanceTimersByTimeAsync(19_999));
    expect(run).toHaveBeenCalledOnce();
    await act(() => vi.advanceTimersByTimeAsync(1));
    expect(run).toHaveBeenCalledTimes(2);
    rerender({ cycle: makeCycle(false, true) });
    await act(() => vi.advanceTimersByTimeAsync(10_000));
    expect(run).toHaveBeenCalledTimes(3);
    rerender({ cycle: makeCycle(true, false) });
    await act(() => vi.advanceTimersByTimeAsync(5000));
    expect(run).toHaveBeenCalledTimes(4);
  });

  it("caps exponential delay and jitter without shortening long selected intervals", () => {
    expect(refreshDelay(5000, 1, 0)).toBe(8000);
    expect(refreshDelay(5000, 1, 1)).toBeCloseTo(12_000);
    expect(refreshDelay(5000, 100, 1)).toBe(60_000);
    expect(refreshDelay(300_000, 100, 0)).toBe(300_000);
  });
});
