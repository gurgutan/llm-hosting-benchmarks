import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { decodeTableTransfer } from "./features/search/tableTransfer";
import { App } from "./App";
import type { LogExplorerApi, SearchSnapshot } from "./shared/api/client";
import type { WorkspaceRecord } from "./features/workspace/catalogApi";

beforeEach(() => {
  Object.defineProperty(window, "localStorage", { configurable: true, value: new MemoryStorage() });
  HTMLDialogElement.prototype.showModal = function () { this.setAttribute("open", ""); };
  HTMLDialogElement.prototype.close = function () { this.removeAttribute("open"); };
});

afterEach(() => {
  vi.useRealTimers();
  cleanup();
  window.location.hash = "";
});

const snapshot: SearchSnapshot = {
  request_id: "request-1",
  source_id: "default",
  resolved_time_range: {
    start: "2026-09-03T09:45:00Z",
    end: "2026-09-03T10:00:00Z",
  },
  logs: [
    {
      _time: "2026-09-03T09:59:58Z",
      _msg: "request complete",
      elapsed_time: 215,
    },
  ],
  hits: {
    timestamps: ["2026-09-03T09:45:00Z"],
    values: [1],
    total: 1,
  },
  warnings: [],
  timings_ms: { total: 12, logs: 10, hits: 8 },
};

function fakeApi(): LogExplorerApi {
  const records: WorkspaceRecord[] = [];
  return {
    workspaces: {
      list: async () => ({ workspaces: records.map((record) => ({ ...record, title: record.workspace.title, source_id: record.workspace.sourceId })) }),
      create: async (workspace) => {
        const record = { id: String(records.length), revision: 1, created_at: "now", updated_at: "now", workspace };
        records.push(record);
        return record;
      },
      get: async (id) => records.find((record) => record.id === id)!,
      update: vi.fn(), remove: vi.fn(),
    },
    search: vi.fn().mockResolvedValue(snapshot),
    context: vi.fn(),
    fields: vi.fn(),
    fieldValues: vi.fn(),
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

function openTimeRange() {
  fireEvent.click(screen.getByRole("button", { name: "Диапазон времени" }));
  return screen.getByRole("dialog", { name: "Диапазон времени" });
}

function applyRelative(label: "15 минут" | "1 час" | "6 часов" | "1 день") {
  const dialog = openTimeRange();
  fireEvent.click(within(dialog).getByRole("tab", { name: "Relative" }));
  fireEvent.click(within(dialog).getByRole("button", { name: label }));
  fireEvent.click(within(dialog).getByRole("button", { name: "Обновить диапазон" }));
}

describe("App", () => {
  it("uses the label statistics default title and updated dirty status", () => {
    render(<App api={fakeApi()} />);

    expect(screen.getByText("Статистика лэйблов")).not.toBeNull();
    expect(screen.getByText("Не сохранено")).not.toBeNull();
    fireEvent.change(screen.getByLabelText("LogsQL запрос"), { target: { value: "service:api" } });

    expect(screen.getByText("Обновлено")).not.toBeNull();
    expect(screen.queryByText("Есть изменения")).toBeNull();
  });

  it("offers the refresh intervals required by the prototype", () => {
    render(<App api={fakeApi()} />);

    const refresh = screen.getByLabelText("Обновление") as HTMLSelectElement;
    expect(screen.queryByRole("status", { name: /Автообновление включено/ })).toBeNull();
    expect([...refresh.options].map((option) => option.value)).toEqual([
      "0",
      "5",
      "15",
      "120",
      "300",
    ]);
    fireEvent.change(refresh, { target: { value: "15" } });
    const indicator = screen.getByRole("status", { name: "Автообновление включено, интервал 15 с" });
    expect(indicator.querySelector<SVGCircleElement>(".refresh-indicator-progress")?.style.animationDuration).toBe("15s");
    fireEvent.change(refresh, { target: { value: "0" } });
    expect(screen.queryByRole("status", { name: /Автообновление включено/ })).toBeNull();
  });

  it.each([5, 15, 120, 300])("stops periodic requests after opening an event with a %s second interval", async (seconds) => {
    const api = fakeApi();
    render(<App api={api} />);
    const input = screen.getByLabelText("LogsQL запрос");
    fireEvent.change(input, { target: { value: "container_service: api" } });
    fireEvent.keyDown(input, { key: "Enter" });
    await screen.findByRole("button", { name: "request complete" });
    const refresh = screen.getByLabelText("Обновление") as HTMLSelectElement;
    vi.useFakeTimers();
    const initialRequests = vi.mocked(api.search).mock.calls.length;
    fireEvent.change(refresh, { target: { value: String(seconds) } });
    await act(async () => vi.advanceTimersByTimeAsync(seconds * 1000));
    expect(vi.mocked(api.search).mock.calls.length).toBeGreaterThan(initialRequests);
    const requestsBeforeExpand = vi.mocked(api.search).mock.calls.length;

    fireEvent.click(screen.getByRole("button", { name: "request complete" }));
    expect((screen.getByLabelText("Обновление") as HTMLSelectElement).value).toBe("0");
    expect(screen.queryByRole("status", { name: /Автообновление включено/ })).toBeNull();
    await act(async () => vi.advanceTimersByTimeAsync(seconds * 2000));
    expect(api.search).toHaveBeenCalledTimes(requestsBeforeExpand);
    expect(screen.getByLabelText("Поля события 1")).not.toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "request complete" }));
    expect((screen.getByLabelText("Обновление") as HTMLSelectElement).value).toBe("0");
    await act(async () => vi.advanceTimersByTimeAsync(seconds * 1000));
    expect(api.search).toHaveBeenCalledTimes(requestsBeforeExpand);

    fireEvent.keyDown(input, { key: "Enter" });
    await act(async () => Promise.resolve());
    expect(vi.mocked(api.search).mock.calls.length).toBeGreaterThan(requestsBeforeExpand);
  });

  it("stops auto-refresh when an event is opened in the editor preview", async () => {
    const api = fakeApi();
    render(<App api={api} />);
    fireEvent.click(screen.getByRole("button", { name: "Найти" }));
    await screen.findByRole("button", { name: "request complete" });
    fireEvent.click(screen.getByRole("button", { name: "Редактировать Все сообщения" }));
    fireEvent.click(screen.getByRole("button", { name: "Обновить предпросмотр" }));
    await screen.findByRole("button", { name: "request complete" });
    const refresh = screen.getByLabelText("Обновление") as HTMLSelectElement;
    vi.useFakeTimers();
    fireEvent.change(refresh, { target: { value: "5" } });
    const requestsBeforeExpand = vi.mocked(api.search).mock.calls.length;

    fireEvent.click(screen.getByRole("button", { name: "request complete" }));
    expect((screen.getByLabelText("Обновление") as HTMLSelectElement).value).toBe("0");
    await act(async () => vi.advanceTimersByTimeAsync(10_000));
    expect(api.search).toHaveBeenCalledTimes(requestsBeforeExpand);
    expect(screen.getByLabelText("Поля события 1")).not.toBeNull();

    const requestsBeforeResume = vi.mocked(api.search).mock.calls.length;
    fireEvent.change(refresh, { target: { value: "5" } });
    expect(refresh.value).toBe("5");
    expect(screen.queryByLabelText("Поля события 1")).toBeNull();
    await act(async () => vi.advanceTimersByTimeAsync(5_000));
    expect(vi.mocked(api.search).mock.calls.length).toBeGreaterThan(requestsBeforeResume);
  });

  it("collapses an expanded event before resuming auto-refresh", async () => {
    const api = fakeApi();
    render(<App api={api} />);
    fireEvent.click(screen.getByRole("button", { name: "Найти" }));
    await screen.findByRole("button", { name: "request complete" });
    fireEvent.click(screen.getByRole("button", { name: "request complete" }));
    expect(screen.getByLabelText("Поля события 1")).not.toBeNull();

    vi.useFakeTimers();
    const requestsBeforeResume = vi.mocked(api.search).mock.calls.length;
    const refresh = screen.getByLabelText("Обновление") as HTMLSelectElement;
    fireEvent.change(refresh, { target: { value: "5" } });
    expect(refresh.value).toBe("5");
    expect(screen.queryByLabelText("Поля события 1")).toBeNull();
    await act(async () => vi.advanceTimersByTimeAsync(5_000));
    expect(vi.mocked(api.search).mock.calls.length).toBeGreaterThan(requestsBeforeResume);
  });

  it("opens search tools as labelled side panels", () => {
    render(<App api={fakeApi()} />);

    fireEvent.click(screen.getByRole("button", { name: "Поля" }));
    expect(screen.getByRole("complementary", { name: "Выбор полей" })).not.toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Закрыть поля" }));
    expect(screen.queryByRole("complementary", { name: "Выбор полей" })).toBeNull();
  });

  it("opens and dismisses a widget action menu", () => {
    render(<App api={fakeApi()} />);
    const trigger = screen.getByRole("button", { name: "Действия Количество сообщений" });

    fireEvent.click(trigger);
    expect(screen.getByRole("menu", { name: "Действия Количество сообщений" })).not.toBeNull();
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("menu", { name: "Действия Количество сообщений" })).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });

  it("validates an incomplete absolute range without throwing", () => {
    render(<App api={fakeApi()} />);

    const dialog = openTimeRange();
    fireEvent.click(within(dialog).getByRole("tab", { name: "Absolute" }));
    const start = within(dialog).getByLabelText("Начало HH");

    expect(() => fireEvent.change(start, { target: { value: "" } })).not.toThrow();
    fireEvent.click(within(dialog).getByRole("button", { name: "Обновить диапазон" }));
    expect(within(dialog).getByRole("alert").textContent).toContain("Укажите корректные дату и время");
    expect(screen.getByRole("button", { name: "Найти" })).not.toHaveProperty("disabled", true);
  });

  it("blocks a range above the server limit and resumes after a corrected execution", async () => {
    const api = {
      ...fakeApi(),
      sources: vi.fn().mockResolvedValue({
        sources: [{ id: "default", name: "Default" }],
        default_source_id: "default",
        query_limits: { max_range_seconds: 3600, max_page_offset: 9900, max_aggregation_buckets: 1000, search_deadline_seconds: 10, aggregate_deadline_seconds: 8, count_deadline_seconds: 6 },
      }),
    };
    render(<App api={api} />);
    await waitFor(() => expect(api.sources).toHaveBeenCalledOnce());
    applyRelative("6 часов");
    expect(screen.getByRole("alert").textContent).toContain("1 ч");
    expect(screen.getByRole("button", { name: "Найти" })).toHaveProperty("disabled", true);
    expect(api.search).not.toHaveBeenCalled();
    applyRelative("1 час");
    fireEvent.click(screen.getByRole("button", { name: "Найти" }));
    await waitFor(() => expect(api.search).toHaveBeenCalledOnce());
  });

  it("runs a search on Enter and shows total count with logs", async () => {
    const api = { ...fakeApi(), aggregate: vi.fn().mockResolvedValue({ request_id: "aggregate", source_id: "default", resolved_time_range: snapshot.resolved_time_range, results: [{ widget_id: "message-count", status: "ready", rows: [{ values: { count: 3000 } }], truncated: false }] }) };
    render(<App api={api} />);

    const input = screen.getByLabelText("LogsQL запрос");
    fireEvent.change(input, { target: { value: "container_service: api" } });
    fireEvent.keyDown(input, { key: "Enter" });

    await waitFor(() => expect(api.search).toHaveBeenCalledOnce());
    expect(api.search).toHaveBeenCalledWith(
      {
        query: "container_service: api",
        time_range: { type: "relative", duration: "15m" },
        limit: 100,
        source_id: undefined,
      },
      expect.any(AbortSignal),
    );
    expect(await screen.findByText("request complete")).not.toBeNull();
    expect(screen.getByText("1 событие")).not.toBeNull();
    expect(
      await screen.findByLabelText("Количество сообщений", { selector: "output" }),
    ).not.toBeNull();
    expect(screen.getByRole("table", { name: "Логи" })).not.toBeNull();
    expect(screen.getByRole("columnheader", { name: "timestamp" })).not.toBeNull();
    expect(screen.getByRole("cell", { name: "request complete" })).not.toBeNull();
  });

  it("shows an explicit empty state", async () => {
    const api = fakeApi();
    vi.mocked(api.search).mockResolvedValue({
      ...snapshot,
      logs: [],
      hits: { timestamps: [], values: [], total: 0 },
    });
    render(<App api={api} />);

    fireEvent.change(screen.getByLabelText("LogsQL запрос"), {
      target: { value: "level:missing" },
    });
    fireEvent.keyDown(screen.getByLabelText("LogsQL запрос"), { key: "Enter" });

    expect(await screen.findByText("События не найдены")).not.toBeNull();
  });

  it("saves and loads searches through explicit dialogs", async () => {
    render(<App api={fakeApi()} />);

    expect(screen.queryByLabelText("Название окна")).toBeNull();
    const loadTrigger = screen.getByRole("button", { name: /^Load$/ });
    fireEvent.click(loadTrigger);
    expect(screen.getByText("Нет сохранённых поисков.")).not.toBeNull();
    await waitFor(() => expect(screen.queryByText("Обращение к серверу…")).toBeNull());
    await act(async () => {});
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("dialog", { name: "Load search" })).toBeNull();
    expect(document.activeElement).toBe(loadTrigger);
    fireEvent.click(screen.getByRole("button", { name: /^Save$/ }));
    const saveDialog = screen.getByRole("dialog", { name: "Save search" });
    const title = within(saveDialog).getByLabelText("Enter title") as HTMLInputElement;
    const confirm = within(saveDialog).getByRole("button", { name: /^Save$/ });
    expect(document.activeElement).toBe(title);
    fireEvent.change(title, { target: { value: "" } });
    expect(confirm.hasAttribute("disabled")).toBe(true);
    fireEvent.click(within(saveDialog).getByRole("button", { name: "Cancel" }));
    expect(document.activeElement).toBe(screen.getByRole("button", { name: /^Save$/ }));
    fireEvent.click(screen.getByRole("button", { name: /^Save$/ }));
    const reopenedDialog = screen.getByRole("dialog", { name: "Save search" });
    const reopenedTitle = within(reopenedDialog).getByLabelText("Enter title");
    const reopenedConfirm = within(reopenedDialog).getByRole("button", { name: /^Save$/ });
    fireEvent.change(reopenedTitle, { target: { value: "API investigation" } });
    fireEvent.click(reopenedConfirm);

    expect(await screen.findByText("Workspace сохранён на сервере")).not.toBeNull();
    fireEvent.click(loadTrigger);
    const loadDialog = screen.getByRole("dialog", { name: "Load search" });
    const deleteButton = await within(loadDialog).findByRole("button", { name: "Удалить API investigation" });
    expect(deleteButton.textContent).toBe("");
    expect(deleteButton.querySelector("svg")).not.toBeNull();
    fireEvent.click(await within(loadDialog).findByRole("button", { name: "API investigation" }));
    expect(await screen.findByText("Workspace восстановлен")).not.toBeNull();
  });

  it("keeps the save dialog and draft title after server failure", async () => {
    const api = fakeApi();
    api.workspaces!.create = vi.fn().mockRejectedValue(new Error("Каталог временно недоступен"));
    render(<App api={api} />);
    fireEvent.click(screen.getByRole("button", { name: /^Save$/ }));
    const dialog = screen.getByRole("dialog", { name: "Save search" });
    fireEvent.change(within(dialog).getByLabelText("Enter title"), { target: { value: "Keep draft" } });
    fireEvent.click(within(dialog).getByRole("button", { name: /^Save$/ }));
    await screen.findByText("Каталог временно недоступен");
    expect(screen.getByRole("dialog", { name: "Save search" })).toBe(dialog);
    expect((within(dialog).getByLabelText("Enter title") as HTMLInputElement).value).toBe("Keep draft");
    expect(within(dialog).getByRole("button", { name: "Сохранить копию" }).hasAttribute("disabled")).toBe(false);
  });

  it("restores query and time range from the URL fragment", () => {
    window.location.hash =
      "#v=1&q=level%3Aerror&refresh=0&limit=500&range=1h&fields=level";

    render(<App api={fakeApi()} />);

    expect((screen.getByLabelText("LogsQL запрос") as HTMLTextAreaElement).value).toBe(
      "level:error",
    );
    expect(screen.getByRole("button", { name: "Диапазон времени" }).textContent).toContain("1 ч назад");
    expect(screen.queryByLabelText("Лимит событий")).toBeNull();
  });

  it("loads field names explicitly and adds a selected log column", async () => {
    const api = fakeApi();
    vi.mocked(api.fields).mockResolvedValue({
      request_id: "fields-1",
      source_id: "default",
      resolved_time_range: snapshot.resolved_time_range,
      fields: ["_time", "_msg", "elapsed_time"],
    });
    render(<App api={api} />);

    const input = screen.getByLabelText("LogsQL запрос");
    fireEvent.change(input, { target: { value: "container_service: api" } });
    fireEvent.keyDown(input, { key: "Enter" });
    await screen.findByText("request complete");
    fireEvent.click(screen.getByRole("button", { name: "Поля" }));

    const field = await screen.findByLabelText("elapsed_time");
    fireEvent.click(field);
    expect(screen.getByRole("columnheader", { name: "elapsed_time" })).not.toBeNull();
    expect(screen.getByText("215")).not.toBeNull();
  });

  it("debounces field reloads and filters the returned names", async () => {
    const api = fakeApi();
    vi.mocked(api.fields).mockResolvedValue({
      request_id: "fields-1",
      source_id: "default",
      resolved_time_range: snapshot.resolved_time_range,
      fields: ["_time", "_msg", "elapsed_time", "level"],
    });
    render(<App api={api} />);

    fireEvent.change(screen.getByLabelText("LogsQL запрос"), {
      target: { value: "container_service: api" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Поля" }));
    await screen.findByLabelText("elapsed_time");
    fireEvent.change(screen.getByLabelText("LogsQL запрос"), {
      target: { value: "container_service: nginx" },
    });
    fireEvent.change(screen.getByLabelText("LogsQL запрос"), {
      target: { value: "container_service: postgres" },
    });
    await waitFor(() => expect(api.fields).toHaveBeenCalledTimes(2), { timeout: 1_000 });

    fireEvent.change(screen.getByLabelText("Фильтр полей"), {
      target: { value: "elapsed" },
    });
    expect(screen.getByLabelText("elapsed_time")).not.toBeNull();
    expect(screen.queryByLabelText("level")).toBeNull();
  });

  it("formats expanded fields and loads event context", async () => {
    const api = fakeApi();
    vi.mocked(api.context).mockResolvedValue({
      request_id: "context-1",
      source_id: "default",
      resolved_time_range: {
        start: "2026-09-03T09:59:53Z",
        end: "2026-09-03T10:00:03Z",
      },
      logs: [{ _time: "2026-09-03T09:59:57Z", _msg: "before request" }],
    });
    render(<App api={api} />);

    const input = screen.getByLabelText("LogsQL запрос");
    fireEvent.change(input, { target: { value: "container_service: api" } });
    fireEvent.keyDown(input, { key: "Enter" });
    await screen.findByText("request complete");
    const message = screen.getByRole("button", { name: "request complete" });
    expect(message.getAttribute("aria-expanded")).toBe("false");
    expect(document.querySelector(".expand-button")).toBeNull();
    fireEvent.click(message);
    expect(message.getAttribute("aria-expanded")).toBe("true");

    const fields = screen.getByLabelText("Поля события 1");
    expect(within(fields).getByText("elapsed_time")).not.toBeNull();
    expect(within(fields).getByText("215")).not.toBeNull();
    expect(screen.queryByText(/"elapsed_time": 215/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Показать контекст" }));
    expect(await screen.findByText("before request")).not.toBeNull();
    expect(api.context).toHaveBeenCalledWith(
      {
        query: "container_service: api",
        event_time: "2026-09-03T09:59:58Z",
        limit: 11,
      },
      expect.any(AbortSignal),
    );
  });

  it("explains that aggregation queries cannot load event context", async () => {
    const api = fakeApi();
    vi.mocked(api.context).mockRejectedValue(new Error("Invalid query"));
    render(<App api={api} />);
    const input = screen.getByLabelText("LogsQL запрос");

    fireEvent.change(input, { target: { value: "* | stats count()" } });
    fireEvent.keyDown(input, { key: "Enter" });
    await screen.findByText("request complete");
    fireEvent.click(screen.getByRole("button", { name: "request complete" }));
    fireEvent.click(screen.getByRole("button", { name: "Показать контекст" }));

    expect((await screen.findByRole("alert")).textContent).toContain(
      "Для контекста используйте запрос без агрегации",
    );
  });

  it("does not restore a late event context after loading a workspace", async () => {
    const api = fakeApi();
    const pending = deferred<Awaited<ReturnType<LogExplorerApi["context"]>>>();
    vi.mocked(api.context).mockReturnValue(pending.promise);
    render(<App api={api} />);
    const input = screen.getByLabelText("LogsQL запрос");
    fireEvent.change(input, { target: { value: "*" } });
    fireEvent.keyDown(input, { key: "Enter" });
    await screen.findByText("request complete");
    fireEvent.click(screen.getByRole("button", { name: /^Save$/ }));
    fireEvent.click(within(screen.getByRole("dialog", { name: "Save search" })).getByRole("button", { name: /^Save$/ }));
    await screen.findByText("Workspace сохранён на сервере");
    fireEvent.click(screen.getByRole("button", { name: "request complete" }));
    fireEvent.click(screen.getByRole("button", { name: "Показать контекст" }));
    fireEvent.click(screen.getByRole("button", { name: /^Load$/ }));
    fireEvent.click(await within(screen.getByRole("dialog", { name: "Load search" })).findByRole("button", { name: "Статистика лэйблов" }));
    await screen.findByText("Workspace восстановлен");
    await act(async () => pending.resolve({ request_id: "old", source_id: "default", resolved_time_range: snapshot.resolved_time_range, logs: [{ _msg: "stale context" }] }));
    expect(screen.queryByText("stale context")).toBeNull();
    expect(screen.queryByText("request complete")).toBeNull();
  });

  it("warns before offering to copy a URL with query text", () => {
    render(<App api={fakeApi()} />);

    fireEvent.click(screen.getByRole("button", { name: "Поделиться" }));

    expect(screen.getByText(/ссылка может содержать чувствительный текст LogsQL/i)).not.toBeNull();
    expect(screen.getByRole("button", { name: "Копировать ссылку" })).not.toBeNull();
  });

  it("opens a table context with an absolute time range", async () => {
    const open = vi.spyOn(window, "open").mockReturnValue(null);
    const api = fakeApi();
    render(<App api={api} />);
    const input = screen.getByLabelText("LogsQL запрос");

    fireEvent.change(input, { target: { value: "container_service: api" } });
    fireEvent.keyDown(input, { key: "Enter" });
    await screen.findByText("request complete");
    fireEvent.click(screen.getByRole("button", { name: "request complete" }));
    fireEvent.click(screen.getByRole("button", { name: "Контекст ±5 секунд в новой вкладке" }));

    expect(open).toHaveBeenCalledWith(expect.any(String), "_blank", "noopener,noreferrer");
    const result = decodeTableTransfer(new URL(String(open.mock.calls[0][0])).hash);
    expect(result.status).toBe("ready");
    if (result.status !== "ready") throw new Error("missing transfer");
    expect(result.transfer.workspace.timeRange).toEqual({ preset: null, startIso: "2026-09-03T09:59:53.000Z", endIso: "2026-09-03T10:00:03.000Z" });
    expect(result.transfer.workspace.widgets).toHaveLength(1);
    open.mockRestore();
  });

  it("shows the source id returned by the backend", async () => {
    const api = fakeApi();
    vi.mocked(api.search).mockResolvedValue({ ...snapshot, source_id: "victorialogs" });
    render(<App api={api} />);
    const input = screen.getByLabelText("LogsQL запрос");

    fireEvent.change(input, { target: { value: "*" } });
    fireEvent.keyDown(input, { key: "Enter" });

    expect(await screen.findByText("Источник: victorialogs")).not.toBeNull();
  });

  it("aborts an older search and ignores its late result", async () => {
    const first = deferred<SearchSnapshot>();
    const second = deferred<SearchSnapshot>();
    const api = fakeApi();
    vi.mocked(api.search)
      .mockReset()
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise)
      .mockResolvedValue({ ...snapshot, logs: [{ _time: "2026-09-03T09:59:59Z", _msg: "new result" }] });
    render(<App api={api} />);
    const input = screen.getByLabelText("LogsQL запрос");

    fireEvent.change(input, { target: { value: "first" } });
    fireEvent.keyDown(input, { key: "Enter" });
    fireEvent.change(input, { target: { value: "second" } });
    fireEvent.keyDown(input, { key: "Enter" });
    second.resolve({
      ...snapshot,
      request_id: "request-2",
      logs: [{ _time: "2026-09-03T09:59:59Z", _msg: "new result" }],
    });

    expect(await screen.findByText("new result")).not.toBeNull();
    first.resolve({
      ...snapshot,
      logs: [{ _time: "2026-09-03T09:59:58Z", _msg: "old result" }],
    });
    await Promise.resolve();

    expect(screen.queryByText("old result")).toBeNull();
    expect(vi.mocked(api.search).mock.calls[0][1].aborted).toBe(true);
  });

  it("keeps the previous snapshot visibly marked after an error", async () => {
    const api = fakeApi();
    vi.mocked(api.search).mockImplementation((request) => request.query === "second"
      ? Promise.reject(new Error("VictoriaLogs недоступен")) : Promise.resolve(snapshot));
    render(<App api={api} />);
    const input = screen.getByLabelText("LogsQL запрос");

    fireEvent.change(input, { target: { value: "first" } });
    fireEvent.keyDown(input, { key: "Enter" });
    await screen.findByText("request complete");
    fireEvent.change(input, { target: { value: "second" } });
    fireEvent.keyDown(input, { key: "Enter" });

    expect((await screen.findByRole("alert")).textContent).toContain(
      "Показаны предыдущие данные. VictoriaLogs недоступен",
    );
    expect(screen.getByText("request complete")).not.toBeNull();
  });

  it("pauses refresh while the tab is hidden", async () => {
    vi.useFakeTimers();
    const api = fakeApi();
    render(<App api={api} />);
    const input = screen.getByLabelText("LogsQL запрос");
    fireEvent.change(input, { target: { value: "container_service: api" } });
    fireEvent.change(screen.getByLabelText("Обновление"), { target: { value: "15" } });
    fireEvent.keyDown(input, { key: "Enter" });
    await act(async () => Promise.resolve());
    expect(vi.mocked(api.search).mock.calls.filter(([request]) => request.offset === undefined)).toHaveLength(1);

    Object.defineProperty(document, "hidden", { configurable: true, value: true });
    fireEvent(document, new Event("visibilitychange"));
    await act(async () => vi.advanceTimersByTimeAsync(15_000));
    expect(vi.mocked(api.search).mock.calls.filter(([request]) => request.offset === undefined)).toHaveLength(1);
    Object.defineProperty(document, "hidden", { configurable: true, value: false });
    fireEvent(document, new Event("visibilitychange"));
    await act(async () => vi.advanceTimersByTimeAsync(15_000));
    expect(vi.mocked(api.search).mock.calls.filter(([request]) => request.offset === undefined)).toHaveLength(2);
    vi.useRealTimers();
  });
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((fulfill) => {
    resolve = fulfill;
  });
  return { promise, resolve };
}
