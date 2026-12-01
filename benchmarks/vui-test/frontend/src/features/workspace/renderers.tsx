import { formatTimestamp } from "../../shared/timezone";
import { useTimezone } from "../../shared/timezoneContext";
import { NamedNumber } from "./NamedNumber";
import { metricLabel } from "./chartData";
import { BarChart, LineChart, AreaChart } from "./charts";

import { ResizableTable, type ResizableTableColumn } from "../../shared/ui/ResizableTable";
import type { AggregationSpec, VisualizationKind } from "./model";
import type { TimeIntervalResolution } from "../../shared/api/client";

export type AggregateCell = string | number | boolean | null;

export interface AggregateRenderResult {
  readonly status: "idle" | "loading" | "ready" | "partial" | "error" | "stale";
  readonly rows: readonly Readonly<Record<string, AggregateCell>>[];
  readonly truncated?: boolean;
  readonly totalGroups?: number | null;
  readonly message?: string;
  readonly timeIntervals?: readonly TimeIntervalResolution[];
}

export interface AggregateRendererProps {
  readonly hideRepeatedGroupings?: boolean;
  readonly title: string;
  readonly result: AggregateRenderResult;
  readonly unit?: string | null;
  readonly aggregation?: AggregationSpec;
}

export type AggregateRenderer = (props: AggregateRendererProps) => React.ReactNode;

export const aggregateRenderers: Readonly<Record<VisualizationKind, AggregateRenderer>> = {
  single_number: SingleNumber,
  data_table: DataTable,
  bar: BarChart,
  line: LineChart,
  area: AreaChart,
};

function SingleNumber({ title, result, unit, aggregation }: AggregateRendererProps) {
  if (aggregation?.groupings.length) return <p role="status">Одно число требует агрегации без группировок. Измените настройки виджета.</p>;
  if (result.status === "error" || result.status === "loading") return <EmptyResult result={result} />;
  const selected = aggregation?.metrics[0];
  const value = selected ? result.rows[0]?.[selected.id] : firstNumericValue(result.rows[0]);
  if (typeof value !== "number" || !Number.isFinite(value)) return <EmptyResult result={result} />;
  return <NamedNumber title={title} value={formatCell(value, unit)} name={selected ? metricLabel(selected) : title} />;
}

function DataTable({ title, result, unit, aggregation, hideRepeatedGroupings = true }: AggregateRendererProps) {
  const columns = result.rows[0] ? Object.keys(result.rows[0]) : [];
  if (!columns.length) return <EmptyResult result={result} />;
  return <DataTableView title={title} columns={columns} rows={result.rows} unit={unit} aggregation={aggregation} hideRepeatedGroupings={hideRepeatedGroupings} />;
}

function DataTableView({ title, columns, rows, unit, aggregation, hideRepeatedGroupings }: { readonly title: string; readonly columns: readonly string[]; readonly rows: AggregateRenderResult["rows"]; readonly unit?: string | null; readonly aggregation?: AggregationSpec; readonly hideRepeatedGroupings: boolean }) {
  const timezone = useTimezone();
  const temporalIds = new Set(aggregation?.groupings.filter((group) => group.kind === "time").map((group) => group.id) ?? ["_time"]);
  const labels = new Map(aggregation?.metrics.map((metric) => [metric.id, metricLabel(metric)]));
  const groupingIds = aggregation?.groupings.map((group) => group.id) ?? [];
  const groupingSet = new Set(groupingIds);
  const tableColumns: readonly ResizableTableColumn[] = columns.map((column) => ({ id: column, label: labels.get(column) ?? column, width: 160, minWidth: 88 }));
  return (
    <div className="workspace-table-wrap">
      <ResizableTable ariaLabel={title} columns={tableColumns}>{rows.map((row, rowIndex) => {
        const repeated = repeatedGroupings(row, hideRepeatedGroupings ? rows[rowIndex - 1] : undefined, groupingIds);
        return <tr key={rowIndex}>{columns.map((column) => <td key={column}><span className={repeated.has(column) ? "grouping-repeat" : undefined}>{groupingSet.has(column) && (row[column] === null || row[column] === undefined || row[column] === "") ? "Нет значения" : temporalIds.has(column) ? formatTimestamp(row[column], timezone) : formatCell(row[column], typeof row[column] === "number" ? unit : null)}</span></td>)}</tr>;
      })}</ResizableTable>
    </div>
  );
}

function repeatedGroupings(row: AggregateRenderResult["rows"][number], previous: AggregateRenderResult["rows"][number] | undefined, groupingIds: readonly string[]) {
  const repeated = new Set<string>();
  if (!previous) return repeated;
  for (const id of groupingIds) {
    if (row[id] !== previous[id]) break;
    repeated.add(id);
  }
  return repeated;
}

function EmptyResult({ result }: { readonly result: AggregateRenderResult }) {
  const text = result.message ?? (result.status === "loading" ? "Загрузка…" : "Нет данных");
  return <p className="workspace-empty" role="status">{text}</p>;
}

function firstNumericValue(row?: Readonly<Record<string, AggregateCell>>) {
  return row ? Object.values(row).find((value): value is number => typeof value === "number") ?? null : null;
}

function formatCell(value: AggregateCell | undefined, unit?: string | null) {
  if (value === null || value === undefined) return "—";
  if (typeof value === "number") return `${new Intl.NumberFormat("ru-RU").format(value)}${unit ? ` ${unit}` : ""}`;
  return typeof value === "boolean" ? (value ? "да" : "нет") : value;
}
