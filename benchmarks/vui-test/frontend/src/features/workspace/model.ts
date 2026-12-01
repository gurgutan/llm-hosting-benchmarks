export const WORKSPACE_SCHEMA_VERSION = 1 as const;
export const WORKSPACE_WIDGET_LIMIT = 6;
export const AGGREGATION_GROUPING_LIMIT = 2;
export const AGGREGATION_METRIC_LIMIT = 3;

export type FieldValueKind =
  | "string"
  | "integer"
  | "float"
  | "duration_ms"
  | "boolean"
  | "timestamp"
  | "json";

export type AggregatorKind =
  | "count"
  | "sum"
  | "avg"
  | "min"
  | "max"
  | "percentile"
  | "cardinality";

export type VisualizationKind = "single_number" | "data_table" | "bar" | "line" | "area";
export type SortDirection = "ascending" | "descending";

export interface TimeRange {
  readonly preset: string | null;
  readonly startIso: string | null;
  readonly endIso: string | null;
  readonly relativeFrom?: string | null;
  readonly relativeUntil?: string | null;
}

export interface FieldProfile {
  readonly fieldName: string;
  readonly displayName: string;
  readonly observedKind: FieldValueKind;
  readonly usageKind: FieldValueKind;
  readonly formatterHint: string | null;
  readonly unit: string | null;
  readonly visible: boolean;
  readonly order: number;
  readonly allowedAggregators: readonly AggregatorKind[];
}

export interface WidgetLayout {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}

export interface WidgetQuery {
  readonly filterClause: string;
  readonly limit: number | null;
}

export interface MetricSpec {
  readonly excludeEmpty?: boolean;
  readonly id: string;
  readonly aggregator: AggregatorKind;
  readonly fieldName: string | null;
  readonly percentile: number | null;
  readonly displayName: string | null;
}

export interface GroupingSpec {
  readonly id: string;
  readonly kind: "field" | "time";
  readonly fieldName: string;
  readonly interval: string | null;
}

export interface SortSpec {
  readonly targetId: string;
  readonly direction: SortDirection;
}

export interface AggregationSpec {
  readonly groupings: readonly GroupingSpec[];
  readonly metrics: readonly MetricSpec[];
  readonly sort: readonly SortSpec[];
  readonly rowLimit: number | null;
}

export interface VisualizationSpec {
  readonly hideRepeatedGroupings?: boolean;
  readonly kind: VisualizationKind;
  readonly unit: string | null;
}

export interface AggregationWidgetSpec {
  readonly titleMode?: "auto" | "custom";
  readonly id: string;
  readonly kind: "aggregation";
  readonly title: string;
  readonly layout: WidgetLayout;
  readonly query: WidgetQuery;
  readonly data: AggregationSpec;
  readonly visualization: VisualizationSpec;
}

export interface MessageTableWidgetSpec {
  readonly id: string;
  readonly kind: "message_table";
  readonly title: string;
  readonly layout: WidgetLayout;
  readonly query: WidgetQuery;
  readonly columns: readonly string[];
  readonly messageColumnSelected?: boolean;
  readonly showMessageInNewRow: boolean;
  readonly sortField: string;
  readonly sortDirection: SortDirection;
  readonly columnWidths?: Readonly<Record<string, number>>;
}

export type WidgetSpec = AggregationWidgetSpec | MessageTableWidgetSpec;

export interface SearchWorkspace {
  readonly timeZone?: string;
  readonly schemaVersion: typeof WORKSPACE_SCHEMA_VERSION;
  readonly workspaceId: string;
  readonly title: string;
  readonly sourceId: string;
  readonly streamIds?: readonly string[];
  readonly streamRevision?: string;
  readonly query: string;
  readonly timeRange: TimeRange;
  readonly refreshPolicy: string;
  readonly fieldProfiles: readonly FieldProfile[];
  readonly widgets: readonly WidgetSpec[];
}

export class WorkspaceValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "WorkspaceValidationError";
  }
}

const fieldKinds = new Set<FieldValueKind>([
  "string", "integer", "float", "duration_ms", "boolean", "timestamp", "json",
]);
const aggregators = new Set<AggregatorKind>([
  "count", "sum", "avg", "min", "max", "percentile", "cardinality",
]);
const visualizations = new Set<VisualizationKind>([
  "single_number", "data_table", "bar", "line", "area",
]);
const directions = new Set<SortDirection>(["ascending", "descending"]);
const numericKinds = new Set<FieldValueKind>(["integer", "float", "duration_ms"]);

const allowedByKind: Readonly<Record<FieldValueKind, ReadonlySet<AggregatorKind>>> = {
  string: new Set(["count", "cardinality"]),
  integer: new Set(aggregators),
  float: new Set(aggregators),
  duration_ms: new Set(aggregators),
  boolean: new Set(["count", "cardinality"]),
  timestamp: new Set(["count", "min", "max", "cardinality"]),
  json: new Set(["count"]),
};

export function assertValidWorkspace(value: unknown): asserts value is SearchWorkspace {
  const workspace = record(value, "workspace");
  exactKeys(workspace, [
    "schemaVersion", "workspaceId", "title", "sourceId", "query", "timeRange",
    "refreshPolicy", "fieldProfiles", "widgets",
  ], "workspace", ["streamIds", "streamRevision", "timeZone"]);
  assert(workspace.schemaVersion === WORKSPACE_SCHEMA_VERSION, "Unsupported workspace schema");
  nonEmpty(workspace.workspaceId, "workspaceId");
  nonEmpty(workspace.title, "title");
  nonEmpty(workspace.sourceId, "sourceId");
  if (workspace.streamIds !== undefined) {
    const ids = array(workspace.streamIds, "streamIds");
    ids.forEach((id) => nonEmpty(id, "streamId"));
    unique(ids, "streamIds");
  }
  if (workspace.streamRevision !== undefined) nonEmpty(workspace.streamRevision, "streamRevision");
  assert(typeof workspace.query === "string", "query must be a string");
  if (workspace.timeZone !== undefined) assert(typeof workspace.timeZone === "string", "timeZone must be a string");
  nonEmpty(workspace.refreshPolicy, "refreshPolicy");
  validateTimeRange(workspace.timeRange);
  const profiles = array(workspace.fieldProfiles, "fieldProfiles");
  profiles.forEach(validateFieldProfile);
  unique(profiles.map((item) => record(item, "fieldProfile").fieldName), "field names");
  unique(profiles.map((item) => record(item, "fieldProfile").order), "field orders");
  const fieldMap = new Map(profiles.map((item) => {
    const profile = item as unknown as FieldProfile;
    return [profile.fieldName, profile] as const;
  }));
  const widgets = array(workspace.widgets, "widgets");
  assert(widgets.length <= WORKSPACE_WIDGET_LIMIT, "Workspace widget limit exceeded");
  widgets.forEach((widget) => validateWidget(widget, fieldMap));
  unique(widgets.map((item) => record(item, "widget").id), "widget ids");
}

export function assertValidWidget(widget: unknown, fields: readonly FieldProfile[]): asserts widget is WidgetSpec {
  fields.forEach(validateFieldProfile);
  validateWidget(widget, new Map(fields.map((field) => [field.fieldName, field])));
}

function validateTimeRange(value: unknown) {
  const range = record(value, "timeRange");
  exactKeys(range, ["preset", "startIso", "endIso"], "timeRange", ["relativeFrom", "relativeUntil"]);
  nullableString(range.preset, "timeRange.preset");
  nullableString(range.startIso, "timeRange.startIso");
  nullableString(range.endIso, "timeRange.endIso");
  if ("relativeFrom" in range) nullableString(range.relativeFrom, "timeRange.relativeFrom");
  if ("relativeUntil" in range) nullableString(range.relativeUntil, "timeRange.relativeUntil");
  const preset = typeof range.preset === "string" && range.preset.length > 0;
  const absolute = isIsoDate(range.startIso) && isIsoDate(range.endIso);
  const hasRelativeValue = range.relativeFrom !== undefined && range.relativeFrom !== null
    || range.relativeUntil !== undefined && range.relativeUntil !== null;
  const preciseRelative = typeof range.relativeFrom === "string" && range.relativeFrom.length > 0
    && typeof range.relativeUntil === "string" && range.relativeUntil.length > 0;
  if (hasRelativeValue) {
    assert(preciseRelative && !preset && !absolute, "timeRange precise relative fields are incomplete");
    const from = parseRelativeOffset(range.relativeFrom as string, true);
    const until = parseRelativeOffset(range.relativeUntil as string, false);
    assert(from !== null && until !== null && from > until, "timeRange relativeFrom must exceed relativeUntil");
    return;
  }
  assert(preset !== absolute, "timeRange must be preset or absolute");
  if (absolute) {
    const startIso = range.startIso as string;
    const endIso = range.endIso as string;
    assert(Date.parse(startIso) < Date.parse(endIso), "timeRange start must precede end");
  }
}

function parseRelativeOffset(value: string, positive: boolean): number | null {
  if (value === "now") return positive ? null : 0;
  const match = /^(\d+)([smh])$/.exec(value);
  if (!match) return null;
  const amount = Number(match[1]);
  if (!Number.isSafeInteger(amount) || (positive ? amount <= 0 : amount < 0)) return null;
  const multiplier = match[2] === "h" ? 3600 : match[2] === "m" ? 60 : 1;
  const seconds = amount * multiplier;
  return Number.isSafeInteger(seconds) ? seconds : null;
}

function validateFieldProfile(value: unknown) {
  const field = record(value, "fieldProfile");
  exactKeys(field, [
    "fieldName", "displayName", "observedKind", "usageKind", "formatterHint", "unit",
    "visible", "order", "allowedAggregators",
  ], "fieldProfile");
  nonEmpty(field.fieldName, "fieldName");
  nonEmpty(field.displayName, "displayName");
  enumValue(field.observedKind, fieldKinds, "observedKind");
  enumValue(field.usageKind, fieldKinds, "usageKind");
  nullableString(field.formatterHint, "formatterHint");
  nullableString(field.unit, "unit");
  assert(typeof field.visible === "boolean", "visible must be boolean");
  nonNegativeInteger(field.order, "order");
  const values = array(field.allowedAggregators, "allowedAggregators");
  values.forEach((item) => enumValue(item, aggregators, "allowedAggregator"));
  unique(values, "allowed aggregators");
  const compatible = allowedByKind[field.usageKind as FieldValueKind];
  assert(values.every((item) => compatible.has(item as AggregatorKind)), "Incompatible allowed aggregator");
}

function validateWidget(value: unknown, fields: ReadonlyMap<string, FieldProfile>) {
  const widget = record(value, "widget");
  if (widget.kind === "aggregation") return validateAggregationWidget(widget, fields);
  if (widget.kind === "message_table") return validateMessageTable(widget, fields);
  throw new WorkspaceValidationError("Unknown widget kind");
}

function validateAggregationWidget(widget: Record<string, unknown>, fields: ReadonlyMap<string, FieldProfile>) {
  exactKeys(widget, ["id", "kind", "title", "layout", "query", "data", "visualization"], "aggregation widget", ["titleMode"]);
  if (widget.titleMode !== undefined) assert(widget.titleMode === "auto" || widget.titleMode === "custom", "Unknown title mode");
  validateWidgetBase(widget);
  validateAggregation(widget.data, fields);
  const visualization = record(widget.visualization, "visualization");
  exactKeys(visualization, ["kind", "unit"], "visualization", ["hideRepeatedGroupings"]);
  if (visualization.hideRepeatedGroupings !== undefined) assert(typeof visualization.hideRepeatedGroupings === "boolean", "hideRepeatedGroupings must be boolean");
  enumValue(visualization.kind, visualizations, "visualization kind");
  nullableString(visualization.unit, "visualization unit");
}

function validateMessageTable(widget: Record<string, unknown>, fields: ReadonlyMap<string, FieldProfile>) {
  exactKeys(widget, [
    "id", "kind", "title", "layout", "query", "columns", "showMessageInNewRow",
    "sortField", "sortDirection",
  ], "message table", ["columnWidths", "messageColumnSelected"]);
  validateWidgetBase(widget);
  const columns = array(widget.columns, "columns");
  columns.forEach((column) => knownField(column, fields, "column"));
  unique(columns, "columns");
  if (widget.messageColumnSelected !== undefined) {
    assert(typeof widget.messageColumnSelected === "boolean", "messageColumnSelected must be boolean");
    assert(!widget.messageColumnSelected || columns.includes("_msg"), "Selected message column is missing");
  }
  assert(typeof widget.showMessageInNewRow === "boolean", "showMessageInNewRow must be boolean");
  knownField(widget.sortField, fields, "sortField");
  enumValue(widget.sortDirection, directions, "sortDirection");
  if (widget.columnWidths !== undefined) validateColumnWidths(widget.columnWidths);
}

function validateColumnWidths(value: unknown) {
  const widths = record(value, "columnWidths");
  Object.entries(widths).forEach(([fieldName, width]) => {
    const minimum = fieldName === "_time" ? 145 : fieldName === "_msg" ? 160 : 88;
    assert(Number.isFinite(width) && Number.isInteger(width), `columnWidths.${fieldName} must be a finite integer`);
    assert((width as number) >= minimum, `columnWidths.${fieldName} is below the minimum`);
    assert((width as number) <= 10000, `columnWidths.${fieldName} exceeds the maximum`);
  });
}

function validateWidgetBase(widget: Record<string, unknown>) {
  nonEmpty(widget.id, "widget id");
  nonEmpty(widget.title, "widget title");
  validateLayout(widget.layout);
  validateQuery(widget.query);
}

function validateLayout(value: unknown) {
  const layout = record(value, "layout");
  exactKeys(layout, ["x", "y", "w", "h"], "layout");
  nonNegativeInteger(layout.x, "layout.x");
  nonNegativeInteger(layout.y, "layout.y");
  positiveInteger(layout.w, "layout.w");
  positiveInteger(layout.h, "layout.h");
}

function validateQuery(value: unknown) {
  const query = record(value, "widget query");
  exactKeys(query, ["filterClause", "limit"], "widget query");
  assert(typeof query.filterClause === "string", "filterClause must be a string");
  nullablePositiveInteger(query.limit, "widget query limit");
}

function validateAggregation(value: unknown, fields: ReadonlyMap<string, FieldProfile>) {
  const data = record(value, "aggregation");
  exactKeys(data, ["groupings", "metrics", "sort", "rowLimit"], "aggregation");
  const groupings = array(data.groupings, "groupings");
  const metrics = array(data.metrics, "metrics");
  assert(metrics.length > 0, "Aggregation requires at least one metric");
  assert(groupings.length <= AGGREGATION_GROUPING_LIMIT, "Aggregation grouping limit exceeded");
  assert(metrics.length <= AGGREGATION_METRIC_LIMIT, "Aggregation metric limit exceeded");
  groupings.forEach((grouping) => validateGrouping(grouping, fields));
  assert(groupings.filter((group) => record(group, "grouping").kind === "time").length <= 1, "Допустима только одна группировка по времени");
  metrics.forEach((metric) => validateMetric(metric, fields));
  const ids = [...groupings, ...metrics].map((item) => record(item, "aggregation item").id);
  unique(ids, "grouping and metric ids");
  array(data.sort, "sort").forEach((sort) => validateSort(sort, new Set(ids)));
  nullablePositiveInteger(data.rowLimit, "rowLimit");
}

function validateGrouping(value: unknown, fields: ReadonlyMap<string, FieldProfile>) {
  const grouping = record(value, "grouping");
  exactKeys(grouping, ["id", "kind", "fieldName", "interval"], "grouping");
  nonEmpty(grouping.id, "grouping id");
  knownField(grouping.fieldName, fields, "grouping field");
  assert(grouping.kind === "field" || grouping.kind === "time", "Unknown grouping kind");
  nullableString(grouping.interval, "grouping interval");
  if (grouping.kind === "field") assert(grouping.interval === null, "Field grouping cannot have an interval");
  if (grouping.kind === "time") validateTimeGrouping(grouping, fields);
}

function validateTimeGrouping(grouping: Record<string, unknown>, fields: ReadonlyMap<string, FieldProfile>) {
  nonEmpty(grouping.interval, "time grouping interval");
  const profile = fields.get(grouping.fieldName as string);
  assert(profile?.usageKind === "timestamp", "Time grouping requires a timestamp field");
}

function validateMetric(value: unknown, fields: ReadonlyMap<string, FieldProfile>) {
  const metric = record(value, "metric");
  exactKeys(metric, ["id", "aggregator", "fieldName", "percentile", "displayName"], "metric", ["excludeEmpty"]);
  if (metric.excludeEmpty !== undefined) assert(typeof metric.excludeEmpty === "boolean", "excludeEmpty must be boolean");
  nonEmpty(metric.id, "metric id");
  enumValue(metric.aggregator, aggregators, "aggregator");
  nullableString(metric.fieldName, "metric fieldName");
  nullableString(metric.displayName, "metric displayName");
  if (metric.aggregator === "count") return validateCountMetric(metric);
  const profile = knownField(metric.fieldName, fields, "metric field");
  assert(profile.allowedAggregators.includes(metric.aggregator), "Aggregator is disabled for the field");
  if (metric.aggregator === "percentile") return validatePercentile(metric, profile);
  assert(metric.percentile === null, "Only percentile metrics accept percentile");
}

function validateCountMetric(metric: Record<string, unknown>) {
  assert(metric.fieldName === null, "Count metric must not select a field");
  assert(metric.percentile === null, "Count metric must not define percentile");
}

function validatePercentile(metric: Record<string, unknown>, profile: FieldProfile) {
  assert(numericKinds.has(profile.usageKind), "Percentile requires a numeric field");
  assert(typeof metric.percentile === "number", "Percentile value is required");
  assert(Number.isFinite(metric.percentile), "Percentile must be finite");
  assert(metric.percentile > 0 && metric.percentile < 1, "Percentile must be between 0 and 1");
}

function validateSort(value: unknown, targetIds: ReadonlySet<unknown>) {
  const sort = record(value, "sort");
  exactKeys(sort, ["targetId", "direction"], "sort");
  nonEmpty(sort.targetId, "sort targetId");
  assert(targetIds.has(sort.targetId), "Sort target does not exist");
  enumValue(sort.direction, directions, "sort direction");
}

function knownField(value: unknown, fields: ReadonlyMap<string, FieldProfile>, label: string) {
  nonEmpty(value, label);
  const profile = fields.get(value);
  assert(profile !== undefined, `${label} does not exist`);
  return profile;
}

function record(value: unknown, label: string): Record<string, unknown> {
  assert(typeof value === "object" && value !== null && !Array.isArray(value), `${label} must be an object`);
  return value as Record<string, unknown>;
}

function array(value: unknown, label: string): unknown[] {
  assert(Array.isArray(value), `${label} must be an array`);
  return value;
}

function exactKeys(value: Record<string, unknown>, keys: readonly string[], label: string, optionalKeys: readonly string[] = []) {
  const expected = new Set([...keys, ...optionalKeys]);
  assert(Object.keys(value).every((key) => expected.has(key)), `${label} has unknown properties`);
  assert(keys.every((key) => key in value), `${label} is missing properties`);
}

function enumValue<T extends string>(value: unknown, values: ReadonlySet<T>, label: string): asserts value is T {
  assert(typeof value === "string" && values.has(value as T), `Unknown ${label}`);
}

function nonEmpty(value: unknown, label: string): asserts value is string {
  assert(typeof value === "string" && value.trim().length > 0, `${label} must not be empty`);
}

function nullableString(value: unknown, label: string) {
  assert(value === null || typeof value === "string", `${label} must be a string or null`);
}

function nonNegativeInteger(value: unknown, label: string) {
  assert(Number.isInteger(value) && (value as number) >= 0, `${label} must be a non-negative integer`);
}

function positiveInteger(value: unknown, label: string) {
  assert(Number.isInteger(value) && (value as number) > 0, `${label} must be a positive integer`);
}

function nullablePositiveInteger(value: unknown, label: string) {
  assert(value === null || (Number.isInteger(value) && (value as number) > 0), `${label} must be a positive integer or null`);
}

function unique(values: readonly unknown[], label: string) {
  assert(new Set(values).size === values.length, `Duplicate ${label}`);
}

function isIsoDate(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && !Number.isNaN(Date.parse(value));
}

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new WorkspaceValidationError(message);
}
