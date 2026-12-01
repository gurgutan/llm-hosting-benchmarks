import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "./App";
import type { LogExplorerApi, SearchSnapshot } from "./shared/api/client";
import { downloadExport } from "./features/search/export";

vi.mock("./features/search/export", async (original) => ({ ...await original<typeof import("./features/search/export")>(), downloadExport: vi.fn() }));
const snapshot: SearchSnapshot = {
  request_id: "export", source_id: "one", logs: [{ _time: "2026-09-13T10:01:00Z", _msg: "сообщение", service: "api" }],
  resolved_time_range: { start: "2026-09-13T10:00:00Z", end: "2026-09-13T10:15:00Z" },
  hits: { timestamps: [], values: [], total: 1 }, warnings: [], timings_ms: { total: 0, logs: 0, hits: 0 },
};
beforeEach(() => {
  HTMLDialogElement.prototype.showModal = function () { this.setAttribute("open", ""); };
  vi.mocked(downloadExport).mockClear();
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); window.location.hash = ""; });
function setup() {
  const search = vi.fn<LogExplorerApi["search"]>().mockResolvedValue(snapshot);
  const api: LogExplorerApi = { search, fields: vi.fn().mockResolvedValue({ fields: [] }), fieldValues: vi.fn(), context: vi.fn() };
  render(<App api={api} />);
  return search;
}
function open() { fireEvent.click(screen.getByRole("button", { name: "Экспорт сообщений" })); return screen.getByRole("dialog"); }
function start() { fireEvent.click(screen.getByRole("button", { name: "Начать загрузку" })); }
function selectRange(value: "1h") {
  fireEvent.click(screen.getByRole("button", { name: "Диапазон времени" }));
  const dialog = screen.getByRole("dialog", { name: "Диапазон времени" });
  fireEvent.click(within(dialog).getByRole("button", { name: value === "1h" ? "1 час" : value }));
  fireEvent.click(within(dialog).getByRole("button", { name: "Обновить диапазон" }));
}

describe("search export flow", () => {
  it("runs the edited base search then exports its resolved window beyond the displayed page", async () => {
    const search = setup();
    fireEvent.click(screen.getByRole("button", { name: "Найти" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Найти" }).hasAttribute("disabled")).toBe(false));
    fireEvent.change(screen.getByLabelText("LogsQL запрос"), { target: { value: "service:new" } });
    selectRange("1h");
    search.mockClear();
    search.mockImplementation(async (request) => request.limit === 10000 ? { ...snapshot, logs: Array.from({ length: 1200 }, () => snapshot.logs[0]) } : snapshot);
    const dialog = open();
    expect((within(dialog).getByLabelText("Формат") as HTMLSelectElement).value).toBe("jsonl");
    expect(within(dialog).getByLabelText("Колонки экспорта").textContent).toContain("_time");
    start();
    await waitFor(() => expect(downloadExport).toHaveBeenCalledOnce());
    expect(search.mock.calls[0][0]).toMatchObject({ query: "service:new", time_range: { type: "relative", from: "1h", until: "now" }, limit: 100 });
    const exported = search.mock.calls.find(([request]) => request.limit === 10000)![0];
    expect(exported).toMatchObject({ source_id: "one", query: "service:new", time_range: { type: "absolute", ...snapshot.resolved_time_range }, offset: 0, sort_field: "_time", sort_direction: "descending" });
    expect(exported.filter_clause).toBeUndefined();
    expect(vi.mocked(downloadExport).mock.calls[0][0].trim().split("\n")).toHaveLength(1200);
    expect(screen.queryByRole("dialog")).toBeNull();
  });
  it("exports reordered CSV columns with a clamped limit and truthful truncation message", async () => {
    const search = setup();
    search.mockImplementation(async (request) => ({ ...snapshot, has_next: request.limit === 10000 }));
    const dialog = open();
    fireEvent.click(within(dialog).getByRole("button", { name: "Переместить _msg вверх" }));
    fireEvent.change(within(dialog).getByLabelText("Формат"), { target: { value: "csv" } });
    fireEvent.change(within(dialog).getByLabelText("Лимит сообщений"), { target: { value: "20000" } });
    start();
    await waitFor(() => expect(downloadExport).toHaveBeenCalledOnce());
    expect(downloadExport).toHaveBeenCalledWith('_msg,_time\r\nсообщение,2026-09-13T10:01:00Z\r\n', "csv");
    expect(screen.getByText("Выгружено не всё: только 10000 сообщений")).not.toBeNull();
  });
  it("cancel before starting performs no search or download", () => {
    const search = setup(); open();
    fireEvent.click(screen.getByRole("button", { name: "Отмена" }));
    expect(search).not.toHaveBeenCalled(); expect(downloadExport).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Экспорт сообщений" }));
  });
  it.each(["base", "export"])("aborts the %s request and ignores late responses", async (stage) => {
    const search = setup();
    let resolve!: (value: SearchSnapshot) => void;
    let signal!: AbortSignal;
    search.mockImplementation((request, incoming) => {
      if (stage === "base" || request.limit === 10000) { signal = incoming; return new Promise((accept) => { resolve = accept; }); }
      return Promise.resolve(snapshot);
    });
    open(); start();
    await waitFor(() => expect(signal).toBeDefined());
    fireEvent.click(screen.getByRole("button", { name: "Отмена" }));
    expect(signal.aborted).toBe(true);
    await act(async () => { resolve(snapshot); });
    expect(downloadExport).not.toHaveBeenCalled();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByRole("button", { name: "Найти" }).hasAttribute("disabled")).toBe(false);
  });
  it("does not export a previous result after a failed new search and allows retry", async () => {
    const search = setup();
    search.mockRejectedValueOnce(new Error("offline"));
    open(); start();
    await screen.findByText("Не удалось выполнить поиск. Проверьте параметры и повторите загрузку.");
    expect(downloadExport).not.toHaveBeenCalled();
    start(); await waitFor(() => expect(downloadExport).toHaveBeenCalledOnce());
  });
  it("keeps export errors in the dialog and rejects invalid limits before querying", async () => {
    const search = setup();
    open(); fireEvent.change(screen.getByLabelText("Лимит сообщений"), { target: { value: "-1" } }); start();
    expect(screen.getByRole("alert").textContent).toContain("положительным целым"); expect(search).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText("Лимит сообщений"), { target: { value: "1" } });
    search.mockImplementation(async (request) => { if (request.limit === 1) throw new Error("Слишком большой ответ"); return snapshot; });
    start(); await screen.findByText("Слишком большой ответ"); expect(downloadExport).not.toHaveBeenCalled();
  });
  it("invalidates an in-flight export when the search context changes", async () => {
    const search = setup();
    let resolve!: (value: SearchSnapshot) => void;
    let signal!: AbortSignal;
    search.mockImplementation((request, incoming) => {
      if (request.limit === 10000) { signal = incoming; return new Promise((accept) => { resolve = accept; }); }
      return Promise.resolve(snapshot);
    });
    open(); start();
    await waitFor(() => expect(signal).toBeDefined());
    fireEvent.change(screen.getByLabelText("LogsQL запрос"), { target: { value: "changed" } });
    expect(signal.aborted).toBe(true);
    await act(async () => { resolve(snapshot); });
    expect(downloadExport).not.toHaveBeenCalled();
    expect(screen.queryByRole("dialog")).toBeNull();
  });
  it("does not warn about truncation when exactly 10000 rows exhaust the result", async () => {
    const search = setup();
    search.mockImplementation(async (request) => request.limit === 10000
      ? { ...snapshot, logs: Array.from({ length: 10000 }, () => snapshot.logs[0]), has_next: false }
      : snapshot);
    open(); start(); await waitFor(() => expect(downloadExport).toHaveBeenCalledOnce());
    expect(screen.getByText("Передано на загрузку: 10000 сообщений")).not.toBeNull();
    expect(screen.queryByText(/Выгружено не всё/)).toBeNull();
  });
});
