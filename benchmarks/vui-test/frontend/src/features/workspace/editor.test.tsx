import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { FieldProfile, WidgetSpec } from "./model";
import { describePipeline, normalizeMetric, WidgetEditor } from "./editor";

describe("widget editor LogsQL preview", () => {
  it("matches the supported grouped percentile compiler shape", () => {
    const widget: Extract<WidgetSpec, { kind: "aggregation" }> = {
      id: "grouped", kind: "aggregation", title: "Grouped",
      layout: { x: 0, y: 0, w: 6, h: 3 }, query: { filterClause: "status:500", limit: null },
      data: {
        groupings: [{ id: "service", kind: "field", fieldName: "service", interval: null }],
        metrics: [{ id: "p95", aggregator: "percentile", fieldName: "elapsed_ms", percentile: 0.95, displayName: "P95" }],
        sort: [{ targetId: "p95", direction: "descending" }], rowLimit: 10,
      },
      visualization: { kind: "data_table", unit: "ms" },
    };

    expect(describePipeline("app:nginx", widget, 2000)).toBe('(app:nginx) AND (status:500) | stats by ("service") quantile(0.95, "elapsed_ms") if ("elapsed_ms":*) as metric_0 | sort by (metric_0 desc) limit 2001');
    const collision = { ...widget, data: { ...widget.data, groupings: [{ ...widget.data.groupings[0], fieldName: "metric_0" }] } };
    expect(describePipeline("*", collision, 4)).toContain('as metric_1 | sort by (metric_1 desc) limit 5');
  });

  it("preserves a blank percentile metric without typed fields", () => {
    const metric = { id: "p95", aggregator: "percentile" as const, fieldName: null, percentile: .95, displayName: "p95" };
    const fields: readonly FieldProfile[] = [{
      fieldName: "elapsed_time", displayName: "elapsed_time", observedKind: "string", usageKind: "string",
      formatterHint: null, unit: null, visible: true, order: 0, allowedAggregators: ["count", "cardinality"],
    }];

    expect(normalizeMetric(metric, fields)).toMatchObject({ aggregator: "percentile", fieldName: null, percentile: .95 });
  });

  it("does not assign a field implicitly to a blank metric", () => {
    const metric = { id: "p95", aggregator: "percentile" as const, fieldName: null, percentile: .95, displayName: "p95" };
    const fields: readonly FieldProfile[] = [{
      fieldName: "elapsed_time", displayName: "elapsed_time", observedKind: "string", usageKind: "duration_ms",
      formatterHint: null, unit: "ms", visible: true, order: 0, allowedAggregators: ["count", "sum", "avg", "min", "max", "percentile", "cardinality"],
    }];

    expect(normalizeMetric(metric, fields)).toMatchObject({ aggregator: "percentile", fieldName: null, percentile: .95 });
  });


});


it("stores percentile percentages as fractions and rejects empty and boundary input", () => {
  const field: FieldProfile = { fieldName: "duration", displayName: "Duration", observedKind: "float", usageKind: "float", formatterHint: null, unit: null, visible: true, order: 0, allowedAggregators: ["count", "percentile"] };
  const widget: Extract<WidgetSpec, { kind: "aggregation" }> = {
    id: "custom", kind: "aggregation", title: "Custom", layout: { x: 0, y: 0, w: 6, h: 3 }, query: { filterClause: "", limit: null },
    data: { groupings: [], metrics: [{ id: "p", aggregator: "percentile", fieldName: "duration", percentile: 0.999, displayName: null }], sort: [], rowLimit: null }, visualization: { kind: "single_number", unit: null },
  };
  const onApply = vi.fn();
  render(<WidgetEditor widget={widget} fields={[field]} baseQuery="*" onApply={onApply} onCancel={vi.fn()} onPreview={vi.fn()} />);
  const input = screen.getByLabelText("Процентиль 1") as HTMLInputElement;
  expect(input.value).toBe("99.9");
  for (const value of ["", "0", "100", "-1"]) {
    fireEvent.change(input, { target: { value } });
    fireEvent.click(screen.getByText("Применить"));
    expect(onApply).not.toHaveBeenCalled();
  }
  fireEvent.change(input, { target: { value: "99.9" } });
  fireEvent.click(screen.getByText("Применить"));
  expect(onApply.mock.calls[0][0].data.metrics[0].percentile).toBe(0.999);
});


it("previews the filtered draft and persists ordered hideable columns with independent message preview", async () => {
  const fields: FieldProfile[] = ["_time", "_msg", "service"].map((fieldName, order) => ({ fieldName, displayName: fieldName, observedKind: "string", usageKind: "string", formatterHint: null, unit: null, visible: true, order, allowedAggregators: ["count"] }));
  const widget: Extract<WidgetSpec, { kind: "message_table" }> = { id: "table", kind: "message_table", title: "Test table", layout: { x: 0, y: 0, w: 6, h: 3 }, query: { filterClause: "", limit: null }, columns: ["_time", "service"], sortField: "_time", sortDirection: "descending", showMessageInNewRow: true };
  const onApply = vi.fn();
  const onPreview = vi.fn().mockResolvedValue({ status: "ready", rows: [], logs: [{ service: "api", _msg: "preview text" }] });
  render(<WidgetEditor widget={widget} fields={fields} baseQuery="*" onApply={onApply} onCancel={vi.fn()} onPreview={onPreview} />);
  expect(screen.queryByRole("checkbox", { name: "_msg" })).toBeNull();
  expect(screen.getByRole("list", { name: "Выбранные колонки" })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Переместить service вверх" }));
  fireEvent.change(screen.getByLabelText("Дополнительный фильтр"), { target: { value: "service:api" } });
  fireEvent.click(screen.getByRole("button", { name: "Обновить предпросмотр" }));
  expect(await screen.findByRole("button", { name: "preview text" })).toBeTruthy();
  expect(onPreview.mock.calls[0][0]).toMatchObject({ columns: ["service", "_time"], query: { filterClause: "service:api" } });
  fireEvent.click(screen.getByRole("button", { name: "Удалить _time" }));
  fireEvent.click(screen.getByRole("checkbox", { name: /Показывать сообщение отдельной строкой/ }));
  expect(screen.queryByRole("button", { name: "preview text" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Применить" }));
  expect(onApply.mock.calls[0][0]).toMatchObject({ columns: ["service"], sortField: "_time", showMessageInNewRow: false });
});

it("previews and applies an explicitly selected message column", async () => {
  const fields: FieldProfile[] = ["_time", "_msg", "service"].map((fieldName, order) => ({ fieldName, displayName: fieldName, observedKind: "string", usageKind: "string", formatterHint: null, unit: null, visible: true, order, allowedAggregators: ["count"] }));
  const widget: Extract<WidgetSpec, { kind: "message_table" }> = { id: "table", kind: "message_table", title: "Test table", layout: { x: 0, y: 0, w: 6, h: 3 }, query: { filterClause: "", limit: null }, columns: ["_time", "service"], sortField: "_time", sortDirection: "descending", showMessageInNewRow: true };
  const onApply = vi.fn();
  const onPreview = vi.fn().mockResolvedValue({ status: "ready", rows: [], logs: [{ service: "api", _msg: "preview text" }] });
  render(<WidgetEditor widget={widget} fields={fields} baseQuery="*" onApply={onApply} onCancel={vi.fn()} onPreview={onPreview} />);
  fireEvent.change(screen.getByLabelText("Поиск поля колонки"), { target: { value: "_msg" } });
  fireEvent.click(screen.getByRole("button", { name: "_msg" }));
  fireEvent.click(screen.getByRole("checkbox", { name: /Показывать сообщение отдельной строкой/ }));
  fireEvent.click(screen.getByRole("button", { name: "Обновить предпросмотр" }));
  expect(await screen.findByRole("columnheader", { name: "_msg" })).toBeTruthy();
  expect(onPreview.mock.calls[0][0]).toMatchObject({ columns: ["_time", "service", "_msg"], messageColumnSelected: true, showMessageInNewRow: false });
  fireEvent.click(screen.getByRole("button", { name: "Применить" }));
  expect(onApply.mock.calls[0][0]).toMatchObject({ columns: ["_time", "service", "_msg"], messageColumnSelected: true, showMessageInNewRow: false });
  expect(widget.columns).toEqual(["_time", "service"]);
});

it("cleans a legacy false marker when applying an old table", () => {
  const fields: FieldProfile[] = ["_time", "_msg"].map((fieldName, order) => ({ fieldName, displayName: fieldName, observedKind: "string", usageKind: "string", formatterHint: null, unit: null, visible: true, order, allowedAggregators: ["count"] }));
  const widget: Extract<WidgetSpec, { kind: "message_table" }> = { id: "legacy", kind: "message_table", title: "Legacy", layout: { x: 0, y: 0, w: 6, h: 3 }, query: { filterClause: "", limit: null }, columns: ["_time", "_msg"], messageColumnSelected: false, sortField: "_time", sortDirection: "descending", showMessageInNewRow: false };
  const onApply = vi.fn();
  render(<WidgetEditor widget={widget} fields={fields} baseQuery="*" onApply={onApply} onCancel={vi.fn()} onPreview={vi.fn()} />);
  fireEvent.click(screen.getByRole("button", { name: "Применить" }));
  expect(onApply.mock.calls[0][0]).toMatchObject({ columns: ["_time"] });
  expect(onApply.mock.calls[0][0]).not.toHaveProperty("messageColumnSelected");
});

it("restores a visible column when a legacy table has neither columns nor preview", () => {
  const fields: FieldProfile[] = [{ fieldName: "_time", displayName: "_time", observedKind: "string", usageKind: "string", formatterHint: null, unit: null, visible: true, order: 0, allowedAggregators: ["count"] }];
  const widget: Extract<WidgetSpec, { kind: "message_table" }> = { id: "legacy-empty", kind: "message_table", title: "Legacy", layout: { x: 0, y: 0, w: 6, h: 3 }, query: { filterClause: "", limit: null }, columns: [], sortField: "_time", sortDirection: "descending", showMessageInNewRow: false };
  const onApply = vi.fn();
  render(<WidgetEditor widget={widget} fields={fields} baseQuery="*" onApply={onApply} onCancel={vi.fn()} onPreview={vi.fn()} />);
  fireEvent.click(screen.getByRole("button", { name: "Применить" }));
  expect(onApply.mock.calls[0][0]).toMatchObject({ columns: ["_time"], showMessageInNewRow: false });
});

afterEach(cleanup);

it("clears completed previews after sorting or execution changes without losing the draft", async () => {
  const fields: FieldProfile[] = ["_time", "service"].map((fieldName, order) => ({ fieldName, displayName: fieldName, observedKind: "string", usageKind: "string", formatterHint: null, unit: null, visible: true, order, allowedAggregators: ["count"] }));
  const widget: Extract<WidgetSpec, { kind: "message_table" }> = { id: "table", kind: "message_table", title: "Table", layout: { x: 0, y: 0, w: 6, h: 3 }, query: { filterClause: "", limit: null }, columns: ["service"], sortField: "_time", sortDirection: "descending", showMessageInNewRow: true };
  const onPreview = vi.fn().mockResolvedValue({ status: "ready", rows: [], logs: [{ service: "api", _msg: "source one preview" }] });
  const props = { widget, fields, baseQuery: "*", onApply: vi.fn(), onCancel: vi.fn(), onPreview };
  const { rerender } = render(<WidgetEditor {...props} previewContextKey="source-one:1" />);
  fireEvent.change(screen.getByLabelText("Название"), { target: { value: "Unsaved title" } });
  for (const [label, value] of [["Поле сортировки", "service"], ["Направление", "ascending"]]) {
    fireEvent.click(screen.getByRole("button", { name: "Обновить предпросмотр" }));
    expect(await screen.findByRole("button", { name: "source one preview" })).toBeTruthy();
    fireEvent.change(screen.getByLabelText(label), { target: { value } });
    expect(screen.queryByRole("button", { name: "source one preview" })).toBeNull();
  }
  fireEvent.click(screen.getByRole("button", { name: "Обновить предпросмотр" }));
  await screen.findByRole("button", { name: "source one preview" });
  rerender(<WidgetEditor {...props} previewContextKey="source-two:2" />);
  expect(screen.queryByRole("button", { name: "source one preview" })).toBeNull();
  expect((screen.getByLabelText("Название") as HTMLInputElement).value).toBe("Unsaved title");
});
