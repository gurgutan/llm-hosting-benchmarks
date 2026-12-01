import type { AggregationSpec } from "./model";
import type { TimeIntervalResolution } from "../../shared/api/client";

export interface ExecutedTimeRange { readonly start: string; readonly end: string }

const steps: readonly [number, string][] = [
  [1, "1s"], [2, "2s"], [5, "5s"], [10, "10s"], [15, "15s"], [30, "30s"],
  [60, "1m"], [120, "2m"], [300, "5m"], [600, "10m"], [900, "15m"],
  [1800, "30m"], [3600, "1h"], [7200, "2h"], [10800, "3h"],
  [21600, "6h"], [43200, "12h"], [86400, "1d"],
];

export function resolveAutoInterval(range: ExecutedTimeRange): string {
  const minimum = (Date.parse(range.end) - Date.parse(range.start)) / 1000 / 100;
  if (!Number.isFinite(minimum) || minimum <= 0) throw new Error("Некорректный диапазон времени");
  return steps.find(([seconds]) => seconds >= minimum)?.[1] ?? `${Math.ceil(minimum / 86400)}d`;
}

export function resolveAutoAggregation(data: AggregationSpec, range?: ExecutedTimeRange): AggregationSpec {
  if (!range) return data;
  return { ...data, groupings: data.groupings.map((group) => group.kind === "time" && group.interval === "auto"
    ? { ...group, interval: resolveAutoInterval(range) } : group) };
}

export function resolveExecutedAggregation(data: AggregationSpec, range?: ExecutedTimeRange, intervals?: readonly TimeIntervalResolution[]): AggregationSpec {
  if (!intervals?.length) return resolveAutoAggregation(data, range);
  const resolved = new Map(intervals.map((interval) => [interval.grouping_id, interval.resolved_interval]));
  return { ...data, groupings: data.groupings.map((group) => group.kind === "time" && resolved.has(group.id)
    ? { ...group, interval: resolved.get(group.id)! } : group) };
}
