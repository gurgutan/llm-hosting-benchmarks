import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import type { FieldProfile } from "./model";
import { createPreset, widgetPresets } from "./presets";
import { dataFamilies, rendererFor, visualizations } from "./registry";

describe("workspace registries", () => {
  it("registers data families and all supported visualizations", () => {
    expect(dataFamilies.map(({ kind }) => kind)).toEqual(["aggregation", "message_table"]);
    expect(visualizations.map(({ kind }) => kind)).toEqual([
      "single_number", "data_table", "bar", "line", "area",
    ]);
  });

  it("creates a valid widget from every preset", () => {
    const kinds = widgetPresets.map(({ kind }) => kind);
    expect(kinds.map((kind, index) => createPreset(kind, { id: `widget-${index}`, fields }).kind)).toEqual([
      "aggregation", "aggregation", "aggregation", "aggregation", "aggregation", "message_table",
    ]);
  });

  it("renders a registered visualization without shell branching", () => {
    const Renderer = rendererFor("single_number");
    render(<>{Renderer({ title: "Количество", result: { status: "ready", rows: [{ count: 42 }] } })}</>);
    expect(screen.getByLabelText("Количество").textContent).toBe("42");
  });
});

const fields: readonly FieldProfile[] = [
  { fieldName: "_time", displayName: "Время", observedKind: "timestamp", usageKind: "timestamp", formatterHint: null, unit: null, visible: true, order: 0, allowedAggregators: ["count", "min", "max", "cardinality"] },
  { fieldName: "_msg", displayName: "Сообщение", observedKind: "string", usageKind: "string", formatterHint: null, unit: null, visible: true, order: 1, allowedAggregators: ["count", "cardinality"] },
  { fieldName: "service", displayName: "Сервис", observedKind: "string", usageKind: "string", formatterHint: null, unit: null, visible: true, order: 2, allowedAggregators: ["count", "cardinality"] },
  { fieldName: "elapsed", displayName: "Время ответа", observedKind: "float", usageKind: "duration_ms", formatterHint: "decimal", unit: "ms", visible: true, order: 3, allowedAggregators: ["count", "avg", "percentile"] },
];
