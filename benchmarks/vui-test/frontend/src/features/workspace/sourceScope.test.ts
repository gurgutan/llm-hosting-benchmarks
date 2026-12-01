import { expect, it } from "vitest";
import { createPreset } from "./presets";
import type { FieldProfile, SearchWorkspace } from "./model";
import { switchWorkspaceSource } from "./sourceScope";

it("preserves configured metric semantics and removes unused discovered fields on source switch", () => {
  const field: FieldProfile = { fieldName: "elapsed", displayName: "Latency", observedKind: "integer", usageKind: "duration_ms",
    formatterHint: "duration", unit: "ms", visible: true, order: 0, allowedAggregators: ["count", "sum", "avg", "percentile"] };
  const widget = createPreset("single_metric", { id: "metric", fields: [field], numericFieldName: "elapsed" });
  const workspace: SearchWorkspace = { schemaVersion: 1, workspaceId: "test", title: "Test", sourceId: "a", query: "*",
    timeRange: { preset: "15m", startIso: null, endIso: null }, refreshPolicy: "manual",
    fieldProfiles: [field, { ...field, fieldName: "unused" }], widgets: [widget] };
  const switched = switchWorkspaceSource(workspace, "b", []);
  expect(switched.sourceId).toBe("b");
  expect(switched.widgets).toEqual(workspace.widgets);
  expect(switched.fieldProfiles).toEqual([field]);
});
