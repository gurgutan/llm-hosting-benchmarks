import { describe, expect, it } from "vitest";

import {
  assertValidWorkspace,
  type SearchWorkspace,
  WorkspaceValidationError,
} from "./model";

describe("workspace model validation", () => {
  it("keeps unavailable timezone identifiers loadable for the UTC fallback", () => {
    for (const timeZone of ["browser", "Europe/Moscow", "Invalid/Zone", ""]) {
      expect(() => assertValidWorkspace({ ...workspace(), timeZone })).not.toThrow();
    }
    expect(() => assertValidWorkspace({ ...workspace(), timeZone: 3 })).toThrow("timeZone must be a string");
  });
  it("accepts streams and rejects malformed or duplicated IDs", () => {
    expect(() => assertValidWorkspace({ ...workspace(), streamIds: ["api", "db"], streamRevision: "revision" })).not.toThrow();
    for (const streamIds of [["api", "api"], [2], [""], "api"]) {
      expect(() => assertValidWorkspace({ ...workspace(), streamIds })).toThrow();
    }
  });
  it("accepts a valid typed workspace", () => {
    expect(() => assertValidWorkspace(workspace())).not.toThrow();
  });

  it("accepts precise relative offsets and rejects an inverted window", () => {
    const precise = {
      ...workspace(),
      timeRange: {
        preset: null,
        startIso: null,
        endIso: null,
        relativeFrom: "5m",
        relativeUntil: "2m",
      },
    };
    expect(() => assertValidWorkspace(precise)).not.toThrow();
    expect(() => assertValidWorkspace({
      ...precise,
      timeRange: { ...precise.timeRange, relativeFrom: "2m", relativeUntil: "5m" },
    })).toThrow("relativeFrom must exceed relativeUntil");
  });

  it("accepts persisted column widths and keeps legacy widgets valid", () => {
    expect(() => assertValidWorkspace({
      ...workspace(),
      widgets: [{ ...workspace().widgets[0], columnWidths: { message: 240, _time: 145, _msg: 160 } }],
    })).not.toThrow();
    expect(() => assertValidWorkspace(workspace())).not.toThrow();
  });

  it("validates an explicit message column without changing legacy documents", () => {
    const value = workspace();
    const messageProfile = { ...value.fieldProfiles[0], fieldName: "_msg", displayName: "_msg", order: 1 };
    const widget = value.widgets[0];
    if (widget.kind !== "message_table") throw new Error("table expected");
    const configured = {
      ...value,
      fieldProfiles: [...value.fieldProfiles, messageProfile],
      widgets: [{ ...widget, columns: ["message", "_msg"], messageColumnSelected: true }],
    };

    expect(() => assertValidWorkspace(configured)).not.toThrow();
    expect(() => assertValidWorkspace(value)).not.toThrow();
    expect(() => assertValidWorkspace({ ...configured, widgets: [{ ...widget, messageColumnSelected: false }] })).not.toThrow();
    for (const marker of [1, "true", null, true]) {
      expect(() => assertValidWorkspace({ ...value, widgets: [{ ...widget, messageColumnSelected: marker }] })).toThrow();
    }
  });

  it("rejects non-integer or out-of-range persisted column widths", () => {
    const value = workspace();
    const withWidths = (columnWidths: Record<string, number>) => ({
      ...value,
      widgets: [{ ...value.widgets[0], columnWidths }],
    });

    expect(() => assertValidWorkspace(withWidths({ message: 87 }))).toThrow("below the minimum");
    expect(() => assertValidWorkspace(withWidths({ _time: 144 }))).toThrow("below the minimum");
    expect(() => assertValidWorkspace(withWidths({ _msg: 160.5 }))).toThrow("finite integer");
    expect(() => assertValidWorkspace(withWidths({ message: 10001 }))).toThrow("exceeds the maximum");
  });

  it("rejects an aggregator incompatible with its field", () => {
    const value = workspace();
    const invalid = {
      ...value,
      fieldProfiles: [{ ...value.fieldProfiles[0], allowedAggregators: ["count", "sum"] }],
    };

    expect(() => assertValidWorkspace(invalid)).toThrow("Incompatible allowed aggregator");
  });

  it("rejects percentile outside the open unit interval", () => {
    const value = numericWorkspace();
    const widget = value.widgets[0];
    if (widget.kind !== "aggregation") throw new Error("invalid fixture");
    const invalid = {
      ...value,
      widgets: [{
        ...widget,
        data: {
          ...widget.data,
          metrics: [{
            id: "p95", aggregator: "percentile", fieldName: "elapsed", percentile: 95,
            displayName: null,
          }],
        },
      }],
    };

    expect(() => assertValidWorkspace(invalid)).toThrow("Percentile must be between 0 and 1");
  });

  it("rejects invalid time grouping and layout", () => {
    const value = numericWorkspace();
    const widget = value.widgets[0];
    if (widget.kind !== "aggregation") throw new Error("invalid fixture");
    const badGrouping = {
      ...value,
      widgets: [{
        ...widget,
        data: {
          ...widget.data,
          groupings: [{ id: "time", kind: "time", fieldName: "elapsed", interval: null }],
        },
      }],
    };
    const badLayout = {
      ...value,
      widgets: [{ ...widget, layout: { x: 0, y: 0, w: 0, h: 2 } }],
    };

    expect(() => assertValidWorkspace(badGrouping)).toThrow("time grouping interval");
    expect(() => assertValidWorkspace(badLayout)).toThrow("layout.w");
  });

  it("keeps observed type while accepting an explicit usage type", () => {
    const value = workspace();
    const attributed = {
      ...value,
      fieldProfiles: [{
        ...value.fieldProfiles[0],
        usageKind: "duration_ms",
        allowedAggregators: ["count", "avg", "percentile"],
      }],
    };

    expect(() => assertValidWorkspace(attributed)).not.toThrow();
    expect(attributed.fieldProfiles[0].observedKind).toBe("string");
  });

  it("rejects unknown result properties", () => {
    const value = workspace();
    const leakedResults = { ...value, results: [{ message: "must not persist" }] };

    expect(() => assertValidWorkspace(leakedResults)).toThrow("unknown properties");
  });

  it("enforces measured aggregation caps", () => {
    const value = numericWorkspace();
    const widget = value.widgets[0];
    if (widget.kind !== "aggregation") throw new Error("invalid fixture");
    const tooManyMetrics = {
      ...value,
      widgets: [{
        ...widget,
        data: {
          ...widget.data,
          metrics: Array.from({ length: 4 }, (_, index) => ({
            id: `metric-${index}`,
            aggregator: "count",
            fieldName: null,
            percentile: null,
            displayName: null,
          })),
        },
      }],
    };

    expect(() => assertValidWorkspace(tooManyMetrics)).toThrow("metric limit");
  });
});

function workspace(): SearchWorkspace {
  return {
    schemaVersion: 1,
    workspaceId: "workspace-1",
    title: "Investigation",
    sourceId: "source-1",
    query: "service:api",
    timeRange: { preset: "15m", startIso: null, endIso: null },
    refreshPolicy: "manual",
    fieldProfiles: [{
      fieldName: "message",
      displayName: "Message",
      observedKind: "string",
      usageKind: "string",
      formatterHint: null,
      unit: null,
      visible: true,
      order: 0,
      allowedAggregators: ["count", "cardinality"],
    }],
    widgets: [{
      id: "table-1",
      kind: "message_table",
      title: "Messages",
      layout: { x: 0, y: 0, w: 8, h: 4 },
      query: { filterClause: "", limit: 200 },
      columns: ["message"],
      showMessageInNewRow: false,
      sortField: "message",
      sortDirection: "descending",
    }],
  };
}

function numericWorkspace(): SearchWorkspace {
  const base = workspace();
  return {
    ...base,
    fieldProfiles: [{
      fieldName: "elapsed",
      displayName: "Elapsed",
      observedKind: "float",
      usageKind: "float",
      formatterHint: null,
      unit: "ms",
      visible: true,
      order: 0,
      allowedAggregators: ["count", "avg", "percentile"],
    }],
    widgets: [{
      id: "metric-1",
      kind: "aggregation",
      title: "Average latency",
      layout: { x: 0, y: 0, w: 4, h: 2 },
      query: { filterClause: "", limit: null },
      data: {
        groupings: [],
        metrics: [{ id: "avg", aggregator: "avg", fieldName: "elapsed", percentile: null, displayName: null }],
        sort: [],
        rowLimit: null,
      },
      visualization: { kind: "single_number", unit: "ms" },
    }],
  };
}
