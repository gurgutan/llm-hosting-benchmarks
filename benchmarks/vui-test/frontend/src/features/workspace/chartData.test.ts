import { describe, expect, it } from "vitest";
import { chartData, chartScale, segments } from "./chartData";
import type { AggregationSpec } from "./model";

const spec: AggregationSpec = { groupings: [{ id: "a", kind: "field", fieldName: "a", interval: null }, { id: "b", kind: "field", fieldName: "b", interval: null }], metrics: [{ id: "m", aggregator: "percentile", percentile: .999, fieldName: "latency", displayName: null }], sort: [], rowLimit: null };

describe("chart data", () => {
  it("preserves distinct typed category tuples even when display labels match", () => {
    const data = chartData([{ a: "a / b", b: "c", m: 1 }, { a: "a", b: "b / c", m: 2 }, { a: null, b: 1, m: 3 }, { a: "—", b: 1, m: 4 }], spec);
    expect(data.labels).toHaveLength(4);
    expect(data.series[0].points.map((point) => point.value)).toEqual([1, 2, 3, 4]);
    expect(data.series[0].label).toBe("P99.9(latency)");
  });
  it.each([true, false])("partitions time series by categorical groupings in either order (%s)", (timeFirst) => {
    const groups = [{ ...spec.groupings[0], kind: "time" as const, interval: "1m" }, spec.groupings[1]];
    const data = chartData([{ a: "2026-01-01T00:00:00Z", b: "first", m: 1 }, { a: "2026-01-01T00:01:00Z", b: "second", m: 2 }], { ...spec, groupings: timeFirst ? groups : groups.toReversed() });
    expect(data.series.map((series) => series.points.map((point) => point.value))).toEqual([[1, null], [null, 2]]);
  });
  it.each([[0], [-.02, -.01], [.00001, .00002], [-2, 3]])("creates a finite signed scale for %j", (...values) => {
    const scale = chartScale(values);
    expect(scale.maximum).toBeGreaterThan(scale.minimum);
    for (const value of values) expect(Number.isFinite(scale.y(value))).toBe(true);
    expect(scale.minimum).toBeLessThanOrEqual(Math.min(0, ...values));
    expect(scale.maximum).toBeGreaterThanOrEqual(Math.max(0, ...values));
  });
});

it("breaks a series across omitted time buckets without adding zero samples", () => {
  const points = [{ label: "2026-01-01T00:00:00Z", x: 0, value: 2 }, { label: "2026-01-01T00:02:00Z", x: 1, value: 3 }];
  expect(segments(points, "1m")).toEqual([[points[0]], [points[1]]]);
  expect(segments(points, "5m")).toEqual([points]);
});
