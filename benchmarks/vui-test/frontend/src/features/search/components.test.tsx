import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { LogTable } from "./components";

describe("message table presentation", () => {
  it("hides time and message independently and expands from any visible cell", () => {
    render(<LogTable logs={[{ _time: "2026-01-01T00:00:00Z", _msg: "private preview", service: "api", level: "error" }]} selectedFields={["level", "service"]} showMessageInNewRow={false} onContext={vi.fn()} onShare={vi.fn()} contextLoading={false} />);
    expect(screen.queryByText("private preview")).toBeNull();
    expect(screen.getAllByRole("columnheader").map((cell) => cell.getAttribute("aria-label"))).toEqual(["level", "service"]);
    fireEvent.click(screen.getByRole("button", { name: "api" }));
    expect(screen.getByLabelText("Поля события 1")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "error" }));
    expect(screen.queryByLabelText("Поля события 1")).toBeNull();
  });
  it("renders message solely below cells and expands it without requiring columns", () => {
    render(<LogTable logs={[{ _msg: "hello" }]} selectedFields={[]} showMessageInNewRow onContext={vi.fn()} onShare={vi.fn()} contextLoading={false} />);
    expect(within(screen.getByRole("table")).queryAllByRole("columnheader")).toHaveLength(0);
    fireEvent.click(screen.getByRole("button", { name: "hello" }));
    expect(screen.getByLabelText("Поля события 1")).toBeTruthy();
  });

  it.each([
    { column: false, preview: false },
    { column: false, preview: true },
    { column: true, preview: false },
    { column: true, preview: true },
  ])("shows column=$column and separate preview=$preview independently", async ({ column, preview }) => {
    const user = userEvent.setup();
    const { container } = render(<LogTable logs={[{ _msg: "hello", service: "api" }]} selectedFields={column ? ["service", "_msg"] : ["service"]} showMessageInNewRow={preview} onContext={vi.fn()} onShare={vi.fn()} contextLoading={false} />);
    const values = container.querySelector("tr.message-values")!;
    expect(within(values as HTMLElement).queryByRole("button", { name: "hello" }) !== null).toBe(column);
    expect(container.querySelector("tr.message-detail") !== null).toBe(preview);
    expect(screen.queryByRole("columnheader", { name: "_msg" }) !== null).toBe(column);
    const target = within(values as HTMLElement).getByRole("button", { name: column ? "hello" : "api" });
    target.focus();
    await user.keyboard("{Enter}");
    expect(target.getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByLabelText("Поля события 1")).toBeTruthy();
  });

  it("shows the message as the only column and respects persisted minimum width", () => {
    render(<LogTable logs={[{ _msg: "hello" }]} selectedFields={["_msg"]} showMessageInNewRow={false} onContext={vi.fn()} onShare={vi.fn()} contextLoading={false} />);
    expect(screen.getByRole("columnheader", { name: "_msg" })).toBeTruthy();
    const separator = screen.getByRole("separator", { name: "Изменить ширину колонки _msg" });
    expect(separator.getAttribute("aria-valuemin")).toBe("160");
    fireEvent.click(screen.getByRole("button", { name: "hello" }));
    expect(screen.getByLabelText("Поля события 1")).toBeTruthy();
  });

  it("renders absent, empty and multiline message values in their own cells", () => {
    const { container } = render(<LogTable logs={[{}, { _msg: null }, { _msg: "" }, { _msg: "first\nsecond" }]} selectedFields={["_msg"]} showMessageInNewRow={false} onContext={vi.fn()} onShare={vi.fn()} contextLoading={false} />);
    const cells = Array.from(container.querySelectorAll("tr.message-values td"));
    expect(cells.map((cell) => cell.textContent)).toEqual(["—", "—", "", "first\nsecond"]);
  });

  it("keeps each message paired with its event after sorting", () => {
    const { container } = render(<LogTable logs={[{ service: "b", _msg: "second" }, { service: "a", _msg: "first" }]} selectedFields={["service", "_msg"]} showMessageInNewRow={false} sortField="service" sortDirection="ascending" onContext={vi.fn()} onShare={vi.fn()} contextLoading={false} />);
    const rows = Array.from(container.querySelectorAll<HTMLTableRowElement>("tr.message-values"));
    expect(rows.map((row) => Array.from(row.cells).map((cell) => cell.textContent))).toEqual([["a", "first"], ["b", "second"]]);
  });

  it.each([
    { label: "hello", showMessageInNewRow: true },
    { label: "api", showMessageInNewRow: false },
  ])("notifies only when an event is opened through $label", ({ label, showMessageInNewRow }) => {
    const onEventExpand = vi.fn();
    const props = { logs: [{ _msg: "hello", service: "api" }, { _msg: "world", service: "worker" }], selectedFields: ["service"], showMessageInNewRow, onContext: vi.fn(), onShare: vi.fn(), contextLoading: false };
    const { rerender } = render(<LogTable {...props} onEventExpand={onEventExpand} />);

    const message = screen.getByRole("button", { name: label });
    fireEvent.click(message);
    expect(onEventExpand).toHaveBeenCalledOnce();
    fireEvent.click(message);
    expect(onEventExpand).toHaveBeenCalledOnce();
    fireEvent.click(message);
    expect(onEventExpand).toHaveBeenCalledTimes(2);
    fireEvent.click(screen.getByRole("button", { name: "worker" }));
    expect(onEventExpand).toHaveBeenCalledTimes(3);
    expect(screen.queryByLabelText("Поля события 1")).toBeNull();
    expect(screen.getByLabelText("Поля события 2")).not.toBeNull();

    rerender(<LogTable {...props} onEventExpand={undefined} />);
    fireEvent.click(message);
    expect(screen.getByLabelText("Поля события 1")).not.toBeNull();
    expect(onEventExpand).toHaveBeenCalledTimes(3);
  });

  it("collapses an expanded event when auto-refresh is enabled", () => {
    const props = {
      logs: [{ _msg: "hello", service: "api" }], selectedFields: ["service"],
      onContext: vi.fn(), onShare: vi.fn(), contextLoading: false,
    };
    const { rerender } = render(<LogTable {...props} refreshSeconds={0} />);
    fireEvent.click(screen.getByRole("button", { name: "hello" }));
    expect(screen.getByLabelText("Поля события 1")).not.toBeNull();

    rerender(<LogTable {...props} refreshSeconds={5} />);
    expect(screen.queryByLabelText("Поля события 1")).toBeNull();
  });
});

afterEach(cleanup);

it("decodes messages only in expanded details while retaining original preview and drilldown values", () => {
  const message = JSON.stringify({ message: "first\nsecond", literal: String.raw`literal\nvalue` });
  const onDrilldown = vi.fn();
  render(<LogTable logs={[{ service: "api", _msg: message }]} selectedFields={["service"]} onContext={vi.fn()} onShare={vi.fn()} onDrilldown={onDrilldown} contextLoading={false} />);
  expect(screen.queryByLabelText("Читаемое значение _msg")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "api" }));
  expect(screen.getByLabelText("Компактное значение _msg").textContent).toBe(message);
  fireEvent.click(screen.getByRole("button", { name: "Развернуть JSON" }));
  expect(screen.getByLabelText("Читаемое значение _msg").textContent).toContain("first\nsecond");
  expect(screen.getByRole("button", { name: message }).textContent).toBe(message);
  fireEvent.click(screen.getByRole("button", { name: "Искать только _msg в новой вкладке" }));
  expect(onDrilldown).toHaveBeenCalledWith("_msg", message);
});

it("appends filters from compact actions after drilldown using the original field value", () => {
  const onAppendFilter = vi.fn();
  const message = JSON.stringify({ message: "first\nsecond" });
  render(<LogTable logs={[{ service: "api", _msg: message }]} selectedFields={["service"]} onContext={vi.fn()} onShare={vi.fn()} onDrilldown={vi.fn()} onAppendFilter={onAppendFilter} contextLoading={false} />);
  fireEvent.click(screen.getByRole("button", { name: "api" }));
  const add = screen.getByRole("button", { name: "Добавить в выборку: _msg" });
  const exclude = screen.getByRole("button", { name: "Исключить из выборки: _msg" });
  expect(within(add.parentElement!).getAllByRole("button").map((button) => button.getAttribute("aria-label"))).toEqual([
    "Искать только _msg в новой вкладке", "Добавить в выборку: _msg", "Исключить из выборки: _msg",
  ]);
  expect(add.title).toBe("Добавить в выборку");
  expect(exclude.title).toBe("Исключить из выборки");
  expect(add.textContent).toBe("+");
  expect(exclude.textContent).toBe("−");
  fireEvent.click(add);
  fireEvent.click(exclude);
  expect(onAppendFilter.mock.calls).toEqual([["_msg", message, false], ["_msg", message, true]]);
});

it("disables unsupported field actions and explains empty-value matching", () => {
  const onAppendFilter = vi.fn();
  render(<LogTable logs={[{ service: "api", _stream: "stream", object: {}, missing: null, empty: "" }]} selectedFields={["service"]} onContext={vi.fn()} onShare={vi.fn()} onAppendFilter={onAppendFilter} contextLoading={false} />);
  fireEvent.click(screen.getByRole("button", { name: "api" }));
  for (const field of ["_stream", "object", "missing"]) {
    for (const action of ["Добавить в выборку", "Исключить из выборки"]) {
      const button = screen.getByRole("button", { name: `${action}: ${field}` }) as HTMLButtonElement;
      expect(button.disabled).toBe(true);
      expect(button.title).toContain(field === "_stream" ? "фильтр потока LogsQL" : "строк, чисел и boolean");
      fireEvent.click(button);
    }
  }
  expect(onAppendFilter).not.toHaveBeenCalled();
  const empty = screen.getByRole("button", { name: "Исключить из выборки: empty" }) as HTMLButtonElement;
  expect(empty.disabled).toBe(false);
  expect(empty.title).toContain("пустое или отсутствующее значение");
  fireEvent.click(empty);
  expect(onAppendFilter).toHaveBeenCalledWith("empty", "", true);
});
