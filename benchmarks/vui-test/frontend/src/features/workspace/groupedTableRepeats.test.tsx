import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { WidgetEditor } from "./editor";
import { assertValidWidget, type AggregationWidgetSpec, type SearchWorkspace } from "./model";
import { aggregateRenderers, type AggregateRenderResult } from "./renderers";
import { loadWorkspace, saveWorkspace } from "./store";

function widget(): AggregationWidgetSpec {
  return {
    id: "groups", kind: "aggregation", title: "Groups", layout: { x: 0, y: 0, w: 6, h: 3 },
    query: { filterClause: "", limit: null },
    data: { groupings: [], metrics: [{ id: "count", aggregator: "count", fieldName: null, percentile: null, displayName: null }], sort: [], rowLimit: null },
    visualization: { kind: "data_table", unit: null },
  };
}

function table(rows: AggregateRenderResult["rows"], hideRepeatedGroupings?: boolean) {
  return render(aggregateRenderers.data_table({
    title: "Groups", result: { status: "ready", rows }, hideRepeatedGroupings,
    aggregation: { ...widget().data, groupings: ["a", "b", "c"].map((id) => ({ id, kind: "field", fieldName: `field_${id}`, interval: null })) },
  }));
}

function hiddenRows(container: HTMLElement) {
  return [...container.querySelectorAll("tbody tr")].map((row) => [...row.querySelectorAll("td")].map((cell) => Boolean(cell.querySelector(".grouping-repeat"))));
}

afterEach(cleanup);

describe("REQ-28 repeated grouping values", () => {
  it("hides only equal adjacent prefixes in three grouping levels without modifying metrics or raw rows", () => {
    const rows = [
      { a: "A", b: "B", c: "C", count: 10 },
      { a: "A", b: "B", c: "C", count: 10 },
      { a: "A", b: "B", c: "D", count: 9 },
      { a: "A", b: "X", c: "D", count: 8 },
      { a: "Z", b: "X", c: "D", count: 7 },
      { a: "A", b: "B", c: "C", count: 6 },
    ];
    const original = structuredClone(rows);
    rows.forEach(Object.freeze);
    Object.freeze(rows);
    const { container } = table(rows);
    expect(hiddenRows(container)).toEqual([
      [false, false, false, false], [true, true, true, false],
      [true, true, false, false], [true, false, false, false],
      [false, false, false, false], [false, false, false, false],
    ]);
    expect(screen.getAllByRole("cell").map((cell) => cell.textContent)).toEqual(rows.flatMap((row) => Object.values(row).map(String)));
    expect(rows).toEqual(original);
  });

  it("honors the current sorted order and restarts at the first displayed row", () => {
    const rows = [{ a: "A", count: 1 }, { a: "B", count: 2 }, { a: "A", count: 3 }];
    const sorted = [...rows].sort((left, right) => left.a.localeCompare(right.a));
    const view = table(sorted);
    expect(hiddenRows(view.container)).toEqual([[false, false], [true, false], [false, false]]);
    cleanup();
    expect(hiddenRows(table(sorted.slice(1)).container)).toEqual([[false, false], [false, false]]);
  });

  it("shows all grouping values when disabled", () => {
    const rows = [{ a: "A", count: 1 }, { a: "A", count: 1 }];
    expect(hiddenRows(table(rows, false).container)).toEqual([[false, false], [false, false]]);
  });

  it("compares raw values while giving null, missing and empty groups readable labels", () => {
    const rows: AggregateRenderResult["rows"] = [{ a: null, count: 1 }, { a: null, count: 1 }, { count: 1 }, { a: "", count: 1 }, { a: 1, count: 1 }, { a: "1", count: 1 }];
    const { container } = table(rows);
    expect(hiddenRows(container)).toEqual([[false, false], [true, false], [false, false], [false, false], [false, false], [false, false]]);
    expect(screen.getAllByRole("cell").filter((_, index) => index % 2 === 0).map((cell) => cell.textContent)).toEqual(["Нет значения", "Нет значения", "Нет значения", "Нет значения", "1", "1"]);
  });

  it("defaults legacy widgets to enabled and preserves disabling through preview, visualization changes and apply", async () => {
    const onApply = vi.fn();
    const onPreview = vi.fn().mockResolvedValue({ status: "ready", rows: [{ count: 1 }] });
    render(<WidgetEditor widget={widget()} fields={[]} baseQuery="*" onApply={onApply} onCancel={vi.fn()} onPreview={onPreview} />);
    const checkbox = screen.getByRole("checkbox", { name: "Скрывать повторяющиеся значения группировок" }) as HTMLInputElement;
    expect(checkbox.checked).toBe(true);
    fireEvent.click(checkbox);
    fireEvent.click(screen.getByRole("button", { name: "Обновить предпросмотр" }));
    await waitFor(() => expect(onPreview).toHaveBeenCalledOnce());
    expect(onPreview.mock.calls[0][0].visualization.hideRepeatedGroupings).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "Число" }));
    fireEvent.click(screen.getByRole("button", { name: "Таблица" }));
    expect((screen.getByRole("checkbox", { name: "Скрывать повторяющиеся значения группировок" }) as HTMLInputElement).checked).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "Применить" }));
    expect(onApply.mock.calls[0][0].visualization.hideRepeatedGroupings).toBe(false);
  });

  it.each([undefined, true, false])("validates and saves/loads the %s preference", (preference) => {
    const current = widget();
    const savedWidget = { ...current, visualization: { ...current.visualization, ...(preference === undefined ? {} : { hideRepeatedGroupings: preference }) } };
    expect(() => assertValidWidget(savedWidget, [])).not.toThrow();
    const workspace: SearchWorkspace = {
      schemaVersion: 1, workspaceId: "groups", title: "Groups", sourceId: "source-1", query: "*",
      timeRange: { preset: "15m", startIso: null, endIso: null }, refreshPolicy: "manual", fieldProfiles: [], widgets: [savedWidget],
    };
    const storage = new MemoryStorage();
    expect(saveWorkspace(workspace, storage)).toEqual({ status: "saved" });
    expect(loadWorkspace("groups", storage)).toEqual({ status: "loaded", workspace });
  });

  it.each(["false", null, 0])("rejects a nonboolean preference %s", (preference) => {
    const current = widget();
    expect(() => assertValidWidget({ ...current, visualization: { ...current.visualization, hideRepeatedGroupings: preference } }, [])).toThrow();
  });
});

class MemoryStorage implements Storage {
  private readonly values = new Map<string, string>();
  get length() { return this.values.size; }
  clear() { this.values.clear(); }
  getItem(key: string) { return this.values.get(key) ?? null; }
  key(index: number) { return [...this.values.keys()][index] ?? null; }
  removeItem(key: string) { this.values.delete(key); }
  setItem(key: string, value: string) { this.values.set(key, value); }
}
