import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ApiRequestError, type AggregateBatchSnapshot, type LogExplorerApi, type SearchHitsSnapshot, type SearchPageSnapshot } from "../../shared/api/client";
import { useWorkspaceController } from "../workspace/controller";
import type { MessageTableWidgetSpec } from "../workspace/model";
import { createPreset } from "../workspace/presets";
import { useSearchExecution } from "./execution";
import { useRefreshScheduler } from "./refresh";

const page: SearchPageSnapshot = {
  request_id: "page", source_id: "fixture",
  resolved_time_range: { start: "2026-10-01T10:00:00Z", end: "2026-10-01T10:15:00Z" },
  logs: [{ _msg: "visible event" }], has_next: true, warnings: [],
  timings_ms: { total: 1, logs: 1, hits: 0 },
};
const hits: SearchHitsSnapshot = { request_id: "count", source_id: page.source_id,
  resolved_time_range: page.resolved_time_range, hits: { timestamps: [], values: [], total: 250 },
  timings_ms: { total: 1, logs: 0, hits: 1 } };
const request = { source_id: "fixture", query: "*", limit: 100, time_range: { type: "relative" as const, duration: "15m" } };

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((accept, decline) => { resolve = accept; reject = decline; });
  return { promise, resolve, reject };
}

function independentApi() {
  return { page: vi.fn<NonNullable<LogExplorerApi["page"]>>().mockResolvedValue(page),
    hits: vi.fn<NonNullable<LogExplorerApi["hits"]>>().mockResolvedValue(hits),
    search: vi.fn<LogExplorerApi["search"]>(), fields: vi.fn(), fieldValues: vi.fn(), context: vi.fn() } satisfies LogExplorerApi;
}

function setup(api: LogExplorerApi, seconds = 5) {
  return renderHook(() => {
    const search = useSearchExecution(api, true);
    const workspace = useWorkspaceController({ api, sourceId: "fixture", query: request.query,
      queryLimits: { max_range_seconds: 345600, max_page_offset: 9900, max_aggregation_buckets: 1000, search_deadline_seconds: 10, count_deadline_seconds: 6, aggregate_deadline_seconds: 8 },
      timeRange: request.time_range, snapshot: search.completed?.snapshot ?? null,
      execution: search.completed, executionPending: search.loading, executionStale: search.stale,
      initialFields: ["_time", "_msg"], availableFields: [], refreshSeconds: seconds });
    const paused = useRefreshScheduler(seconds, search.cycle, search.refresh, search.refreshPaused);
    return { search, workspace, paused };
  });
}

function filteredTable(id: string): MessageTableWidgetSpec {
  return { id, kind: "message_table", title: id, layout: { x: 0, y: 0, w: 12, h: 4 },
    query: { filterClause: `level:${id}`, limit: 100 }, columns: ["_msg"], showMessageInNewRow: true,
    sortField: "_time", sortDirection: "descending" };
}

beforeEach(() => { vi.useFakeTimers(); vi.spyOn(Math, "random").mockReturnValue(0.5); });
afterEach(() => { cleanup(); vi.useRealTimers(); vi.restoreAllMocks(); });

describe("independent count in the complete refresh cycle", () => {
  it("shows events immediately and starts the next cycle only a full interval after hits settles", async () => {
    const api = independentApi();
    const count = deferred<SearchHitsSnapshot>();
    api.hits.mockReturnValueOnce(count.promise);
    const { result } = setup(api);
    await act(() => result.current.search.submit(request));
    expect(result.current.search.loading).toBe(false);
    expect(result.current.workspace.tableResults["message-table"].snapshot?.logs).toEqual(page.logs);
    expect(result.current.workspace.results["message-count"].status).toBe("loading");
    expect(result.current.search.cycle?.settled).toBe(false);
    await act(() => vi.advanceTimersByTimeAsync(12_000));
    expect(api.page).toHaveBeenCalledTimes(1);
    expect(api.hits.mock.calls[0][1].aborted).toBe(false);
    await act(async () => count.resolve(hits));
    expect(result.current.search.cycle?.settled).toBe(true);
    expect(result.current.workspace.results["message-count"].status).toBe("ready");
    await act(() => vi.advanceTimersByTimeAsync(4999));
    expect(api.page).toHaveBeenCalledTimes(1);
    await act(() => vi.advanceTimersByTimeAsync(1));
    expect(api.page).toHaveBeenCalledTimes(2);
    expect(api.hits).toHaveBeenCalledTimes(2);
    expect(api.search).not.toHaveBeenCalled();
  });

  it.each([
    new ApiRequestError("overloaded", { status: 429 }),
    new ApiRequestError("count deadline", { code: "SEARCH_TIMEOUT", retryable: true }),
  ])("keeps the page and applies count backoff: %s", async (failure) => {
    const api = independentApi();
    api.hits.mockRejectedValueOnce(failure);
    const { result } = setup(api);
    await act(() => result.current.search.submit(request));
    expect(result.current.search.completed?.count?.status).toBe("unavailable");
    expect(result.current.search.completed?.snapshot).toBe(page);
    expect(result.current.search.error).toBeNull();
    expect(result.current.search.cycle?.outcome).toBe("retryable");
    await act(() => vi.advanceTimersByTimeAsync(9999));
    expect(api.page).toHaveBeenCalledTimes(1);
    await act(() => vi.advanceTimersByTimeAsync(1));
    expect(api.page).toHaveBeenCalledTimes(2);
    expect(result.current.search.cycle?.outcome).toBe("success");
    await act(() => vi.advanceTimersByTimeAsync(5000));
    expect(api.page).toHaveBeenCalledTimes(3);
  });

  it("pauses automatic retries after a permanent count error and recovers on manual search", async () => {
    const api = independentApi();
    api.hits.mockRejectedValueOnce(new ApiRequestError("invalid count", { status: 400 }));
    const { result } = setup(api);
    await act(() => result.current.search.submit(request));
    expect(result.current.paused).toBe(true);
    expect(result.current.workspace.tableResults["message-table"].status).toBe("ready");
    await act(() => vi.advanceTimersByTimeAsync(60_000));
    expect(api.page).toHaveBeenCalledTimes(1);
    await act(() => result.current.search.submit(request));
    expect(result.current.paused).toBe(false);
    await act(() => vi.advanceTimersByTimeAsync(5000));
    expect(api.page).toHaveBeenCalledTimes(3);
  });

  it("waits for the whole queue of distinct filtered counts and keeps count on pagination", async () => {
    const api = independentApi();
    const counts = [deferred<SearchHitsSnapshot>(), deferred<SearchHitsSnapshot>(), deferred<SearchHitsSnapshot>()];
    api.hits.mockImplementation((input) => input.filter_clause
      ? counts[Number(input.filter_clause.at(-1))].promise : Promise.resolve(hits));
    const { result } = setup(api);
    act(() => [0, 1, 2].forEach((index) => result.current.workspace.addWidget(filteredTable(`filter${index}`))));
    await act(() => result.current.search.submit(request));
    expect(api.hits).toHaveBeenCalledTimes(3);
    await act(() => vi.advanceTimersByTimeAsync(6000));
    expect(result.current.search.completed?.generation).toBe(1);
    await act(async () => { counts[0].resolve(hits); counts[1].resolve(hits); });
    expect(api.hits).toHaveBeenCalledTimes(4);
    expect(result.current.search.cycle?.settled).toBe(false);
    await act(() => vi.advanceTimersByTimeAsync(6000));
    expect(result.current.search.completed?.generation).toBe(1);
    await act(async () => counts[2].resolve(hits));
    expect(result.current.search.cycle?.settled).toBe(true);
    act(() => result.current.workspace.tableResults.filter0.setPage(2));
    await act(async () => Promise.resolve());
    expect(api.hits).toHaveBeenCalledTimes(4);
    expect(api.page.mock.calls.at(-1)![0].offset).toBe(100);
    await act(() => vi.advanceTimersByTimeAsync(4999));
    expect(result.current.search.completed?.generation).toBe(1);
    await act(() => vi.advanceTimersByTimeAsync(1));
    expect(result.current.search.completed?.generation).toBe(2);
  });

  it("settles canceled automatic counts and preview, ignores late replies, and allows manual paging", async () => {
    const api = independentApi();
    const { result } = setup(api, 0);
    await act(() => result.current.search.submit(request));
    act(() => result.current.workspace.addWidget(filteredTable("filtered")));
    await act(async () => Promise.resolve());
    const primary = deferred<SearchHitsSnapshot>();
    const filtered = deferred<SearchHitsSnapshot>();
    api.hits.mockImplementation((input) => input.filter_clause ? filtered.promise : primary.promise);
    await act(() => result.current.search.refresh());
    const current = result.current.search.completed!;
    const scalar = createPreset("message_count", { id: "preview", fields: [] });
    let preview!: ReturnType<typeof result.current.workspace.preview>;
    act(() => { preview = result.current.workspace.preview(scalar); });
    let previewResult;
    await act(async () => { result.current.search.cancelAutomatic(); previewResult = await preview; });
    expect(await current.countSettled).toEqual({ status: "stale" });
    expect(previewResult).toMatchObject({ status: "stale" });
    expect(result.current.workspace.tableResults.filtered.count?.status).toBe("stale");
    expect(result.current.search.completed?.count?.status).toBe("stale");
    const countCalls = api.hits.mock.calls.length;
    await act(async () => { primary.resolve(hits); filtered.resolve(hits); });
    expect(result.current.search.completed?.generation).toBe(current.generation);
    expect(result.current.search.completed?.count?.status).toBe("stale");
    expect(result.current.workspace.tableResults.filtered.count?.status).toBe("stale");
    act(() => result.current.workspace.tableResults["message-table"].setPage(2));
    await act(async () => Promise.resolve());
    expect(api.page.mock.calls.at(-1)![0].offset).toBe(100);
    expect(api.page.mock.calls.at(-1)![1].aborted).toBe(false);
    expect(api.hits).toHaveBeenCalledTimes(countCalls);
  });

  it("preserves explicit pagination started while automatic hits is still pending", async () => {
    const api = independentApi();
    const { result } = setup(api, 0);
    await act(() => result.current.search.submit(request));
    const count = deferred<SearchHitsSnapshot>();
    api.hits.mockReturnValueOnce(count.promise);
    await act(() => result.current.search.refresh());
    const current = result.current.search.completed!;
    const nextPage = deferred<SearchPageSnapshot>();
    api.page.mockReturnValueOnce(nextPage.promise);
    act(() => result.current.workspace.tableResults["message-table"].setPage(2));
    const manualSignal = api.page.mock.calls.at(-1)![1];
    act(() => result.current.search.cancelAutomatic());
    expect(api.hits.mock.calls.at(-1)![1].aborted).toBe(true);
    expect(manualSignal.aborted).toBe(false);
    expect(await current.countSettled).toEqual({ status: "stale" });
    await act(() => result.current.search.refresh());
    expect(api.page).toHaveBeenCalledTimes(3);
    await act(async () => nextPage.resolve({ ...page, logs: [{ _msg: "explicit next page" }] }));
    expect(result.current.workspace.tableResults["message-table"].snapshot?.logs[0]._msg).toBe("explicit next page");
    await act(async () => count.resolve(hits));
    expect(result.current.search.completed?.count?.status).toBe("stale");
    await act(() => result.current.search.refresh());
    expect(api.page).toHaveBeenCalledTimes(4);
  });

  it("preserves a manual count failure when the pending automatic count is canceled", async () => {
    const api = independentApi();
    const { result } = setup(api);
    await act(() => result.current.search.submit(request));
    const automaticCount = deferred<SearchHitsSnapshot>();
    api.hits.mockImplementation((input) => input.filter_clause
      ? Promise.reject(new ApiRequestError("invalid manual count", { status: 400 })) : automaticCount.promise);
    await act(() => result.current.search.refresh());
    act(() => result.current.workspace.addWidget(filteredTable("manual")));
    await act(async () => Promise.resolve());
    expect(result.current.search.cycle?.outcome).toBe("permanent");
    act(() => result.current.search.cancelAutomatic());
    expect(result.current.paused).toBe(true);
    expect(result.current.workspace.tableResults.manual.count?.status).toBe("unavailable");
    const calls = api.page.mock.calls.length;
    await act(() => vi.advanceTimersByTimeAsync(60_000));
    expect(api.page).toHaveBeenCalledTimes(calls);
    api.hits.mockResolvedValue(hits);
    await act(() => result.current.search.submit(request));
    expect(result.current.paused).toBe(false);
    await act(async () => automaticCount.resolve(hits));
    expect(result.current.search.completed?.count?.status).toBe("ready");
  });

  it("ends first automatic derived loads as stale when expansion cancels a retry after page failure", async () => {
    const tablePage = deferred<SearchPageSnapshot>();
    const batch = deferred<AggregateBatchSnapshot>();
    const api = { ...independentApi(),
      aggregate: vi.fn<NonNullable<LogExplorerApi["aggregate"]>>().mockReturnValue(batch.promise) };
    api.page.mockRejectedValueOnce(new ApiRequestError("retry first page", { status: 429 }));
    api.page.mockImplementation((input) => input.filter_clause ? tablePage.promise : Promise.resolve(page));
    const { result } = setup(api);
    const scalar = createPreset("message_count", { id: "custom-aggregate", fields: [] });
    act(() => {
      result.current.workspace.addWidget(filteredTable("filtered"));
      result.current.workspace.addWidget({ ...scalar, query: { ...scalar.query, filterClause: "level:info" } });
    });
    await act(() => result.current.search.submit(request));
    await act(() => vi.advanceTimersByTimeAsync(10_000));
    expect(result.current.workspace.tableResults.filtered.status).toBe("loading");
    expect(result.current.workspace.results["custom-aggregate"].status).toBe("loading");
    act(() => result.current.search.cancelAutomatic());
    expect(result.current.workspace.tableResults.filtered.status).toBe("stale");
    expect(result.current.workspace.results["custom-aggregate"].status).toBe("stale");
    expect(result.current.search.cycle?.settled).toBe(true);
    await act(async () => {
      tablePage.resolve(page);
      batch.resolve({ request_id: "late", source_id: page.source_id, results: [],
        resolved_time_range: page.resolved_time_range });
    });
    expect(result.current.workspace.tableResults.filtered.status).toBe("stale");
    expect(result.current.workspace.results["custom-aggregate"].status).toBe("stale");
  });
});
