import { act, renderHook, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { ApiRequestError, type LogExplorerApi, type SearchHitsSnapshot, type SearchPageSnapshot } from "../../shared/api/client";
import { useWorkspaceController } from "../workspace/controller";
import { useMessageTables } from "../workspace/messageTables";
import type { AggregationWidgetSpec, MessageTableWidgetSpec } from "../workspace/model";
import { createPreset } from "../workspace/presets";
import { canReuseEventCount } from "./eventCount";
import { useSearchExecution, type SearchExecution } from "./execution";

const page: SearchPageSnapshot = {
  request_id: "page", source_id: "fixture", resolved_time_range: { start: "2026-09-08T10:00:00.125Z", end: "2026-09-08T10:15:00.250Z" },
  logs: Array.from({ length: 100 }, (_, index) => ({ _msg: `event-${index}`, elapsed_ms: "12.5" })),
  has_next: true, warnings: [], timings_ms: { total: 2, logs: 2, hits: 0 },
};
const hits: SearchHitsSnapshot = { request_id: "hits", source_id: page.source_id,
  resolved_time_range: page.resolved_time_range, hits: { timestamps: [], values: [], total: 1250 }, timings_ms: { total: 1, logs: 0, hits: 1 } };
const request = { source_id: "fixture", query: "service:api", time_range: { type: "relative" as const, duration: "15m" }, limit: 100,
  stream_ids: ["one"], stream_revision: "revision" };
const execution: SearchExecution = { generation: 1, request, snapshot: page,
  timeRange: { type: "absolute", ...page.resolved_time_range },
  pageRequest: { ...request, offset: 0, sort_field: "_time", sort_direction: "descending" },
  count: { status: "ready", hits: hits.hits } };
const table: MessageTableWidgetSpec = { id: "table", kind: "message_table", title: "renamed table",
  layout: { x: 0, y: 0, w: 12, h: 4 }, query: { filterClause: "", limit: 100 },
  columns: ["_msg"], showMessageInNewRow: true, sortField: "_time", sortDirection: "descending" };
const scalar = createPreset("message_count", { id: "arbitrary-id", fields: [] }) as AggregationWidgetSpec;

function independentApi() {
  return { page: vi.fn<NonNullable<LogExplorerApi["page"]>>().mockResolvedValue(page),
    hits: vi.fn<NonNullable<LogExplorerApi["hits"]>>().mockResolvedValue(hits),
    search: vi.fn<LogExplorerApi["search"]>(), aggregate: vi.fn<NonNullable<LogExplorerApi["aggregate"]>>(),
    fields: vi.fn(), fieldValues: vi.fn(), context: vi.fn() } satisfies LogExplorerApi;
}

describe("independent event page and count", () => {
  it("publishes the page and finishes its loading while hits is blocked", async () => {
    const api = independentApi();
    let finish!: (value: SearchHitsSnapshot) => void;
    api.hits.mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
    const { result } = renderHook(() => useSearchExecution(api));
    await act(() => result.current.submit(request));
    expect(result.current.loading).toBe(false);
    expect(result.current.completed?.snapshot.logs).toHaveLength(100);
    expect(result.current.completed?.count?.status).toBe("loading");
    expect(api.page).toHaveBeenCalledWith({ ...request, offset: 0, sort_field: "_time", sort_direction: "descending" }, expect.any(AbortSignal));
    expect(api.hits.mock.calls[0][0]).toMatchObject({ query: request.query, source_id: "fixture", stream_ids: ["one"],
      stream_revision: "revision", time_range: execution.timeRange });
    await act(async () => finish(hits));
    expect(result.current.completed?.count).toMatchObject({ status: "ready", hits: { total: 1250 } });
    expect(api.search).not.toHaveBeenCalled();
  });

  it("keeps current events when count times out without showing zero", async () => {
    const api = independentApi();
    api.hits.mockRejectedValue(new ApiRequestError("Count timeout", { status: 504, code: "UPSTREAM_TIMEOUT" }));
    const { result } = renderHook(() => useSearchExecution(api));
    await act(() => result.current.submit(request));
    await waitFor(() => expect(result.current.completed?.count?.status).toBe("unavailable"));
    expect(result.current.completed?.snapshot).toBe(page);
    expect(result.current.completed?.count?.hits).toBeUndefined();
    expect(result.current.error).toBeNull();
    expect(result.current.stale).toBe(false);
  });

  it("isolates late count from a superseded source/query generation", async () => {
    const api = independentApi();
    let finish!: (value: SearchHitsSnapshot) => void;
    api.hits.mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
    const { result } = renderHook(() => useSearchExecution(api));
    await act(() => result.current.submit(request));
    const oldSignal = api.hits.mock.calls[0][1];
    const nextPage = { ...page, request_id: "second", source_id: "second", logs: [{ _msg: "new scope" }] };
    api.page.mockResolvedValueOnce(nextPage);
    api.hits.mockResolvedValueOnce({ ...hits, source_id: "second", hits: { ...hits.hits, total: 4 } });
    await act(() => result.current.submit({ ...request, source_id: "second", query: "level:error" }));
    await act(async () => finish(hits));
    expect(oldSignal.aborted).toBe(true);
    expect(result.current.completed?.request.query).toBe("level:error");
    expect(result.current.completed?.snapshot.source_id).toBe("second");
    expect(result.current.completed?.count?.hits?.total).toBe(4);
  });

  it("rejects a count response from a different absolute window", async () => {
    const api = independentApi();
    api.hits.mockResolvedValueOnce({ ...hits, resolved_time_range: { ...hits.resolved_time_range, end: "2026-09-08T10:15:00.251Z" } });
    const { result } = renderHook(() => useSearchExecution(api));
    await act(() => result.current.submit(request));
    expect(result.current.completed?.count?.status).toBe("unavailable");
    expect(result.current.completed?.snapshot).toBe(page);
  });

  it("keeps count stale when a dependent range failure precedes a late hits response", async () => {
    const api = independentApi();
    let finish!: (value: SearchHitsSnapshot) => void;
    api.hits.mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
    const { result } = renderHook(() => useSearchExecution(api));
    await act(() => result.current.submit(request));
    act(() => result.current.pause(new ApiRequestError("Диапазон таблицы слишком велик", { code: "QUERY_RANGE_EXCEEDED" })));
    await act(async () => finish(hits));
    expect(api.hits.mock.calls[0][1].aborted).toBe(true);
    expect(result.current.completed?.snapshot).toBe(page);
    expect(result.current.completed?.count?.status).toBe("stale");
    expect(result.current.completed?.count?.hits).toBeUndefined();
    expect(result.current.stale).toBe(true);
    expect(result.current.refreshPaused).toBe(true);
  });

  it("marks previous count stale during a new page request and retains it after page failure", async () => {
    const api = independentApi();
    const { result } = renderHook(() => useSearchExecution(api));
    await act(() => result.current.submit(request));
    let fail!: (reason: Error) => void;
    api.page.mockReturnValueOnce(new Promise((_, reject) => { fail = reject; }));
    let next!: ReturnType<typeof result.current.submit>;
    act(() => { next = result.current.submit({ ...request, query: "different" }); });
    expect(result.current.completed?.count?.status).toBe("stale");
    await act(async () => { fail(new Error("page unavailable")); await next; });
    expect(result.current.completed?.request.query).toBe(request.query);
    expect(result.current.completed?.count).toMatchObject({ status: "stale", hits: { total: 1250 } });
    expect(result.current.stale).toBe(true);
  });

  it("performs one page plus one hits for the standard workspace and discovers fields from that page", async () => {
    const api = independentApi();
    const { result } = renderHook(() => {
      const search = useSearchExecution(api);
      const workspace = useWorkspaceController({ api, query: request.query, timeRange: request.time_range,
        queryLimits: { max_range_seconds: 345600, max_page_offset: 9900, max_aggregation_buckets: 1000, search_deadline_seconds: 10, count_deadline_seconds: 6, aggregate_deadline_seconds: 8 },
        snapshot: search.completed?.snapshot ?? null, execution: search.completed, executionPending: search.loading,
        executionStale: search.stale, initialFields: ["_time", "_msg"], availableFields: [], refreshSeconds: 0 });
      return { search, workspace };
    });
    await act(() => result.current.search.submit(request));
    await waitFor(() => expect(result.current.workspace.tableResults["message-table"]?.status).toBe("ready"));
    expect(result.current.workspace.results["message-count"]).toMatchObject({ status: "ready", rows: [{ count: 1250 }] });
    expect(result.current.workspace.workspace.fieldProfiles.find((profile) => profile.fieldName === "elapsed_ms")?.usageKind).toBe("float");
    expect(api.page).toHaveBeenCalledTimes(1);
    expect(api.hits).toHaveBeenCalledTimes(1);
    expect(api.aggregate).not.toHaveBeenCalled();
    expect(api.fields).not.toHaveBeenCalled();
    act(() => result.current.workspace.tableResults["message-table"].setPage(2));
    await waitFor(() => expect(api.page).toHaveBeenCalledTimes(2));
    expect(api.page.mock.calls[1][0]).toMatchObject({ offset: 100, time_range: execution.timeRange });
    expect(api.hits).toHaveBeenCalledTimes(1);
    expect(result.current.workspace.tableResults["message-table"].count?.hits?.total).toBe(1250);
  });

  it("deduplicates identical custom tables and retains their own count on pagination", async () => {
    const api = independentApi();
    api.hits.mockResolvedValue({ ...hits, hits: { ...hits.hits, total: 4 } });
    const filtered = { ...table, query: { ...table.query, filterClause: "level:error" } };
    const { result } = renderHook(() => useMessageTables(api, execution, false, [filtered, { ...filtered, id: "copy" }], false, undefined, 9900));
    await waitFor(() => expect(result.current.table.count?.status).toBe("ready"));
    expect(api.page).toHaveBeenCalledTimes(1);
    expect(api.hits).toHaveBeenCalledTimes(1);
    expect(result.current.copy.count?.hits?.total).toBe(4);
    expect(api.hits.mock.calls[0][0]).toMatchObject({ filter_clause: "level:error", time_range: execution.timeRange });
    act(() => result.current.table.setPage(2));
    await waitFor(() => expect(api.page).toHaveBeenCalledTimes(2));
    expect(api.hits).toHaveBeenCalledTimes(1);
    expect(result.current.table.count?.hits?.total).toBe(4);
    expect(result.current.copy.page).toBe(1);
  });

  it("does not reuse rows with a different sort and shares count for the same filter", async () => {
    const api = independentApi();
    const { result } = renderHook(() => useMessageTables(api, execution, false, [{ ...table, sortDirection: "ascending" }]));
    await waitFor(() => expect(result.current.table.status).toBe("ready"));
    expect(api.page).toHaveBeenCalledTimes(1);
    expect(api.page.mock.calls[0][0].sort_direction).toBe("ascending");
    expect(api.hits).not.toHaveBeenCalled();
    expect(result.current.table.count?.hits?.total).toBe(1250);
  });

  it("settles canonical count preview using the pending shared hits without another operation", async () => {
    const api = independentApi();
    let finish!: (value: SearchHitsSnapshot) => void;
    api.hits.mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
    const { result } = renderHook(() => {
      const search = useSearchExecution(api);
      const workspace = useWorkspaceController({ api, query: request.query, timeRange: request.time_range,
        snapshot: search.completed?.snapshot ?? null, execution: search.completed, executionPending: search.loading,
        executionStale: search.stale, initialFields: ["_time", "_msg"], availableFields: [], refreshSeconds: 0 });
      return { search, workspace };
    });
    await act(() => result.current.search.submit(request));
    let preview!: ReturnType<typeof result.current.workspace.preview>;
    act(() => { preview = result.current.workspace.preview(scalar); });
    let previewResult;
    await act(async () => { finish(hits); previewResult = await preview; });
    expect(previewResult).toMatchObject({ status: "ready", rows: [{ count: 1250 }] });
    expect(api.hits).toHaveBeenCalledTimes(1);
    expect(api.aggregate).not.toHaveBeenCalled();
  });

  it("propagates a custom table count range failure and aborts a late primary count", async () => {
    const api = independentApi();
    let finish!: (value: SearchHitsSnapshot) => void;
    const rangeFailure = new ApiRequestError("Диапазон подсчёта слишком велик", { status: 400, code: "QUERY_RANGE_EXCEEDED" });
    api.hits.mockReturnValueOnce(new Promise((resolve) => { finish = resolve; })).mockRejectedValueOnce(rangeFailure);
    const filtered = { ...table, query: { ...table.query, filterClause: "level:error" } };
    const { result } = renderHook(() => {
      const search = useSearchExecution(api);
      const tables = useMessageTables(api, search.completed, search.loading, [filtered], search.stale,
        (reason, generation) => { if (search.completed?.generation === generation) search.pause(reason); });
      return { search, tables };
    });
    await act(() => result.current.search.submit(request));
    await waitFor(() => expect(result.current.search.refreshPaused).toBe(true));
    await act(async () => finish(hits));
    expect(result.current.search.completed?.count?.status).toBe("stale");
    expect(result.current.search.completed?.snapshot).toBe(page);
    expect(result.current.tables.table.count?.status).toBe("stale");
    const requests = api.hits.mock.calls.length;
    await act(() => result.current.search.refresh());
    expect(api.hits).toHaveBeenCalledTimes(requests);
  });
});

describe("semantic count eligibility", () => {
  it("matches canonical count by data semantics independently of title/id/displayName", () => {
    expect(canReuseEventCount({ ...scalar, id: "changed", title: "Different name", data: { ...scalar.data,
      metrics: [{ ...scalar.data.metrics[0], id: "different-metric", displayName: "renamed" }] } }, execution)).toBe(true);
    expect(canReuseEventCount({ ...scalar, data: { ...scalar.data, rowLimit: 1 } }, execution)).toBe(true);
  });

  it.each([
    { ...scalar, query: { ...scalar.query, filterClause: "level:error" } },
    { ...scalar, query: { ...scalar.query, limit: 20 } },
    { ...scalar, data: { ...scalar.data, rowLimit: 20 } },
    { ...scalar, data: { ...scalar.data, metrics: [{ ...scalar.data.metrics[0], fieldName: "elapsed_ms" }] } },
    { ...scalar, data: { ...scalar.data, metrics: [{ ...scalar.data.metrics[0], percentile: .5 }] } },
    { ...scalar, data: { ...scalar.data, groupings: [{ id: "service", kind: "field" as const, fieldName: "service", interval: null }] } },
    { ...scalar, data: { ...scalar.data, sort: [{ targetId: "count", direction: "descending" as const }] } },
    { ...scalar, data: { ...scalar.data, metrics: [...scalar.data.metrics, { ...scalar.data.metrics[0], id: "two" }] } },
  ])("preserves independent execution of altered scalar specs %#", (widget) => {
    expect(canReuseEventCount(widget, execution)).toBe(false);
  });

  it.each(["* | stats count()", "_msg:'quoted | text' | limit 100", "_msg:`quoted | text` | sort by (_time)"])("does not bypass pipeline validation for %s", (query) => {
    expect(canReuseEventCount(scalar, { ...execution, request: { ...request, query } })).toBe(false);
  });

  it.each(['_msg:"quoted | text"', "_msg:'quoted | text'", "_msg:`quoted | text`", '_msg:"escaped \\" | text"'])("accepts a filter-stage query with quoted pipes: %s", (query) => {
    expect(canReuseEventCount(scalar, { ...execution, request: { ...request, query } })).toBe(true);
  });
});
