import { useState } from "react";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

import { MessageTableFields } from "./MessageTableFields";
import type { FieldProfile, WidgetSpec } from "./model";

afterEach(cleanup);
const fields: FieldProfile[] = ["_time", "_msg", "service", "level", "host"].map((fieldName, order) => ({ fieldName, displayName: fieldName, observedKind: "string", usageKind: "string", formatterHint: null, unit: null, visible: true, order, allowedAggregators: ["count"] }));
function Editor({ onDraftChange }: { onDraftChange?: (widget: Extract<WidgetSpec, { kind: "message_table" }>) => void }) {
  const [draft, setDraft] = useState<Extract<WidgetSpec, { kind: "message_table" }>>({ id: "table", kind: "message_table", title: "Table", layout: { x: 0, y: 0, w: 6, h: 3 }, query: { filterClause: "", limit: null }, columns: ["_time", "service"], sortField: "_time", sortDirection: "descending", showMessageInNewRow: true });
  return <MessageTableFields draft={draft} fields={fields} onChange={(widget) => { setDraft(widget); onDraftChange?.(widget); }} />;
}
function columns() {
  return within(screen.getByRole("list", { name: "Выбранные колонки" })).getAllByRole("listitem").map((row) => row.querySelector(".selected-column-name")?.textContent);
}
function search(query: string) { fireEvent.change(screen.getByLabelText("Поиск поля колонки"), { target: { value: query } }); }

it("shows only selected columns until search and replaces in place without duplicates", () => {
  render(<Editor />);
  expect(screen.queryByRole("group", { name: "Результаты поиска колонок" })).toBeNull();
  search("lev");
  fireEvent.click(screen.getByRole("button", { name: "level" }));
  expect(columns()).toEqual(["_time", "service", "level"]);
  fireEvent.click(screen.getByRole("button", { name: "Заменить service" }));
  search("host");
  fireEvent.click(screen.getByRole("button", { name: "host" }));
  expect(columns()).toEqual(["_time", "host", "level"]);
  search("host");
  expect(screen.getByText("Нет доступных полей")).toBeTruthy();
});

it("adds, reorders, replaces and removes the explicit message column without duplicates", () => {
  const onDraftChange = vi.fn();
  render(<Editor onDraftChange={onDraftChange} />);
  search("_msg");
  fireEvent.click(screen.getByRole("button", { name: "_msg" }));
  expect(columns()).toEqual(["_time", "service", "_msg"]);
  expect(onDraftChange.mock.lastCall?.[0]).toMatchObject({ messageColumnSelected: true });
  search("_msg");
  expect(screen.getByText("Нет доступных полей")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Переместить _msg вверх" }));
  expect(columns()).toEqual(["_time", "_msg", "service"]);
  fireEvent.click(screen.getByRole("button", { name: "Удалить _msg" }));
  expect(onDraftChange.mock.lastCall?.[0]).not.toHaveProperty("messageColumnSelected");
  fireEvent.click(screen.getByRole("button", { name: "Заменить service" }));
  search("_msg");
  fireEvent.click(screen.getByRole("button", { name: "_msg" }));
  expect(columns()).toEqual(["_time", "_msg"]);
  expect(onDraftChange.mock.lastCall?.[0]).toMatchObject({ messageColumnSelected: true });
  fireEvent.click(screen.getByRole("button", { name: "Заменить _msg" }));
  search("level");
  fireEvent.click(screen.getByRole("button", { name: "level" }));
  expect(columns()).toEqual(["_time", "level"]);
  expect(onDraftChange.mock.lastCall?.[0]).not.toHaveProperty("messageColumnSelected");
});

it("supports keyboard-accessible moves and prevents loss of event expansion", () => {
  render(<Editor />);
  fireEvent.click(screen.getByRole("button", { name: "Переместить service вверх" }));
  expect(columns()).toEqual(["service", "_time"]);
  fireEvent.click(screen.getByRole("button", { name: "Удалить _time" }));
  fireEvent.click(screen.getByRole("checkbox"));
  expect((screen.getByRole("button", { name: "Удалить service" }) as HTMLButtonElement).disabled).toBe(true);
});

it("reorders columns with drag and drop", () => {
  render(<Editor />);
  const dataTransfer = { setData() {}, effectAllowed: "", dropEffect: "" };
  fireEvent.dragStart(screen.getByLabelText("Перетащить service"), { dataTransfer });
  fireEvent.drop(screen.getByLabelText("Перетащить _time").closest("li")!, { dataTransfer });
  expect(columns()).toEqual(["service", "_time"]);
});
