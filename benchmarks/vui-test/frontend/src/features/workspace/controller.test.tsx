import { act, renderHook, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import type { LogExplorerApi, SearchSnapshot } from "../../shared/api/client";
import { useWorkspaceController } from "./controller";
import { createPreset, type WidgetPresetKind } from "./presets";
import { SearchCycle } from "../search/refreshCycle";

const snapshot: SearchSnapshot = {
  request_id: "request-1", source_id: "victorialogs",
  resolved_time_range: { start: "2026-09-04T09:45:00Z", end: "2026-09-04T10:00:00Z" },
  logs: [{ _time: "2026-09-04T09:59:00Z", _msg: "fixture", elapsed_ms: 42 }],
  hits: { timestamps: ["2026-09-04T09:59:00Z"], values: [1], total: 1 },
  warnings: [], timings_ms: { total: 3, logs: 2, hits: 2 },
};

describe("workspace controller", () => {
  it("keeps budget refusals local to the failed widget and explains exact scope", async () => {
    const aggregate = vi.fn().mockImplementation(async (request) => ({
      request_id: "budget-batch", source_id: "victorialogs",
      resolved_time_range: snapshot.resolved_time_range,
      results: request.widgets.map((widget: { widget_id: string }) => widget.widget_id === "message-count"
        ? { status: "ready", widget_id: widget.widget_id, rows: [{ values: { count: 1 } }], truncated: false }
        : { status: "error", widget_id: widget.widget_id, code: "AGGREGATION_CARDINALITY_SCOPE_REQUIRED", message: "upstream internal text", retryable: false }),
    }));
    const api: LogExplorerApi = { search: vi.fn(), context: vi.fn(), fields: vi.fn(), fieldValues: vi.fn(), aggregate };
    const { result } = renderHook(() => useWorkspaceController({
      api, query: "*", timeRange: { type: "relative", duration: "15m" },
      execution: { generation: 1, request: { query: "*", time_range: { type: "relative", duration: "15m" }, limit: 100 }, snapshot, timeRange: { type: "absolute", ...snapshot.resolved_time_range } },
      snapshot, availableFields: ["_time", "_msg", "service"], initialFields: ["_time", "_msg"], refreshSeconds: 0,
    }));
    act(() => {
      const source = result.current.workspace.widgets.find((widget) => widget.id === "message-count");
      if (!source || source.kind !== "aggregation") throw new Error("Missing count widget");
      result.current.dispatch({ type: "add", widget: {
        ...source, id: "distinct-widget",
        data: { ...source.data, metrics: [{ ...source.data.metrics[0], aggregator: "cardinality", fieldName: "service" }] },
      } });
    });
    await waitFor(() => expect(result.current.results["distinct-widget"]?.status).toBe("error"));
    expect(result.current.results["distinct-widget"]?.message).toContain('service:in("api","worker")');
    expect(result.current.results["message-count"]?.status).toBe("ready");
    expect(result.current.workspace.widgets.find(widget => widget.id === "message-table")).toBeDefined();
  });

  it("seals an empty workspace after Search without registering unnecessary operations", () => {
    const api: LogExplorerApi = { search: vi.fn(), context: vi.fn(), fields: vi.fn(), fieldValues: vi.fn(), aggregate: vi.fn() };
    const cycle = new SearchCycle(false);
    cycle.begin()();
    expect(cycle.settled).toBe(false);
    renderHook(() => useWorkspaceController({
      api, query: "*", timeRange: { type: "relative", duration: "15m" },
      execution: { generation: 1, request: { query: "*", time_range: { type: "relative", duration: "15m" }, limit: 100 },
        snapshot, cycle, timeRange: { type: "absolute", ...snapshot.resolved_time_range } },
      snapshot, availableFields: [], initialFields: [], refreshSeconds: 5,
      initialWorkspace: { schemaVersion: 1, workspaceId: "empty", title: "Empty", sourceId: "victorialogs", query: "*",
        timeZone: "browser", timeRange: { preset: "15m", startIso: null, endIso: null }, refreshPolicy: "5s", fieldProfiles: [], widgets: [] },
    }));
    expect(cycle.settled).toBe(true);
    expect(api.search).not.toHaveBeenCalled();
    expect(api.aggregate).not.toHaveBeenCalled();
  });
  it("persists precise relative offsets in the workspace projection", () => {
    const api: LogExplorerApi = { search: vi.fn(), context: vi.fn(), fields: vi.fn(), fieldValues: vi.fn() };
    const { result } = renderHook(() => useWorkspaceController({
      api, query: "*", timeRange: { type: "relative", from: "5m", until: "2m" }, execution: null,
      snapshot: null, availableFields: [], initialFields: ["_time", "_msg"], refreshSeconds: 0,
    }));
    expect(result.current.workspace.timeRange).toMatchObject({
      preset: null, startIso: null, endIso: null, relativeFrom: "5m", relativeUntil: "2m",
    });
  });

  it("keeps canonical names for generated system field profiles", () => {
    const api: LogExplorerApi = { search: vi.fn(), context: vi.fn(), fields: vi.fn(), fieldValues: vi.fn() };
    const { result } = renderHook(() => useWorkspaceController({
      api, query: "*", timeRange: { type: "relative", duration: "15m" }, execution: null,
      snapshot: null, availableFields: ["_time", "_msg", "service"], initialFields: ["_time", "_msg"], refreshSeconds: 0,
    }));
    expect(result.current.workspace.fieldProfiles.map(({ fieldName, displayName }) => [fieldName, displayName]))
      .toEqual([["_time", "_time"], ["_msg", "_msg"], ["service", "service"]]);
  });

  it("does not execute aggregation again for layout-only changes", async () => {
    const aggregate = vi.fn().mockResolvedValue({
      request_id: "aggregate-1", source_id: "victorialogs",
      resolved_time_range: snapshot.resolved_time_range,
      results: [{ status: "ready", widget_id: "message-count", rows: [{ values: { count: 1 } }], truncated: false }],
    });
    const api: LogExplorerApi = {
      search: vi.fn(), context: vi.fn(), fields: vi.fn(), fieldValues: vi.fn(), aggregate,
    };
    const { result } = renderHook(() => useWorkspaceController({
      api, query: "service:api", timeRange: { type: "relative", duration: "15m" },
      streamIds: ["draft"], streamRevision: "draft-rev",
      execution: { generation: 1, request: { query: "service:api", stream_ids: ["executed"], stream_revision: "executed-rev", time_range: { type: "relative", duration: "15m" }, limit: 200 }, snapshot, timeRange: { type: "absolute", ...snapshot.resolved_time_range } },
      snapshot, availableFields: ["_time", "_msg", "elapsed_ms"], initialFields: ["_time", "_msg"],
      refreshSeconds: 0,
    }));

    await waitFor(() => expect(aggregate).toHaveBeenCalledTimes(1));
    expect(aggregate.mock.calls[0][0]).toMatchObject({ stream_ids: ["executed"], stream_revision: "executed-rev" });
    act(() => result.current.dispatch({ type: "resize", widgetId: "message-count", w: 5, h: 3 }));
    await new Promise((resolve) => window.setTimeout(resolve, 0));

    expect(aggregate).toHaveBeenCalledTimes(1);
    expect(result.current.workspace.widgets[0]?.layout.w).toBe(5);

    act(() => result.current.dispatch({ type: "duplicate", widgetId: "message-count", newWidgetId: "count-copy" }));
    await waitFor(() => expect(aggregate).toHaveBeenCalledTimes(2));
    expect(aggregate.mock.calls[1]?.[0].widgets.map((widget: { widget_id: string }) => widget.widget_id)).toEqual(["count-copy"]);

    const source = result.current.workspace.widgets.find(({ id }) => id === "message-count");
    if (!source || source.kind !== "aggregation") throw new Error("message-count aggregation is missing");
    act(() => result.current.dispatch({ type: "edit", widget: { ...source, query: { ...source.query, filterClause: "level:error" } } }));
    await waitFor(() => expect(aggregate).toHaveBeenCalledTimes(3));
    expect(aggregate.mock.calls[2]?.[0].widgets.map((widget: { widget_id: string }) => widget.widget_id)).toEqual(["message-count"]);
  });

  it("appends discovered fields after sparse restored orders without changing existing profiles", () => {
    const api: LogExplorerApi = { search: vi.fn(), context: vi.fn(), fields: vi.fn(), fieldValues: vi.fn() };
    const { result, rerender } = renderHook(({ fields }: { fields: string[] }) => useWorkspaceController({
      api, query: "*", timeRange: { type: "relative", duration: "15m" }, snapshot: null, execution: null,
      availableFields: fields, initialFields: ["_time", "_msg", "selected"], refreshSeconds: 0,
    }), { initialProps: { fields: [] as string[] } });
    const restored = { ...result.current.workspace, fieldProfiles: result.current.workspace.fieldProfiles.map(
      (profile, index) => ({ ...profile, order: [0, 1, 3][index] }),
    ) };
    act(() => result.current.dispatch({ type: "replace", workspace: restored }));
    rerender({ fields: ["first", "second"] });
    expect(result.current.workspace.fieldProfiles.slice(0, 3)).toEqual(restored.fieldProfiles);
    expect(result.current.workspace.fieldProfiles.map(({ order }) => order)).toEqual([0, 1, 3, 4, 5]);
    rerender({ fields: ["second", "third", "first"] });
    expect(result.current.workspace.fieldProfiles.map(({ order }) => order)).toEqual([0, 1, 3, 4, 5, 6]);
    expect(result.current.workspace.fieldProfiles.map(({ fieldName }) => fieldName)).toEqual(["_time", "_msg", "selected", "first", "second", "third"]);
  });

  it("discovers numeric string capability after fields arrive while preserving configured profiles", () => {
    const api: LogExplorerApi = { search: vi.fn(), context: vi.fn(), fields: vi.fn(), fieldValues: vi.fn() };
    const { result, rerender } = renderHook(({ current }: { current: SearchSnapshot | null }) => useWorkspaceController({
      api, query: "*", timeRange: { type: "relative", duration: "15m" }, snapshot: current, execution: null,
      availableFields: ["elapsed_ms", "custom"], initialFields: ["_time", "_msg"], refreshSeconds: 0,
    }), { initialProps: { current: null as SearchSnapshot | null } });
    const configured = { ...result.current.workspace, fieldProfiles: result.current.workspace.fieldProfiles.map(
      (profile) => profile.fieldName === "custom" ? { ...profile, displayName: "Identifier", order: 8 } : profile,
    ) };
    act(() => result.current.dispatch({ type: "replace", workspace: configured }));
    const logs = [{ elapsed_ms: "1", custom: "1" }, { elapsed_ms: "bad" }, { elapsed_ms: "3.5" }, { elapsed_ms: "" }];
    rerender({ current: { ...snapshot, logs } });
    const numeric = result.current.workspace.fieldProfiles.find(({ fieldName }) => fieldName === "elapsed_ms");
    expect(numeric).toMatchObject({ observedKind: "float", usageKind: "float", order: 2 });
    expect(numeric?.allowedAggregators).toContain("percentile");
    expect(result.current.workspace.fieldProfiles.find(({ fieldName }) => fieldName === "custom"))
      .toEqual(configured.fieldProfiles.find(({ fieldName }) => fieldName === "custom"));
    expect(logs[0].elapsed_ms).toBe("1");
  });

  it("keeps nonfinite, padded and unsafe numeric strings out of automatic numeric profiles", () => {
    const api: LogExplorerApi = { search: vi.fn(), context: vi.fn(), fields: vi.fn(), fieldValues: vi.fn() };
    const { result } = renderHook(() => useWorkspaceController({
      api, query: "*", timeRange: { type: "relative", duration: "15m" }, execution: null,
      snapshot: { ...snapshot, logs: [{ _msg: "123", padded: "001", infinite: "1e999", unsafe: "9007199254740993", exponent: "1.5e2" }] },
      availableFields: [], initialFields: ["_time", "_msg"], refreshSeconds: 0,
    }));
    for (const name of ["_msg", "padded", "infinite", "unsafe"]) {
      expect(result.current.workspace.fieldProfiles.find(({ fieldName }) => fieldName === name)?.usageKind).toBe("string");
    }
    expect(result.current.workspace.fieldProfiles.find(({ fieldName }) => fieldName === "exponent")?.usageKind).toBe("integer");
  });

  it("applies multiple configured drafts against the latest widget layout", () => {
    const api: LogExplorerApi = { search: vi.fn(), context: vi.fn(), fields: vi.fn(), fieldValues: vi.fn() };
    const { result } = renderHook(() => useWorkspaceController({
      api, query: "*", timeRange: { type: "relative", duration: "15m" }, execution: null,
      snapshot: null, availableFields: [], initialFields: ["_time", "_msg"], refreshSeconds: 0,
    }));
    const first = createPreset("single_metric", { id: "first", fields: result.current.workspace.fieldProfiles });
    const second = { ...first, id: "second", title: "Configured title" };
    act(() => {
      result.current.addWidget(first);
      result.current.addWidget(second);
    });
    expect(result.current.workspace.widgets.map(({ id }) => id)).toEqual(["second", "first", "message-count", "message-table"]);
    expect(result.current.workspace.widgets.map(({ layout }) => layout.y)).toEqual([0, 2, 4, 7]);
    expect(result.current.workspace.widgets[0]?.title).toBe("Configured title");
  });

  it("inserts a string-safe preset above existing widgets and clears an old error", () => {
    const api: LogExplorerApi = { search: vi.fn(), context: vi.fn(), fields: vi.fn(), fieldValues: vi.fn() };
    const stringSnapshot = { ...snapshot, logs: [{ ...snapshot.logs[0], elapsed_ms: "unavailable" }] };
    const { result } = renderHook(() => useWorkspaceController({
      api, query: "service:api", timeRange: { type: "relative", duration: "15m" },
      execution: null, snapshot: stringSnapshot, availableFields: ["elapsed_ms"], initialFields: ["_time", "_msg"],
      refreshSeconds: 0,
    }));

    act(() => result.current.addPreset("missing" as WidgetPresetKind));
    expect(result.current.persistenceStatus).toContain("Unknown widget preset");
    act(() => result.current.addPreset("single_metric"));

    expect(result.current.persistenceStatus).toBeNull();
    expect(result.current.workspace.widgets[0]?.title).toBe("Одна метрика");
    expect(result.current.workspace.widgets.map(({ layout }) => layout.y)).toEqual([0, 2, 5]);
  });
});

it("uses initial columns only at creation and preserves hidden columns after restore and discovery", () => {
  const api: LogExplorerApi = { search: vi.fn(), context: vi.fn(), fields: vi.fn(), fieldValues: vi.fn() };
  const { result, rerender } = renderHook(({ fields }: { fields: string[] }) => useWorkspaceController({
    api, query: "*", timeRange: { type: "relative", duration: "15m" }, snapshot: null, execution: null,
    availableFields: fields, initialFields: ["_time", "_msg", "service"], refreshSeconds: 0,
  }), { initialProps: { fields: [] as string[] } });
  const table = result.current.workspace.widgets.find((widget) => widget.kind === "message_table")!;
  expect(table).toMatchObject({ columns: ["_time", "service"] });
  if (table.kind !== "message_table") throw new Error("table expected");
  act(() => result.current.dispatch({ type: "edit", widget: { ...table, columns: ["service"] } }));
  rerender({ fields: ["_time", "service", "new_field"] });
  expect(result.current.workspace.widgets.find((widget) => widget.id === table.id)).toMatchObject({ columns: ["service"] });
  const restored = { ...result.current.workspace, widgets: [{ ...table, columns: [], showMessageInNewRow: true }] };
  act(() => result.current.dispatch({ type: "replace", workspace: restored }));
  rerender({ fields: ["_time", "service", "another_field"] });
  expect(result.current.workspace.widgets[0]).toMatchObject({ columns: [], showMessageInNewRow: true });
});
