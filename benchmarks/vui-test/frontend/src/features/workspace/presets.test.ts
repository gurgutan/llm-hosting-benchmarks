import { describe, expect, it } from "vitest";

import type { FieldProfile } from "./model";
import { createPreset, type WidgetPresetKind } from "./presets";

const fields: readonly FieldProfile[] = [
  { fieldName: "_time", displayName: "Время", observedKind: "timestamp", usageKind: "timestamp", formatterHint: null, unit: null, visible: true, order: 0, allowedAggregators: ["count", "min", "max", "cardinality"] },
  { fieldName: "_msg", displayName: "Сообщение", observedKind: "string", usageKind: "string", formatterHint: null, unit: null, visible: true, order: 1, allowedAggregators: ["count", "cardinality"] },
  { fieldName: "elapsed_time", displayName: "elapsed_time", observedKind: "string", usageKind: "string", formatterHint: null, unit: null, visible: true, order: 2, allowedAggregators: ["count", "cardinality"] },
];

describe("widget presets", () => {
  it.each<WidgetPresetKind>(["custom_aggregation", "message_count", "single_metric", "grouped_table", "time_series", "message_table"])(
    "creates %s before numeric attribution",
    (kind) => expect(() => createPreset(kind, { id: kind, fields })).not.toThrow(),
  );

  it("starts custom aggregation without requiring typed or grouping fields", () => {
    const widget = createPreset("custom_aggregation", { id: "custom", fields: [] });
    expect(widget).toMatchObject({ kind: "aggregation", visualization: { kind: "single_number" }, data: { groupings: [], metrics: [{ aggregator: "count", fieldName: null, percentile: null }] } });
  });

  it("uses count fallbacks for string-only metric presets", () => {
    const single = createPreset("single_metric", { id: "single", fields });
    const grouped = createPreset("grouped_table", { id: "grouped", fields });
    const series = createPreset("time_series", { id: "series", fields });

    expect(single.kind === "aggregation" && single.data.metrics[0]?.aggregator).toBe("count");
    expect(grouped.kind === "aggregation" && grouped.data.metrics.map(({ aggregator }) => aggregator)).toEqual(["count"]);
    expect(series.kind === "aggregation" && series.data.metrics).toMatchObject([{ aggregator: "percentile", fieldName: null, excludeEmpty: true }]);
  });

  it("starts a message table with timestamp and a separate message preview", () => {
    const table = createPreset("message_table", { id: "messages", fields });

    expect(table.kind).toBe("message_table");
    if (table.kind !== "message_table") throw new Error("Message table preset is missing");
    expect(table.columns).toEqual(["_time"]);
    expect(table.showMessageInNewRow).toBe(true);
    expect(table.sortField).toBe("_time");
  });
});


it("creates the message count as an ungrouped total", () => {
  expect(createPreset("message_count", { id: "total", fields })).toMatchObject({
    visualization: { kind: "single_number" }, data: { groupings: [], sort: [], metrics: [{ aggregator: "count" }] },
  });
});
