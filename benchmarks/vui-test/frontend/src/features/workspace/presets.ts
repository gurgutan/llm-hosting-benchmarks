import { assertValidWidget, type FieldProfile, type WidgetSpec } from "./model";

export type WidgetPresetKind = "custom_aggregation" | "message_count" | "single_metric" | "grouped_table" | "time_series" | "message_table";

export interface PresetContext {
  readonly id: string;
  readonly fields: readonly FieldProfile[];
  readonly numericFieldName?: string;
  readonly groupingFieldNames?: readonly string[];
}

export interface PresetRegistration {
  readonly kind: WidgetPresetKind;
  readonly label: string;
  readonly create: (context: PresetContext) => WidgetSpec;
}

export const widgetPresets: readonly PresetRegistration[] = [
  { kind: "custom_aggregation", label: "Настраиваемая агрегация", create: customAggregation },
  { kind: "message_count", label: "Количество сообщений", create: messageCount },
  { kind: "single_metric", label: "Одна метрика", create: singleMetric },
  { kind: "grouped_table", label: "Группированная таблица", create: groupedTable },
  { kind: "time_series", label: "Временной график", create: timeSeries },
  { kind: "message_table", label: "Таблица сообщений", create: messageTable },
];

const defaultMessageTableColumns = ["_time"] as const;

export function createPreset(kind: WidgetPresetKind, context: PresetContext) {
  const preset = widgetPresets.find((item) => item.kind === kind);
  if (!preset) throw new Error(`Unknown widget preset: ${kind}`);
  const widget = preset.create(context);
  if (kind !== "time_series") assertValidWidget(widget, context.fields);
  return widget;
}

function customAggregation(context: PresetContext): WidgetSpec {
  return aggregationWidget(context.id, "Настраиваемая агрегация", "single_number", [], [countMetric()], 6, 3);
}

function messageCount(context: PresetContext): WidgetSpec {
  return aggregationWidget(context.id, "Количество сообщений", "single_number", [], [countMetric()], 12, 3);
}

function singleMetric(context: PresetContext): WidgetSpec {
  const field = numericField(context);
  const metric = field ? percentileMetric("p95", field, 0.95) : countMetric();
  return aggregationWidget(context.id, field ? `P95 · ${field.displayName}` : "Одна метрика", "single_number", [], [metric], 3, 2);
}

function groupedTable(context: PresetContext): WidgetSpec {
  const field = numericField(context);
  const groupingNames = context.groupingFieldNames?.length
    ? context.groupingFieldNames.slice(0, 2)
    : [groupingField(context.fields).fieldName];
  const metrics = field ? [countMetric(), percentileMetric("p95", field, 0.95)] : [countMetric()];
  return aggregationWidget(context.id, "Метрики по полям", "data_table", groupingNames.map((fieldName, index) => ({
    id: `group-${index}`, kind: "field" as const, fieldName, interval: null,
  })), metrics, 6, 3);
}

function timeSeries(context: PresetContext): WidgetSpec {
  return aggregationWidget(context.id, "Временной график", "area", [{
    id: "time", kind: "time", fieldName: timestampField(context.fields).fieldName, interval: "auto",
  }], [{ id: "metric-1", aggregator: "percentile", fieldName: null, percentile: .95, displayName: null, excludeEmpty: true }], 6, 3);
}

function messageTable(context: PresetContext): WidgetSpec {
  const knownFields = new Set(context.fields.map(({ fieldName }) => fieldName));
  if (!defaultMessageTableColumns.every((fieldName) => knownFields.has(fieldName))) {
    throw new Error("Message table requires _time and _msg fields");
  }
  return {
    id: context.id, kind: "message_table", title: "Все сообщения",
    layout: { x: 0, y: 3, w: 12, h: 6 }, query: { filterClause: "", limit: 200 },
    columns: defaultMessageTableColumns, showMessageInNewRow: true,
    sortField: "_time", sortDirection: "descending",
  };
}

function aggregationWidget(
  id: string,
  title: string,
  visualization: "single_number" | "data_table" | "bar" | "line" | "area",
  groupings: Extract<WidgetSpec, { kind: "aggregation" }>["data"]["groupings"],
  metrics: Extract<WidgetSpec, { kind: "aggregation" }>["data"]["metrics"],
  w: number,
  h: number,
): WidgetSpec {
  return {
    id, kind: "aggregation", title, titleMode: "auto", layout: { x: 0, y: 0, w, h },
    query: { filterClause: "", limit: null },
    data: { groupings, metrics, sort: [], rowLimit: groupings[0]?.kind === "time" ? null : groupings.length ? 50 : null },
    visualization: { kind: visualization, unit: null },
  };
}

function countMetric() {
  return { id: "count", aggregator: "count" as const, fieldName: null, percentile: null, displayName: null };
}

function percentileMetric(id: string, field: FieldProfile, percentile: number) {
  return { id, aggregator: "percentile" as const, fieldName: field.fieldName, percentile, displayName: null, excludeEmpty: true };
}

function timestampField(fields: readonly FieldProfile[]) {
  const field = fields.find((item) => item.usageKind === "timestamp");
  if (!field) throw new Error("Preset requires a timestamp field");
  return field;
}

function numericField(context: PresetContext) {
  return context.fields.find((item) => item.fieldName === context.numericFieldName)
    ?? context.fields.find((item) => ["integer", "float", "duration_ms"].includes(item.usageKind));
}

function groupingField(fields: readonly FieldProfile[]) {
  const field = fields.find((item) => item.usageKind === "string" && item.fieldName !== "_msg")
    ?? fields.find((item) => item.usageKind === "string");
  if (!field) throw new Error("Preset requires a grouping field");
  return field;
}
