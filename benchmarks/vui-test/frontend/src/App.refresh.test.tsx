import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { App } from "./App";
import type { AggregateBatchRequest, AggregateBatchSnapshot, LogExplorerApi, SearchSnapshot } from "./shared/api/client";
import { ApiRequestError } from "./shared/api/client";

const snapshot: SearchSnapshot = {
  request_id: "fixture", source_id: "fixture",
  resolved_time_range: { start: "2026-10-01T10:00:00Z", end: "2026-10-01T10:15:00Z" },
  logs: [{ _time: "2026-10-01T10:01:00Z", _msg: "initial event" }],
  hits: { timestamps: [], values: [], total: 1 }, total_count: 200, has_next: true,
  warnings: [], timings_ms: { total: 0, hits: 0, logs: 0 },
};
const nextSnapshot = { ...snapshot, logs: [{ _time: "2026-10-01T10:02:00Z", _msg: "replacement event" }] };

beforeEach(() => {
  window.location.hash = "";
  Object.defineProperty(document, "hidden", { configurable: true, value: false });
  HTMLDialogElement.prototype.showModal = function () { this.setAttribute("open", ""); };
  HTMLDialogElement.prototype.close = function () { this.removeAttribute("open"); };
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.useRealTimers(); window.location.hash = ""; });

function readyAggregate(request: AggregateBatchRequest): AggregateBatchSnapshot {
  return { request_id: "aggregate", source_id: "fixture", resolved_time_range: snapshot.resolved_time_range,
    results: request.widgets.map(({ widget_id }) => ({ widget_id, status: "ready", rows: [{ values: { count: 1 } }], truncated: false })) };
}

async function setup() {
  const api: LogExplorerApi = {
    sources: vi.fn().mockResolvedValue({ sources: [{ id: "fixture", name: "Fixture" }], default_source_id: "fixture",
      query_limits: { max_range_seconds: 345600, max_page_offset: 9900, max_aggregation_buckets: 1000, search_deadline_seconds: 10, count_deadline_seconds: 6, aggregate_deadline_seconds: 8 } }),
    search: vi.fn().mockResolvedValue(snapshot), context: vi.fn(), fields: vi.fn(), fieldValues: vi.fn(),
    aggregate: vi.fn().mockImplementation((request: AggregateBatchRequest) => Promise.resolve(readyAggregate(request))),
  };
  render(<App api={api} />);
  await waitFor(() => expect(screen.getByRole("button", { name: "Найти" }).hasAttribute("disabled")).toBe(false));
  fireEvent.click(screen.getByRole("button", { name: "Найти" }));
  await screen.findByRole("button", { name: "initial event" });
  await waitFor(() => expect(vi.mocked(api.aggregate!).mock.calls).toHaveLength(1));
  vi.useFakeTimers();
  const primaryCalls = () => vi.mocked(api.search).mock.calls.filter(([request]) => request.offset === undefined);
  const enableRefresh = () => fireEvent.change(screen.getByLabelText("Обновление"), { target: { value: "5" } });
  return { api, primaryCalls, enableRefresh };
}

function deferred<T>() {
  let resolve!: (result: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((accept, decline) => { resolve = accept; reject = decline; });
  return { promise, resolve, reject };
}

describe("App refresh integration", () => {
  it("allows a Search longer than 5s to complete before starting another cycle", async () => {
    const { api, primaryCalls, enableRefresh } = await setup();
    const slow = deferred<SearchSnapshot>();
    vi.mocked(api.search).mockReturnValueOnce(slow.promise);
    enableRefresh();
    await act(() => vi.advanceTimersByTimeAsync(5000));
    await act(() => vi.advanceTimersByTimeAsync(15_000));
    expect(primaryCalls()).toHaveLength(2);
    expect(primaryCalls()[1][1].aborted).toBe(false);
    await act(async () => slow.resolve(snapshot));
    await act(() => vi.advanceTimersByTimeAsync(4999));
    expect(primaryCalls()).toHaveLength(2);
    await act(() => vi.advanceTimersByTimeAsync(1));
    expect(primaryCalls()).toHaveLength(3);
  });

  it("waits for slow table and aggregate operations after a fast Search", async () => {
    const { api, primaryCalls, enableRefresh } = await setup();
    const table = deferred<SearchSnapshot>();
    const aggregate = deferred<AggregateBatchSnapshot>();
    vi.mocked(api.search).mockImplementation((request) => request.offset === undefined ? Promise.resolve(snapshot) : table.promise);
    vi.mocked(api.aggregate!).mockReturnValueOnce(aggregate.promise);
    enableRefresh();
    await act(() => vi.advanceTimersByTimeAsync(5000));
    const tableSignal = vi.mocked(api.search).mock.calls.at(-1)![1];
    const aggregateCall = vi.mocked(api.aggregate!).mock.calls.at(-1)!;
    await act(() => vi.advanceTimersByTimeAsync(15_000));
    expect(primaryCalls()).toHaveLength(2);
    expect(tableSignal.aborted).toBe(false);
    expect(aggregateCall[1].aborted).toBe(false);
    await act(async () => table.resolve(snapshot));
    await act(() => vi.advanceTimersByTimeAsync(5000));
    expect(primaryCalls()).toHaveLength(2);
    await act(async () => aggregate.resolve(readyAggregate(aggregateCall[0])));
    await act(() => vi.advanceTimersByTimeAsync(4999));
    expect(primaryCalls()).toHaveLength(2);
    await act(() => vi.advanceTimersByTimeAsync(1));
    expect(primaryCalls()).toHaveLength(3);
  });

  it("protects an expanded event from a late automatic Search response", async () => {
    const { api, primaryCalls, enableRefresh } = await setup();
    const slow = deferred<SearchSnapshot>();
    vi.mocked(api.search).mockReturnValueOnce(slow.promise);
    enableRefresh();
    await act(() => vi.advanceTimersByTimeAsync(5000));
    fireEvent.click(screen.getByRole("button", { name: "initial event" }));
    expect(primaryCalls()[1][1].aborted).toBe(true);
    await act(async () => slow.resolve(nextSnapshot));
    await act(() => vi.advanceTimersByTimeAsync(15_000));
    expect(primaryCalls()).toHaveLength(2);
    expect(screen.getByLabelText("Поля события 1")).not.toBeNull();
    expect(screen.queryByText("replacement event")).toBeNull();
    vi.mocked(api.search).mockResolvedValue(snapshot);
    fireEvent.click(screen.getByRole("button", { name: "Следующая страница" }));
    await act(async () => Promise.resolve());
    expect(vi.mocked(api.search).mock.calls.at(-1)![0].offset).toBe(100);
    expect(vi.mocked(api.search).mock.calls.at(-1)![1].aborted).toBe(false);
    enableRefresh();
    expect(screen.queryByLabelText("Поля события 1")).toBeNull();
    await act(() => vi.advanceTimersByTimeAsync(5000));
    expect(primaryCalls()).toHaveLength(3);
  });

  it("protects the displayed table from late automatic descendant responses", async () => {
    const { api, primaryCalls, enableRefresh } = await setup();
    const table = deferred<SearchSnapshot>();
    const aggregate = deferred<AggregateBatchSnapshot>();
    vi.mocked(api.search).mockImplementation((request) => request.offset === undefined ? Promise.resolve(snapshot) : table.promise);
    vi.mocked(api.aggregate!).mockReturnValueOnce(aggregate.promise);
    enableRefresh();
    await act(() => vi.advanceTimersByTimeAsync(5000));
    const tableSignal = vi.mocked(api.search).mock.calls.at(-1)![1];
    const aggregateCall = vi.mocked(api.aggregate!).mock.calls.at(-1)!;
    fireEvent.click(screen.getByRole("button", { name: "initial event" }));
    expect(tableSignal.aborted).toBe(true);
    expect(aggregateCall[1].aborted).toBe(true);
    await act(async () => { table.resolve(nextSnapshot); aggregate.resolve(readyAggregate(aggregateCall[0])); });
    await act(() => vi.advanceTimersByTimeAsync(15_000));
    expect(primaryCalls()).toHaveLength(2);
    expect(screen.getByLabelText("Поля события 1")).not.toBeNull();
    expect(screen.queryByText("replacement event")).toBeNull();
    enableRefresh();
    await act(() => vi.advanceTimersByTimeAsync(5000));
    expect(primaryCalls()).toHaveLength(3);
  });

  it("keeps a manual Search alive when the previous event is expanded", async () => {
    const { api, primaryCalls, enableRefresh } = await setup();
    const slow = deferred<SearchSnapshot>();
    vi.mocked(api.search).mockImplementation((request) => request.offset === undefined ? slow.promise : Promise.resolve(nextSnapshot));
    enableRefresh();
    fireEvent.keyDown(screen.getByLabelText("LogsQL запрос"), { key: "Enter" });
    fireEvent.click(screen.getByRole("button", { name: "initial event" }));
    expect(primaryCalls()[1][1].aborted).toBe(false);
    await act(async () => slow.resolve(nextSnapshot));
    expect(screen.getByRole("button", { name: "replacement event" })).not.toBeNull();
    expect(screen.queryByLabelText("Поля события 1")).toBeNull();
    await act(() => vi.advanceTimersByTimeAsync(15_000));
    expect(primaryCalls()).toHaveLength(2);
  });

  it("ignores a late range rejection from an automatic table canceled by expansion", async () => {
    const { api, primaryCalls, enableRefresh } = await setup();
    const table = deferred<SearchSnapshot>();
    vi.mocked(api.search).mockImplementation((request) => request.offset === undefined ? Promise.resolve(snapshot) : table.promise);
    enableRefresh();
    await act(() => vi.advanceTimersByTimeAsync(5000));
    const signal = vi.mocked(api.search).mock.calls.at(-1)![1];
    fireEvent.click(screen.getByRole("button", { name: "initial event" }));
    expect(signal.aborted).toBe(true);
    await act(async () => table.reject(new ApiRequestError("Late range error", {
      code: "QUERY_RANGE_EXCEEDED", status: 400, retryable: false,
    })));
    expect(screen.queryByText("Показаны устаревшие результаты")).toBeNull();
    expect(screen.queryByText("Автообновление приостановлено")).toBeNull();
    expect(screen.getByLabelText("Поля события 1")).not.toBeNull();
    vi.mocked(api.search).mockResolvedValue(snapshot);
    enableRefresh();
    await act(() => vi.advanceTimersByTimeAsync(5000));
    expect(primaryCalls()).toHaveLength(3);
    expect(screen.queryByText("Автообновление приостановлено")).toBeNull();
  });

  it("cancels all pending descendants when a new manual Search supersedes them", async () => {
    const { api, primaryCalls, enableRefresh } = await setup();
    const table = deferred<SearchSnapshot>();
    const aggregate = deferred<AggregateBatchSnapshot>();
    vi.mocked(api.search).mockImplementation((request) => request.offset === undefined ? Promise.resolve(snapshot) : table.promise);
    vi.mocked(api.aggregate!).mockReturnValueOnce(aggregate.promise);
    enableRefresh();
    await act(() => vi.advanceTimersByTimeAsync(5000));
    const tableSignal = vi.mocked(api.search).mock.calls.at(-1)![1];
    const aggregateSignal = vi.mocked(api.aggregate!).mock.calls.at(-1)![1];
    fireEvent.keyDown(screen.getByLabelText("LogsQL запрос"), { key: "Enter" });
    expect(primaryCalls()).toHaveLength(3);
    expect(tableSignal.aborted).toBe(true);
    expect(aggregateSignal.aborted).toBe(true);
  });

  it("resumes after expanding an event from a completed automatic cycle", async () => {
    const { primaryCalls, enableRefresh } = await setup();
    enableRefresh();
    await act(() => vi.advanceTimersByTimeAsync(5000));
    expect(primaryCalls()).toHaveLength(2);
    fireEvent.click(screen.getByRole("button", { name: "initial event" }));
    enableRefresh();
    expect(screen.queryByLabelText("Поля события 1")).toBeNull();
    await act(() => vi.advanceTimersByTimeAsync(5000));
    expect(primaryCalls()).toHaveLength(3);
  });

  it("keeps a user pagination request alive after a completed automatic cycle", async () => {
    const { api, primaryCalls, enableRefresh } = await setup();
    vi.mocked(api.search).mockResolvedValue({ ...snapshot, total_count: 200, has_next: true });
    enableRefresh();
    await act(() => vi.advanceTimersByTimeAsync(5000));
    const table = deferred<SearchSnapshot>();
    vi.mocked(api.search).mockReturnValueOnce(table.promise);
    fireEvent.click(screen.getByRole("button", { name: "Следующая страница" }));
    const signal = vi.mocked(api.search).mock.calls.at(-1)![1];
    fireEvent.click(screen.getByRole("button", { name: "initial event" }));
    expect(signal.aborted).toBe(false);
    await act(async () => table.resolve(nextSnapshot));
    expect(screen.getByRole("button", { name: "replacement event" })).not.toBeNull();
    expect(primaryCalls()).toHaveLength(2);
  });

  it("keeps a user widget query alive after a completed automatic cycle", async () => {
    const { api, primaryCalls, enableRefresh } = await setup();
    enableRefresh();
    await act(() => vi.advanceTimersByTimeAsync(5000));
    const aggregate = deferred<AggregateBatchSnapshot>();
    vi.mocked(api.aggregate!).mockReturnValueOnce(aggregate.promise);
    fireEvent.click(screen.getByRole("button", { name: "Редактировать Количество сообщений" }));
    fireEvent.change(screen.getByLabelText("Дополнительный фильтр"), { target: { value: "service:fixture" } });
    fireEvent.click(screen.getByRole("button", { name: "Применить" }));
    const call = vi.mocked(api.aggregate!).mock.calls.at(-1)!;
    expect(call[0].widgets[0].filter_clause).toBe("service:fixture");
    fireEvent.click(screen.getByRole("button", { name: "initial event" }));
    expect(call[1].aborted).toBe(false);
    await act(async () => aggregate.resolve(readyAggregate(call[0])));
    await act(() => vi.advanceTimersByTimeAsync(15_000));
    expect(primaryCalls()).toHaveLength(2);
  });

  it.each(["warning", "aggregate"])("backs off a nested %s overload instead of permanent pause", async (kind) => {
    const { api, primaryCalls, enableRefresh } = await setup();
    const overload = { code: "UPSTREAM_OVERLOADED", message: "Busy", retryable: true };
    if (kind === "warning") vi.mocked(api.search).mockResolvedValue({ ...snapshot, warnings: [overload] });
    else vi.mocked(api.aggregate!).mockImplementation((request) => Promise.resolve({ ...readyAggregate(request),
      results: request.widgets.map(({ widget_id }) => ({ widget_id, status: "error", ...overload })) }));
    vi.spyOn(Math, "random").mockReturnValue(0.5);
    enableRefresh();
    await act(() => vi.advanceTimersByTimeAsync(5000));
    expect(primaryCalls()).toHaveLength(2);
    expect(screen.queryByText("Автообновление приостановлено")).toBeNull();
    await act(() => vi.advanceTimersByTimeAsync(9999));
    expect(primaryCalls()).toHaveLength(2);
    await act(() => vi.advanceTimersByTimeAsync(1));
    expect(primaryCalls()).toHaveLength(3);
  });
});
