import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { App } from "./App";
import type { AggregateBatchRequest, LogExplorerApi, SearchSnapshot } from "./shared/api/client";

const snapshot: SearchSnapshot = {
  request_id: "search-1",
  source_id: "victorialogs",
  resolved_time_range: { start: "2026-09-05T09:45:00Z", end: "2026-09-05T10:00:00Z" },
  logs: [{ _time: "2026-09-05T09:59:58Z", _msg: "request complete", elapsed_time: 215 }],
  hits: { timestamps: ["2026-09-05T09:45:00Z"], values: [1], total: 1 },
  warnings: [], timings_ms: { total: 12, logs: 10, hits: 8 },
};

beforeEach(() => {
  HTMLDialogElement.prototype.showModal = function () { this.setAttribute("open", ""); };
  HTMLDialogElement.prototype.close = function () { this.removeAttribute("open"); };
  Object.defineProperty(window, "localStorage", { configurable: true, value: new MemoryStorage() });
});

afterEach(() => {
  vi.useRealTimers();
  cleanup();
  window.location.hash = "";
});

describe("REQ-05 search execution", () => {
  it("keeps draft edits inert before and after an explicit submit", async () => {
    const api = testApi();
    const aggregate = vi.mocked(api.aggregate!);
    render(<App api={api} />);
    const query = screen.getByLabelText("LogsQL запрос");

    fireEvent.change(query, { target: { value: "draft:before" } });
    selectRange(screen, "1h");
    expect(api.search).not.toHaveBeenCalled();
    expect(api.aggregate).not.toHaveBeenCalled();

    fireEvent.keyDown(query, { key: "Enter" });
    await waitFor(() => expect(primarySearches(api)).toHaveLength(1));
    await waitFor(() => expect(api.aggregate).toHaveBeenCalled());
    const aggregateCount = aggregate.mock.calls.length;

    fireEvent.change(query, { target: { value: "draft:after" } });
    selectRange(screen, "6h");
    await act(async () => Promise.resolve());
    expect(primarySearches(api)).toHaveLength(1);
    expect(aggregate).toHaveBeenCalledTimes(aggregateCount);
  });

  it("sends the submitted execution context to every aggregation preset", async () => {
    const api = testApi();
    const aggregate = vi.mocked(api.aggregate!);
    render(<App api={api} />);
    const query = screen.getByLabelText("LogsQL запрос");
    fireEvent.change(query, { target: { value: "service:api" } });
    fireEvent.keyDown(query, { key: "Enter" });
    await waitFor(() => expect(api.aggregate).toHaveBeenCalled());

    for (const label of ["Одна метрика", "Группированная таблица", "Временной график"]) {
      fireEvent.click(screen.getByRole("button", { name: "Добавить виджет" }));
      fireEvent.click(screen.getByRole("button", { name: label }));
      fireEvent.click(screen.getByRole("button", { name: "Применить" }));
    }
    await waitFor(() => expect(aggregate.mock.calls.length).toBeGreaterThan(1));
    for (const [request] of aggregate.mock.calls) {
      expect(request?.query).toBe("service:api");
      expect(request?.time_range).toEqual({ type: "absolute", ...snapshot.resolved_time_range });
    }
  });

  it("refreshes the last submitted query, range, and fixed page size", async () => {
    vi.useFakeTimers();
    const api = testApi();
    const aggregate = vi.mocked(api.aggregate!);
    render(<App api={api} />);
    const query = screen.getByLabelText("LogsQL запрос");
    fireEvent.change(query, { target: { value: "service:api" } });
    fireEvent.change(screen.getByLabelText("Обновление"), { target: { value: "5" } });
    fireEvent.keyDown(query, { key: "Enter" });
    await act(async () => Promise.resolve());
    fireEvent.change(query, { target: { value: "draft:edited" } });
    selectRange(screen, "24h");

    await act(async () => vi.advanceTimersByTimeAsync(5_000));
    await act(async () => Promise.resolve());
    expect(primarySearches(api)).toHaveLength(2);
    expect(primarySearches(api)[1]?.[0]).toEqual({
      query: "service:api", time_range: { type: "relative", duration: "15m" }, limit: 100,
    });
  });

  it("uses the submitted snapshot range for explicit preview", async () => {
    const api = testApi();
    const aggregate = vi.mocked(api.aggregate!);
    render(<App api={api} />);
    const query = screen.getByLabelText("LogsQL запрос");
    fireEvent.change(query, { target: { value: "service:api" } });
    fireEvent.keyDown(query, { key: "Enter" });
    await waitFor(() => expect(api.aggregate).toHaveBeenCalled());
    aggregate.mockClear();

    fireEvent.click(screen.getByRole("button", { name: "Редактировать Количество сообщений" }));
    fireEvent.click(screen.getByRole("button", { name: "Обновить предпросмотр" }));
    await waitFor(() => expect(aggregate).toHaveBeenCalledOnce());
    expect(aggregate.mock.calls[0]?.[0]?.query).toBe("service:api");
    expect(aggregate.mock.calls[0]?.[0]?.time_range).toEqual({ type: "absolute", ...snapshot.resolved_time_range });
  });
});

function selectRange(screenApi: typeof screen, value: "1h" | "6h" | "24h") {
  fireEvent.click(screenApi.getByRole("button", { name: "Диапазон времени" }));
  const dialog = screenApi.getByRole("dialog", { name: "Диапазон времени" });
  const labels = { "1h": "1 час", "6h": "6 часов", "24h": "1 день" } as const;
  fireEvent.click(within(dialog).getByRole("button", { name: labels[value] }));
  fireEvent.click(within(dialog).getByRole("button", { name: "Обновить диапазон" }));
}

function primarySearches(api: LogExplorerApi) {
  return vi.mocked(api.search).mock.calls.filter(([request]) => request.offset === undefined);
}

function testApi(): LogExplorerApi {
  return {
    search: vi.fn().mockResolvedValue(snapshot),
    aggregate: vi.fn((request: AggregateBatchRequest) => Promise.resolve({
      request_id: "aggregate-1", source_id: "victorialogs", resolved_time_range: snapshot.resolved_time_range,
      results: request.widgets.map((widget) => ({ status: "ready" as const, widget_id: widget.widget_id, rows: [{ values: { count: 1 } }], truncated: false })),
    })),
    context: vi.fn(), fields: vi.fn(), fieldValues: vi.fn(),
  };
}

class MemoryStorage implements Storage {
  private readonly values = new Map<string, string>();
  get length() { return this.values.size; }
  clear() { this.values.clear(); }
  getItem(key: string) { return this.values.get(key) ?? null; }
  key(index: number) { return [...this.values.keys()][index] ?? null; }
  removeItem(key: string) { this.values.delete(key); }
  setItem(key: string, value: string) { this.values.set(key, value); }
}
