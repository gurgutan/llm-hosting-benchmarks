import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

import { WidgetEditor, type WidgetPreviewResult } from "./editor";
import { assertValidWidget, type FieldProfile, type WidgetSpec } from "./model";
import { createPreset } from "./presets";

const fields: FieldProfile[] = [
  { fieldName: "_time", displayName: "Время", observedKind: "timestamp", usageKind: "timestamp", formatterHint: null, unit: null, visible: true, order: 0, allowedAggregators: ["count"] },
  ...["duration", "latency"].map((fieldName, order): FieldProfile => ({ fieldName, displayName: fieldName, observedKind: "float", usageKind: "float", formatterHint: null, unit: null, visible: true, order: order + 1, allowedAggregators: ["count", "percentile"] })),
];

afterEach(cleanup);

it("requires an explicit time-series metric field before preview or apply", () => {
  const onPreview = vi.fn();
  const onApply = vi.fn();
  render(<WidgetEditor widget={createPreset("time_series", { id: "new", fields })} fields={fields} baseQuery="*" onPreview={onPreview} onApply={onApply} onCancel={vi.fn()} />);
  expect(screen.getAllByLabelText(/Агрегатор \d/)).toHaveLength(1);
  expect((screen.getByLabelText("Поле метрики 1") as HTMLSelectElement).value).toBe("");
  fireEvent.click(screen.getByText("Обновить предпросмотр"));
  fireEvent.click(screen.getByText("Применить"));
  expect(onApply).not.toHaveBeenCalled();
  expect(onPreview).not.toHaveBeenCalled();
  expect(screen.getByRole("alert").textContent).toContain("Выберите поле");
  fireEvent.change(screen.getByLabelText("Поле метрики 1"), { target: { value: "latency" } });
  fireEvent.click(screen.getByText("P50"));
  fireEvent.click(screen.getByText("Применить"));
  expect(onApply.mock.calls[0][0]).toMatchObject({ title: "P50 · latency", titleMode: "auto", data: { metrics: [{ fieldName: "latency", percentile: .5, excludeEmpty: true }] } });
});

it("retains custom titles and previews the metric-local empty-value checkbox", async () => {
  const onPreview = vi.fn().mockResolvedValue({ status: "ready", rows: [] });
  const onApply = vi.fn();
  render(<WidgetEditor widget={createPreset("single_metric", { id: "new", fields })} fields={fields} baseQuery="*" onPreview={onPreview} onApply={onApply} onCancel={vi.fn()} />);
  fireEvent.change(screen.getByLabelText("Название"), { target: { value: "My latency" } });
  fireEvent.change(screen.getByLabelText("Поле метрики 1"), { target: { value: "latency" } });
  const checkbox = screen.getByRole("checkbox", { name: "Исключать пустые значения" }) as HTMLInputElement;
  expect(checkbox.checked).toBe(true);
  fireEvent.click(checkbox);
  fireEvent.click(screen.getByText("Обновить предпросмотр"));
  expect(onPreview.mock.calls[0][0].data.metrics[0].excludeEmpty).toBe(false);
  fireEvent.click(screen.getByText("Применить"));
  expect(onApply.mock.calls[0][0]).toMatchObject({ title: "My latency", titleMode: "custom", data: { metrics: [{ fieldName: "latency", excludeEmpty: false }] } });
});


it("discards an in-flight aggregate preview after metric changes and preserves results when only the title changes", async () => {
  let resolvePreview!: (value: WidgetPreviewResult) => void;
  const onPreview = vi.fn().mockImplementationOnce(() => new Promise<WidgetPreviewResult>((resolve) => { resolvePreview = resolve; }))
    .mockResolvedValue({ status: "ready", rows: [{ p95: 654 }] });
  render(<WidgetEditor widget={createPreset("single_metric", { id: "pending", fields })} fields={fields} baseQuery="*" onPreview={onPreview} onApply={vi.fn()} onCancel={vi.fn()} />);
  fireEvent.click(screen.getByText("Обновить предпросмотр"));
  fireEvent.click(screen.getByRole("checkbox", { name: "Исключать пустые значения" }));
  expect((screen.getByRole("button", { name: "Обновить предпросмотр" }) as HTMLButtonElement).disabled).toBe(false);
  await act(async () => { resolvePreview({ status: "ready", rows: [{ p95: 987 }] }); });
  expect(screen.queryByText("987")).toBeNull();
  fireEvent.click(screen.getByText("Обновить предпросмотр"));
  expect(await screen.findByText("654")).toBeTruthy();
  fireEvent.change(screen.getByLabelText("Название"), { target: { value: "Custom title" } });
  expect(screen.getByText("654")).toBeTruthy();
  fireEvent.change(screen.getByLabelText("Поле метрики 1"), { target: { value: "latency" } });
  expect(screen.queryByText("654")).toBeNull();
});


it("removes obsolete sorting when deleting the grouping before switching to a single number", () => {
  const widget = createPreset("time_series", { id: "convert", fields }) as Extract<WidgetSpec, { kind: "aggregation" }>;
  const onApply = vi.fn();
  render(<WidgetEditor widget={{ ...widget, data: { ...widget.data, rowLimit: 120, sort: [{ targetId: "time", direction: "ascending" }], metrics: [{ id: "count", aggregator: "count", fieldName: null, percentile: null, displayName: null }] } }} fields={fields} baseQuery="*" onPreview={vi.fn()} onApply={onApply} onCancel={vi.fn()} />);
  fireEvent.click(screen.getByRole("button", { name: "Удалить _time" }));
  fireEvent.click(screen.getByRole("button", { name: "Число" }));
  fireEvent.click(screen.getByText("Применить"));
  expect(onApply.mock.calls[0][0]).toMatchObject({ data: { groupings: [], sort: [], rowLimit: null }, visualization: { kind: "single_number" } });
});

it("defaults to 50 when switching to a field grouping", () => {
  const widget = createPreset("time_series", { id: "convert-field", fields }) as Extract<WidgetSpec, { kind: "aggregation" }>;
  const onApply = vi.fn();
  render(<WidgetEditor widget={{ ...widget, data: { ...widget.data, rowLimit: 120, metrics: [{ id: "count", aggregator: "count", fieldName: null, percentile: null, displayName: null }] } }} fields={fields} baseQuery="*" onPreview={vi.fn()} onApply={onApply} onCancel={vi.fn()} />);
  fireEvent.click(screen.getByRole("button", { name: "Заменить _time" }));
  chooseGrouping("duration");
  expect((screen.getByLabelText("Лимит строк") as HTMLInputElement).value).toBe("50");
  fireEvent.click(screen.getByText("Применить"));
  expect(onApply.mock.calls[0][0]).toMatchObject({ data: { groupings: [{ kind: "field" }], rowLimit: 50 } });
});

it.each([true, false])("supports mixed groups in either order (time first: %s)", (timeFirst) => {
  const onApply = vi.fn();
  render(<WidgetEditor widget={createPreset("custom_aggregation", { id: "mixed", fields })} fields={fields} baseQuery="*" onPreview={vi.fn()} onApply={onApply} onCancel={vi.fn()} />);
  fireEvent.click(screen.getByText("Линия"));
  chooseGrouping(timeFirst ? "_time" : "latency");
  chooseGrouping(timeFirst ? "latency" : "_time");
  expect(screen.queryByLabelText("Лимит строк")).toBeNull();
  expect((screen.getByLabelText("Поиск поля группировки") as HTMLInputElement).disabled).toBe(true);
  fireEvent.click(screen.getByText("Применить"));
  expect(onApply).toHaveBeenCalledOnce();
  expect(onApply.mock.calls[0][0].data).toMatchObject({ rowLimit: null, groupings: timeFirst ? [{ kind: "time" }, { kind: "field" }] : [{ kind: "field" }, { kind: "time" }] });
});

it("accepts large field limits and rejects empty, fractional and nonpositive values", () => {
  const onApply = vi.fn();
  render(<WidgetEditor widget={createPreset("custom_aggregation", { id: "limits", fields })} fields={fields} baseQuery="*" onPreview={vi.fn()} onApply={onApply} onCancel={vi.fn()} />);
  fireEvent.click(screen.getByText("Таблица"));
  chooseGrouping("duration");
  const input = screen.getByLabelText("Лимит строк") as HTMLInputElement;
  expect(input.value).toBe("50");
  expect(input.max).toBe("");
  for (const value of ["", "0", "-1", "1.5"]) {
    fireEvent.change(input, { target: { value } });
    fireEvent.click(screen.getByText("Применить"));
    expect(onApply).not.toHaveBeenCalled();
  }
  fireEvent.change(input, { target: { value: "500" } });
  fireEvent.click(screen.getByText("Применить"));
  expect(onApply.mock.calls[0][0].data.rowLimit).toBe(500);
});

it("rejects two temporal axes from a persisted widget", () => {
  const widget = createPreset("custom_aggregation", { id: "duplicate", fields });
  if (widget.kind !== "aggregation") throw new Error("Expected aggregation");
  const invalid = { ...widget, visualization: { ...widget.visualization, kind: "line" as const }, data: { ...widget.data, groupings: [
    { id: "first", kind: "time" as const, fieldName: "_time", interval: "10s" },
    { id: "second", kind: "time" as const, fieldName: "_time", interval: "1m" },
  ] } };
  expect(() => assertValidWidget(invalid, fields)).toThrow("Допустима только одна группировка по времени");
});

function chooseGrouping(name: string) {
  const input = screen.getByLabelText("Поиск поля группировки");
  fireEvent.change(input, { target: { value: name } });
  fireEvent.keyDown(input, { key: "ArrowDown" });
  fireEvent.keyDown(input, { key: "Enter" });
}

it("preserves grouping identity, interval and sorting through reorder and replacement", () => {
  const widget = createPreset("time_series", { id: "ordered", fields }) as Extract<WidgetSpec, { kind: "aggregation" }>;
  const onApply = vi.fn();
  render(<WidgetEditor widget={{ ...widget, data: { ...widget.data, groupings: [
    { id: "time", kind: "time", fieldName: "_time", interval: "5m" },
    { id: "field", kind: "field", fieldName: "duration", interval: null },
  ], sort: [{ targetId: "time", direction: "ascending" }], metrics: [{ id: "count", aggregator: "count", fieldName: null, percentile: null, displayName: null }] } }} fields={fields} baseQuery="*" onPreview={vi.fn()} onApply={onApply} onCancel={vi.fn()} />);
  fireEvent.click(screen.getByRole("button", { name: "Переместить _time вниз" }));
  expect(screen.getByRole("button", { name: "5m" }).getAttribute("aria-pressed")).toBe("true");
  fireEvent.click(screen.getByRole("button", { name: "Применить" }));
  expect(onApply.mock.calls[0][0].data).toMatchObject({ groupings: [
    { id: "field", fieldName: "duration", interval: null }, { id: "time", fieldName: "_time", interval: "5m" },
  ], sort: [{ targetId: "time", direction: "ascending" }], rowLimit: null });
  fireEvent.click(screen.getByRole("button", { name: "Заменить _time" }));
  chooseGrouping("latency");
  fireEvent.click(screen.getByRole("button", { name: "Применить" }));
  expect(onApply.mock.calls[1][0].data).toMatchObject({ groupings: [
    { id: "field", fieldName: "duration" }, { id: "time", fieldName: "latency", kind: "field", interval: null },
  ], sort: [{ targetId: "time", direction: "ascending" }], rowLimit: 50 });
});

it.each(["custom_aggregation", "message_count", "single_metric"] as const)("explains single-number grouping restriction for %s", (preset) => {
  render(<WidgetEditor widget={createPreset(preset, { id: "blocked", fields })} fields={fields} baseQuery="*" onPreview={vi.fn()} onApply={vi.fn()} onCancel={vi.fn()} />);
  expect(screen.getByText("Для группировки выберите таблицу или график")).toBeTruthy();
  expect((screen.getByLabelText("Поиск поля группировки") as HTMLInputElement).disabled).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: "Таблица" }));
  expect((screen.getByLabelText("Поиск поля группировки") as HTMLInputElement).disabled).toBe(false);
});

it("filters unsupported timestamps and JSON fields from grouping suggestions", () => {
  const extra: FieldProfile[] = [
    { ...fields[0], fieldName: "event_time", displayName: "event_time" },
    { ...fields[1], fieldName: "payload", displayName: "payload", usageKind: "json", observedKind: "json" },
  ];
  render(<WidgetEditor widget={createPreset("custom_aggregation", { id: "types", fields })} fields={[...fields, ...extra]} baseQuery="*" onPreview={vi.fn()} onApply={vi.fn()} onCancel={vi.fn()} />);
  fireEvent.click(screen.getByRole("button", { name: "Таблица" }));
  for (const name of ["event_time", "payload"]) {
    fireEvent.change(screen.getByLabelText("Поиск поля группировки"), { target: { value: name } });
    expect(screen.queryAllByRole("option").filter((option) => option.textContent === name)).toHaveLength(0);
    expect(screen.getByText("Нет доступных полей")).toBeTruthy();
  }
  chooseGrouping("_time");
  fireEvent.change(screen.getByLabelText("Поиск поля группировки"), { target: { value: "_time" } });
  expect(screen.getByText("Нет доступных полей")).toBeTruthy();
});
