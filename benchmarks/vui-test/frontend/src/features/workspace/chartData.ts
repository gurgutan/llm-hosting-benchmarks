import type { AggregateRenderResult } from "./renderers";
import type { AggregationSpec, MetricSpec } from "./model";

export const PLOT = { left: 48, right: 590, top: 20, bottom: 160, width: 542, height: 140 };
export const COLORS = ["#03c2ff", "#f0b86b", "#a98df0", "#62d8a0", "#f080a0", "#e0d566", "#79b2ff", "#ec9cf0"];
export interface Point { readonly label: string; readonly x: number; readonly value: number | null }
export interface Series { readonly key: string; readonly label: string; readonly points: readonly Point[] }
export interface ChartData { readonly temporal: boolean; readonly labels: readonly { label: string; x: number }[]; readonly series: readonly Series[] }

export function chartData(rows: AggregateRenderResult["rows"], spec?: AggregationSpec): ChartData {
  const time = spec?.groupings.find((group) => group.kind === "time")?.id ?? (!spec && rows.some((row) => "_time" in row) ? "_time" : undefined);
  const groups = spec?.groupings.filter((group) => group.id !== time).map((group) => group.id) ?? [];
  const metrics = spec?.metrics.map((metric) => ({ key: metric.id, label: metricLabel(metric) })) ?? Object.keys(rows[0] ?? {}).filter((key) => key !== time && rows.some((row) => typeof row[key] === "number")).map((key) => ({ key, label: key }));
  const labelFor = (row: AggregateRenderResult["rows"][number], index: number) => time ? String(row[time] ?? "") : groups.length ? JSON.stringify(groups.map((key) => row[key])) : String(Object.values(row).find((value) => typeof value === "string") ?? index + 1);
  const labels = [...new Set(rows.map(labelFor))].filter((label) => !time || Number.isFinite(Date.parse(label)));
  if (time) labels.sort((a, b) => Date.parse(a) - Date.parse(b));
  const min = time && labels.length ? Date.parse(labels[0]) : 0;
  const span = time && labels.length ? Date.parse(labels[labels.length - 1]) - min : 0;
  const positions = labels.map((label, index) => ({ label, x: time && span ? (Date.parse(label) - min) / span : labels.length > 1 ? index / (labels.length - 1) : 0.5 }));
  const partitions = time && groups.length ? [...new Set(rows.map((row) => JSON.stringify(groups.map((key) => row[key]))))] : [""];
  const series = partitions.flatMap((partition) => metrics.map((metric): Series => ({
    key: `${partition}:${metric.key}`, label: partition ? `${JSON.parse(partition).join(" / ")} · ${metric.label}` : metric.label,
    points: positions.map(({ label, x }) => {
      const row = rows.find((row, index) => labelFor(row, index) === label && (!partition || JSON.stringify(groups.map((key) => row[key])) === partition));
      const value = row?.[metric.key];
      return { label: !time && groups.length ? JSON.parse(label).map((value: unknown) => String(value ?? "—")).join(" / ") : label, x, value: typeof value === "number" && Number.isFinite(value) ? value : null };
    }),
  })));
  return { temporal: Boolean(time), labels: positions.map(({ label, x }) => ({ label: !time && groups.length ? JSON.parse(label).map((value: unknown) => String(value ?? "—")).join(" / ") : label, x })), series };
}

export function chartScale(values: readonly number[]) {
  const low = Math.min(0, ...values);
  const high = Math.max(0, ...values);
  const raw = (high - low || 1) / 4;
  const power = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].find((factor) => factor * power >= raw)! * power;
  const minimum = Math.floor(low / step) * step;
  const maximum = Math.ceil(high / step) * step || (minimum === 0 ? 1 : 0);
  const count = Math.round((maximum - minimum) / step);
  const ticks = Array.from({ length: count + 1 }, (_, index) => maximum - index * step);
  return { minimum, maximum, ticks, y: (value: number) => PLOT.bottom - (value - minimum) / (maximum - minimum) * PLOT.height };
}

export function segments(points: readonly Point[], interval?: string | null) {
  const match = interval?.match(/^(\d+(?:\.\d+)?)(ms|s|m|h|d|w)$/);
  const duration = match ? Number(match[1]) * ({ ms: 1, s: 1000, m: 60000, h: 3600000, d: 86400000, w: 604800000 }[match[2]] ?? 0) : 0;
  const result: Point[][] = [];
  let current: Point[] = [];
  for (const point of points) {
    if (point.value === null) { if (current.length) result.push(current); current = []; }
    else {
      const previous = current[current.length - 1];
      if (duration && previous && Date.parse(point.label) - Date.parse(previous.label) > duration) { result.push(current); current = []; }
      current.push(point);
    }
  }
  if (current.length) result.push(current);
  return result;
}

export function numberLabel(value: number) {
  return new Intl.NumberFormat("ru-RU", { maximumSignificantDigits: 6 }).format(value);
}

export function metricLabel(metric: MetricSpec) {
  if (metric.displayName) return metric.displayName;
  if (metric.aggregator === "count") return "Количество";
  const name = metric.aggregator === "percentile" ? `P${Number(((metric.percentile ?? 0) * 100).toPrecision(10))}` : metric.aggregator;
  return `${name}(${metric.fieldName ?? ""})`;
}
