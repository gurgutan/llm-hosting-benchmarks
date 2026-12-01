import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

import type { LogExplorerApi, SearchSnapshot } from "../../shared/api/client";
import { resolveAutoAggregation, resolveAutoInterval } from "./autoInterval";
import { useWorkspaceController } from "./controller";
import { WidgetEditor } from "./editor";
import type { SearchWorkspace, WidgetSpec } from "./model";
import { loadWorkspace, saveWorkspace } from "./store";

const timeRange = { start: "2026-09-07T00:00:00Z", end: "2026-09-07T01:00:00Z" };
const snapshot: SearchSnapshot = {
  request_id: "fixture", source_id: "victorialogs", resolved_time_range: timeRange,
  logs: [{ _time: "2026-09-07T00:30:00Z", duration: 42 }],
  hits: { timestamps: [], values: [], total: 0 }, warnings: [], timings_ms: { total: 1, logs: 1, hits: 1 },
};
const legacyWidget: Extract<WidgetSpec, { kind: "aggregation" }> = {
  id: "legacy-p95", kind: "aggregation", title: "My old latency", layout: { x: 0, y: 0, w: 6, h: 3 },
  query: { filterClause: "", limit: null }, visualization: { kind: "line", unit: "ms" },
  data: { groupings: [{ id: "time", kind: "time", fieldName: "_time", interval: "1m" }],
    metrics: [{ id: "p95", aggregator: "percentile", fieldName: "duration", percentile: .95, displayName: null }], sort: [], rowLimit: null },
};
const workspace: SearchWorkspace = {
  schemaVersion: 1, workspaceId: "compatibility", title: "Compatibility fixture", sourceId: "victorialogs",
  query: "*", timeRange: { preset: "1h", startIso: null, endIso: null }, refreshPolicy: "manual",
  fieldProfiles: [
    { fieldName: "_time", displayName: "Время", observedKind: "timestamp", usageKind: "timestamp", formatterHint: null, unit: null, visible: true, order: 0, allowedAggregators: ["count"] },
    { fieldName: "duration", displayName: "duration", observedKind: "float", usageKind: "float", formatterHint: null, unit: "ms", visible: true, order: 1, allowedAggregators: ["count", "percentile"] },
  ], widgets: [legacyWidget],
};

const values = new Map<string, string>();
const storage: Storage = {
  get length() { return values.size; }, clear: () => values.clear(),
  getItem: (key) => values.get(key) ?? null, key: (index) => [...values.keys()][index] ?? null,
  removeItem: (key) => { values.delete(key); }, setItem: (key, value) => { values.set(key, value); },
};

afterEach(() => { cleanup(); storage.clear(); });

it("keeps legacy percentiles unexecuted until editor Apply and projects explicit false", async () => {
  const aggregate = vi.fn().mockResolvedValue({ request_id: "aggregate", source_id: "victorialogs", resolved_time_range: timeRange,
    results: [{ status: "ready", widget_id: legacyWidget.id, rows: [{ values: { p95: 42 } }], truncated: false }] });
  const api: LogExplorerApi = { search: vi.fn(), context: vi.fn(), fields: vi.fn(), fieldValues: vi.fn(), aggregate };
  const { result } = renderHook(() => useWorkspaceController({
    api, initialWorkspace: workspace, query: "*", timeRange: { type: "relative", duration: "1h" },
    execution: { generation: 1, request: { query: "*", time_range: { type: "relative", duration: "1h" }, limit: 200 }, snapshot,
      timeRange: { type: "absolute", ...timeRange } }, snapshot, availableFields: [], initialFields: [], refreshSeconds: 0,
  }));
  await act(async () => {});
  expect(aggregate).not.toHaveBeenCalled();
  render(<WidgetEditor widget={legacyWidget} fields={workspace.fieldProfiles} baseQuery="*" onCancel={vi.fn()}
    onPreview={result.current.preview} onApply={(widget) => result.current.dispatch({ type: "edit", widget })} />);
  expect(screen.getByRole("status").textContent).toContain("Фильтрация перцентиля изменена");
  fireEvent.click(screen.getByRole("checkbox", { name: "Исключать пустые значения" }));
  expect(aggregate).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Применить" }));
  await waitFor(() => expect(aggregate).toHaveBeenCalledTimes(1));
  expect(aggregate.mock.calls[0][0].widgets).toMatchObject([{ widget_id: "legacy-p95", data: {
    metrics: [{ exclude_empty: false }], groupings: [{ interval: "1m" }],
  } }]);
  expect(result.current.workspace.widgets[0]).toMatchObject({ title: "My old latency", data: { metrics: [{ excludeEmpty: false }] } });
});

it.each(["auto", "custom"] as const)("round-trips %s titles, auto intervals and both empty-value policies", (titleMode) => {
  const saved: SearchWorkspace = { ...workspace, widgets: [{ ...legacyWidget, titleMode,
    data: { ...legacyWidget.data, groupings: [{ ...legacyWidget.data.groupings[0], interval: "auto" }],
      metrics: [false, true].map((excludeEmpty, index) => ({ ...legacyWidget.data.metrics[0], id: `p${index}`, excludeEmpty })) } }] };
  expect(saveWorkspace(saved, storage)).toEqual({ status: "saved" });
  expect(loadWorkspace(saved.workspaceId, storage)).toEqual({ status: "loaded", workspace: saved });
});

it("retains old titles, fixed intervals and unspecified percentile policy on load", () => {
  expect(saveWorkspace(workspace, storage)).toEqual({ status: "saved" });
  expect(loadWorkspace(workspace.workspaceId, storage)).toEqual({ status: "loaded", workspace });
});

it("resolves short and long ranges with rounded steps while preserving manual intervals", () => {
  const short = { ...timeRange, end: "2026-09-07T00:01:00Z" };
  const long = { ...timeRange, end: "2026-10-07T00:00:00Z" };
  expect(resolveAutoInterval(short)).toBe("1s");
  expect(resolveAutoInterval(timeRange)).toBe("1m");
  expect(resolveAutoInterval(long)).toBe("12h");
  const automatic = { ...legacyWidget.data, groupings: [{ ...legacyWidget.data.groupings[0], interval: "auto" }] };
  expect(resolveAutoAggregation(automatic, short).groupings[0].interval).toBe("1s");
  expect(resolveAutoAggregation(automatic, long).groupings[0].interval).toBe("12h");
  expect(automatic.groupings[0].interval).toBe("auto");
  expect(resolveAutoAggregation(legacyWidget.data, long).groupings[0].interval).toBe("1m");
  expect(resolveAutoAggregation(automatic).groupings[0].interval).toBe("auto");
});
