import { act, renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { ApiRequestError, type LogExplorerApi, type SearchSnapshot } from "../../shared/api/client";
import { useSearchExecution } from "./execution";

const snapshot: SearchSnapshot = {
  request_id: "same-upstream-id", source_id: "test", logs: [],
  resolved_time_range: { start: "2026-09-05T10:00:00Z", end: "2026-09-05T10:15:00Z" },
  hits: { timestamps: [], values: [], total: 0 }, warnings: [], timings_ms: { total: 0, hits: 0, logs: 0 },
};
const request = { query: "*", time_range: { type: "relative" as const, duration: "15m" }, limit: 200 };
function setup() {
  const search = vi.fn<LogExplorerApi["search"]>().mockResolvedValue(snapshot);
  const api: LogExplorerApi = { search, context: vi.fn(), fields: vi.fn(), fieldValues: vi.fn() };
  return { search, ...renderHook(() => useSearchExecution(api)) };
}

describe("execution lifecycle", () => {
  it("captures stream selection for refresh independently of later draft mutations", async () => {
    const { result, search } = setup();
    const selected = { ...request, stream_ids: ["api"], stream_revision: "rev" };
    await act(() => result.current.submit(selected));
    selected.stream_ids.push("db");
    selected.stream_revision = "new";
    await act(() => result.current.refresh());
    expect(search.mock.calls[1][0]).toMatchObject({ stream_ids: ["api"], stream_revision: "rev" });
    expect(result.current.completed?.request.stream_ids).toEqual(["api"]);
  });
  it("reset cancels pending work and prevents both late results and refresh", async () => {
    const { result, search } = setup();
    let resolve!: (value: SearchSnapshot) => void;
    search.mockReturnValueOnce(new Promise((accept) => { resolve = accept; }));
    let pending!: ReturnType<typeof result.current.submit>;
    act(() => { pending = result.current.submit(request); });
    act(() => result.current.reset());
    await act(async () => { resolve(snapshot); await pending; await result.current.refresh(); });
    expect(result.current.completed).toBeNull();
    expect(result.current.loading).toBe(false);
    expect(search).toHaveBeenCalledTimes(1);
    expect(search.mock.calls[0][1].aborted).toBe(true);
  });

  it("keeps failed submissions separate from the displayed snapshot", async () => {
    const { result, search } = setup();
    await act(() => result.current.submit(request));
    const previous = result.current.completed;
    search.mockRejectedValueOnce(new Error("offline"));
    await act(() => result.current.submit({ ...request, query: "new" }));
    expect(result.current.completed).toBe(previous);
    expect(result.current.error).toBe("offline");
    await act(() => result.current.refresh());
    expect(search.mock.calls[2][0].query).toBe("new");
    expect(result.current.completed?.request.query).toBe("new");
    expect(result.current.completed?.generation).toBeGreaterThan(previous!.generation);
  });

  it("marks the previous snapshot stale and pauses refresh after a range failure", async () => {
    const { result, search } = setup();
    await act(() => result.current.submit(request));
    search.mockRejectedValueOnce(new ApiRequestError("Диапазон слишком велик", { status: 400, code: "QUERY_RANGE_EXCEEDED", retryable: false }));
    await act(() => result.current.refresh());
    expect(result.current.completed?.snapshot).toBe(snapshot);
    expect(result.current.stale).toBe(true);
    expect(result.current.refreshPaused).toBe(true);
    const calls = search.mock.calls.length;
    await act(() => result.current.refresh());
    expect(search).toHaveBeenCalledTimes(calls);
    await act(() => result.current.submit(request));
    expect(result.current.stale).toBe(false);
    expect(result.current.refreshPaused).toBe(false);
  });

  it("settles loading and keeps stale data after a deadline error", async () => {
    const { result, search } = setup();
    await act(() => result.current.submit(request));
    search.mockRejectedValueOnce(new Error("Время выполнения истекло"));
    await act(() => result.current.submit({ ...request, query: "next" }));
    expect(result.current.loading).toBe(false);
    expect(result.current.stale).toBe(true);
    expect(result.current.refreshPaused).toBe(false);
    expect(result.current.completed?.request.query).toBe(request.query);
  });
});
