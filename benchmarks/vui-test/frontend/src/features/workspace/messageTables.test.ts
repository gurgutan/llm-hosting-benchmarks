import { act, renderHook, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { ApiRequestError, type LogExplorerApi, type SearchSnapshot } from "../../shared/api/client";
import type { SearchExecution } from "../search/execution";
import type { MessageTableWidgetSpec } from "./model";
import { useMessageTables } from "./messageTables";

const snapshot: SearchSnapshot = {
  request_id: "test", source_id: "victorialogs", logs: [{ _msg: "filtered" }],
  resolved_time_range: { start: "2026-09-05T10:00:00Z", end: "2026-09-05T10:15:00Z" },
  hits: { total: 1, timestamps: [], values: [] }, warnings: [], timings_ms: { total: 1, logs: 1, hits: 1 },
};
const execution: SearchExecution = { generation: 1, snapshot,
  request: { query: "*", time_range: { type: "relative", duration: "15m" }, limit: 200, stream_ids: ["a", "b"], stream_revision: "rev" },
  timeRange: { type: "absolute", ...snapshot.resolved_time_range },
};
const table: MessageTableWidgetSpec = { id: "t", kind: "message_table", title: "table",
  layout: { x: 0, y: 0, w: 12, h: 4 }, query: { filterClause: "level:error", limit: 100 },
  columns: ["_msg"], showMessageInNewRow: true, sortField: "_time", sortDirection: "descending" };
function fakeApi() {
  return { search: vi.fn().mockResolvedValue(snapshot), context: vi.fn(), fields: vi.fn(), fieldValues: vi.fn() } satisfies LogExplorerApi;
}

describe("filtered message tables", () => {
  it("shares one query for identical filters and retains executed stream scope", async () => {
    const api = fakeApi();
    const widgets = [table, { ...table, id: "copy" }];
    const { result, rerender } = renderHook(({ widgets }) => useMessageTables(api, execution, false, widgets), { initialProps: { widgets } });
    await waitFor(() => expect(result.current.copy.status).toBe("ready"));
    expect(api.search).toHaveBeenCalledTimes(1);
    expect(api.search.mock.calls[0][0]).toMatchObject({ stream_ids: ["a", "b"], stream_revision: "rev",
      time_range: execution.timeRange, query: "*", filter_clause: "level:error", limit: 100 });
    rerender({ widgets: widgets.map((widget) => ({ ...widget, layout: { ...widget.layout, w: 6 } })) });
    expect(api.search).toHaveBeenCalledTimes(1);
  });

  it("loads unfiltered tables and waits during execution", async () => {
    const api = fakeApi();
    const { result, rerender } = renderHook(({ widgets, pending }) => useMessageTables(api, execution, pending, widgets),
      { initialProps: { widgets: [{ ...table, query: { ...table.query, filterClause: "" } }], pending: false } });
    await waitFor(() => expect(result.current.t.status).toBe("ready"));
    expect(api.search).toHaveBeenCalledTimes(1);
    rerender({ widgets: [table], pending: true });
    expect(result.current.t.status).toBe("loading");
    expect(api.search).toHaveBeenCalledTimes(1);
    rerender({ widgets: [table], pending: false });
    await waitFor(() => expect(result.current.t.status).toBe("ready"));
  });

  it("aborts superseded table loads without exposing their data", async () => {
    const api = fakeApi();
    let finish: (value: SearchSnapshot) => void = () => {};
    api.search.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
    const { result, rerender } = renderHook(({ pending }) => useMessageTables(api, execution, pending, [table]), { initialProps: { pending: false } });
    await waitFor(() => expect(api.search).toHaveBeenCalledTimes(1));
    rerender({ pending: true });
    expect(api.search.mock.calls[0][1].aborted).toBe(true);
    finish(snapshot);
    expect(result.current.t.snapshot).toBeUndefined();
  });
});

it("pages beyond old limits independently and resets when executed query changes", async () => {
  const api = fakeApi();
  const widgets = [table, { ...table, id: "other" }];
  const { result, rerender } = renderHook(({ run }) => useMessageTables(api, run, false, widgets, false, undefined, 9900),
    { initialProps: { run: execution } });
  await waitFor(() => expect(result.current.t.status).toBe("ready"));
  act(() => result.current.t.setPage(12));
  await waitFor(() => expect(result.current.t.status).toBe("ready"));
  expect(result.current.t.page).toBe(12);
  expect(result.current.other.page).toBe(1);
  expect(api.search.mock.calls.some(([request]) => request.offset === 1100 && request.limit === 100
    && request.time_range.type === "absolute" && request.sort_field === "_time")).toBe(true);
  rerender({ run: { ...execution, generation: 2 } });
  await waitFor(() => expect(result.current.t.status).toBe("ready"));
  expect(result.current.t.page).toBe(1);
});

it("retains completed table rows during and after a failed primary search without reloading", async () => {
  const api = fakeApi();
  const { result, rerender } = renderHook(({ pending }) => useMessageTables(api, execution, pending, [table]),
    { initialProps: { pending: false } });
  await waitFor(() => expect(result.current.t.status).toBe("ready"));
  api.search.mockRejectedValue(new Error("Source unavailable"));
  rerender({ pending: true });
  expect(result.current.t.status).toBe("ready");
  expect(result.current.t.snapshot).toBe(snapshot);
  rerender({ pending: false });
  await waitFor(() => expect(result.current.t.status).toBe("ready"));
  expect(result.current.t.snapshot).toBe(snapshot);
  expect(api.search).toHaveBeenCalledTimes(1);
});

it("retains the previous page snapshot when pagination is rejected by the range limit", async () => {
  const api = fakeApi();
  const onRangeFailure = vi.fn();
  const rangeError = new ApiRequestError("Диапазон слишком велик", {
    status: 400, code: "QUERY_RANGE_EXCEEDED", retryable: false,
  });
  api.search.mockResolvedValueOnce(snapshot).mockRejectedValueOnce(rangeError);
  const { result } = renderHook(() => useMessageTables(api, execution, false, [table], false, onRangeFailure, 9900));
  await waitFor(() => expect(result.current.t.status).toBe("ready"));

  act(() => result.current.t.setPage(2));
  await waitFor(() => expect(result.current.t.status).toBe("stale"));

  expect(result.current.t.snapshot).toBe(snapshot);
  expect(onRangeFailure).toHaveBeenCalledWith(rangeError, execution.generation);
});

it("bounds programmatic page changes by the advertised offset, preserving sort and range", async () => {
  const api = fakeApi();
  const sorted = { ...table, sortField: "row", sortDirection: "ascending" as const };
  const { result } = renderHook(() => useMessageTables(api, execution, false, [sorted], false, undefined, 299));
  await waitFor(() => expect(result.current.t.status).toBe("ready"));
  act(() => result.current.t.setPage(1000000));
  await waitFor(() => expect(result.current.t.status).toBe("ready"));
  expect(result.current.t.page).toBe(3);
  expect(result.current.t.maxPage).toBe(3);
  expect(api.search.mock.lastCall?.[0]).toMatchObject({
    offset: 200, limit: 100, time_range: execution.timeRange, sort_field: "row", sort_direction: "ascending",
  });
  act(() => {
    result.current.t.setPage(Number.NaN);
    result.current.t.setPage(Number.POSITIVE_INFINITY);
  });
  expect(result.current.t.page).toBe(3);
  expect(api.search.mock.calls.every(([request]) => Number(request.offset) <= 299)).toBe(true);
});

it("keeps page one until limits load and clamps an existing page when the cap decreases", async () => {
  const api = fakeApi();
  const { result, rerender } = renderHook(({ cap }: { cap: number | undefined }) =>
    useMessageTables(api, execution, false, [table], false, undefined, cap),
  { initialProps: { cap: undefined as number | undefined } });
  await waitFor(() => expect(result.current.t.status).toBe("ready"));
  act(() => result.current.t.setPage(2));
  expect(result.current.t.page).toBe(1);
  expect(api.search).toHaveBeenCalledTimes(1);
  rerender({ cap: 400 });
  act(() => result.current.t.setPage(5));
  await waitFor(() => expect(result.current.t.status).toBe("ready"));
  expect(result.current.t.page).toBe(5);
  rerender({ cap: 100 });
  await waitFor(() => expect(result.current.t.status).toBe("ready"));
  expect(result.current.t.page).toBe(2);
  expect(api.search.mock.lastCall?.[0].offset).toBe(100);
});
