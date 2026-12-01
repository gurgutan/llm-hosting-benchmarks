import { useState } from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";

import { OrderedFieldPicker, type OrderedFieldItem } from "./OrderedFieldPicker";

afterEach(cleanup);
function Picker() {
  const [items, setItems] = useState<OrderedFieldItem[]>([{ id: "stable", fieldName: "service", label: "Service" }]);
  return <><OrderedFieldPicker items={items} fields={[{ fieldName: "service", displayName: "Service" }, { fieldName: "host", displayName: "Server" }, { fieldName: "level", displayName: "Severity" }]}
    searchLabel="Search" listLabel="Selected" resultsLabel="Results" addDisabledReason={items.length === 2 ? "Limit reached" : undefined}
    onAdd={(fieldName) => setItems([...items, { id: fieldName, fieldName, label: fieldName }])}
    onReplace={(id, fieldName) => setItems(items.map((item) => item.id === id ? { ...item, fieldName, label: fieldName } : item))}
    onRemove={(id) => setItems(items.filter((item) => item.id !== id))} onMove={() => {}} /><output>{JSON.stringify(items)}</output><button type="button">Outside</button></>;
}

it("searches display names case-insensitively, selects with arrows and Enter and preserves replacement identity", () => {
  render(<Picker />);
  const input = screen.getByRole("combobox");
  fireEvent.click(screen.getByLabelText("Заменить service"));
  fireEvent.change(input, { target: { value: "SERVER" } });
  fireEvent.keyDown(input, { key: "ArrowDown" });
  expect(input.getAttribute("aria-activedescendant")).toBeTruthy();
  fireEvent.keyDown(input, { key: "Enter" });
  expect(screen.getByRole("status").textContent).toContain('"id":"stable","fieldName":"host"');
  expect(document.activeElement).toBe(input);
});

it("closes suggestions on Escape or blur and allows replacement at the add limit", () => {
  render(<Picker />);
  const input = screen.getByRole("combobox") as HTMLInputElement;
  fireEvent.change(input, { target: { value: "host" } });
  fireEvent.keyDown(input, { key: "Escape" });
  fireEvent.keyDown(input, { key: "Enter" });
  expect(screen.queryByRole("listbox")).toBeNull();
  fireEvent.keyDown(input, { key: "ArrowUp" });
  fireEvent.keyDown(input, { key: "Enter" });
  expect(input.disabled).toBe(true);
  fireEvent.click(screen.getByLabelText("Заменить service"));
  expect(input.disabled).toBe(false);
  expect(document.activeElement).toBe(input);
  fireEvent.change(input, { target: { value: "sev" } });
  fireEvent.blur(input, { relatedTarget: screen.getByRole("button", { name: "Outside" }) });
  expect(screen.queryByRole("listbox")).toBeNull();
});

it("keeps the widget drag handlers isolated and ignores external field drops", () => {
  let parentStarts = 0;
  let moves = 0;
  render(<div onDragStart={() => { parentStarts += 1; }}><OrderedFieldPicker
    items={[{ id: "one", fieldName: "host", label: "Host" }, { id: "two", fieldName: "level", label: "Level" }]}
    fields={[]} searchLabel="Search" listLabel="Selected" resultsLabel="Results"
    onAdd={() => {}} onReplace={() => {}} onRemove={() => {}} onMove={() => { moves += 1; }} /></div>);
  const dataTransfer = { setData() {}, effectAllowed: "", dropEffect: "" };
  const target = screen.getByLabelText("Перетащить level").closest("li")!;
  fireEvent.drop(target, { dataTransfer });
  expect(moves).toBe(0);
  fireEvent.dragStart(screen.getByLabelText("Перетащить host"), { dataTransfer });
  fireEvent.drop(target, { dataTransfer });
  expect(moves).toBe(1);
  expect(parentStarts).toBe(0);
});

it("focuses a selected row after add, replace and cancel when adding is disabled", () => {
  render(<Picker />);
  const input = screen.getByRole("combobox");
  fireEvent.change(input, { target: { value: "host" } });
  fireEvent.click(screen.getByRole("button", { name: "Server" }));
  expect(document.activeElement).toBe(screen.getByLabelText("Заменить host"));
  fireEvent.click(screen.getByLabelText("Заменить service"));
  fireEvent.change(input, { target: { value: "lev" } });
  fireEvent.keyDown(input, { key: "ArrowDown" });
  fireEvent.keyDown(input, { key: "Enter" });
  expect(document.activeElement).toBe(screen.getByLabelText("Заменить level"));
  fireEvent.click(screen.getByLabelText("Заменить host"));
  fireEvent.click(screen.getByRole("button", { name: "Отменить замену" }));
  expect(document.activeElement).toBe(screen.getByLabelText("Заменить host"));
  fireEvent.click(screen.getByLabelText("Удалить host"));
  expect(document.activeElement).toBe(input);
});

it("accepts the first visible suggestion with Enter without an extra arrow press", () => {
  render(<Picker />);
  const input = screen.getByRole("combobox");
  fireEvent.change(input, { target: { value: "host" } });
  fireEvent.keyDown(input, { key: "Enter" });
  expect(screen.getByRole("status").textContent).toContain('"fieldName":"host"');
});

it("accepts the hovered suggestion with Enter", () => {
  render(<Picker />);
  const input = screen.getByRole("combobox");
  fireEvent.change(input, { target: { value: "s" } });
  fireEvent.mouseEnter(screen.getByRole("option", { name: "Severity" }));
  fireEvent.keyDown(input, { key: "Enter" });
  expect(screen.getByRole("status").textContent).toContain('"fieldName":"level"');
});
