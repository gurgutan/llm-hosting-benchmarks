import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

import type { LogExplorerApi, SearchSnapshot, TimeIntervalResolution } from "../../shared/api/client";
import { resolveExecutedAggregation } from "./autoInterval";
import { useWorkspaceController } from "./controller";
import { WidgetEditor } from "./editor";
import type { FieldProfile, SearchWorkspace, WidgetSpec } from "./model";
import { WorkspaceView } from "./view";

const range = { start: "2026-09-08T00:00:00Z", end: "2026-09-08T01:00:00Z" };
const snapshot: SearchSnapshot = {
  request_id: "fixture", source_id: "victorialogs", resolved_time_range: range,
  logs: [{ _time: range.start, _msg: "synthetic" }], hits: { timestamps: [], values: [], total: 0 },
  warnings: [], timings_ms: { total: 1, logs: 1, hits: 1 },
};
const fields: FieldProfile[] = [{ fieldName: "_time", displayName: "_time", observedKind: "timestamp", usageKind: "timestamp", formatterHint: null, unit: null, visible: true, order: 0, allowedAggregators: ["count"] }];
const widget: Extract<WidgetSpec, { kind: "aggregation" }> = {
  id: "budget", kind: "aggregation", title: "Budget chart", titleMode: "custom", layout: { x: 0, y: 0, w: 6, h: 4 },
  query: { filterClause: "", limit: null }, visualization: { kind: "line", unit: null },
  data: { groupings: [{ id: "time", kind: "time", fieldName: "_time", interval: "10s" }],
    metrics: [{ id: "count", aggregator: "count", fieldName: null, percentile: null, displayName: null }], sort: [], rowLimit: null },
};
const rows = [{ time: range.start, count: 2 }, { time: "2026-09-08T00:05:00Z", count: 3 }];
const resolution: TimeIntervalResolution = { grouping_id: "time", requested_interval: "10s", resolved_interval: "5m", resolution_reason: "bucket_budget", bucket_count: 12 };

afterEach(cleanup);

it.each(["10s", "auto"])("preview uses the server step and applies the original %s preference", async (requested) => {
  const draft = { ...widget, data: { ...widget.data, groupings: [{ ...widget.data.groupings[0], interval: requested }] } };
  const onPreview = vi.fn().mockResolvedValue({ status: "ready", rows, timeIntervals: [{ ...resolution, requested_interval: requested }] });
  const onApply = vi.fn();
  const original = structuredClone(draft);
  const { container } = render(<WidgetEditor widget={draft} baseQuery="*" fields={fields} executedTimeRange={range} onPreview={onPreview} onApply={onApply} onCancel={vi.fn()} />);
  fireEvent.click(screen.getByRole("button", { name: "Обновить предпросмотр" }));
  expect(await screen.findByText(/Фактический шаг времени: 5m/)).toBeTruthy();
  expect(onPreview.mock.calls[0][0].data.groupings[0].interval).toBe(requested);
  expect(screen.getByRole("button", { name: requested === "auto" ? "Авто" : requested }).getAttribute("aria-pressed")).toBe("true");
  expect(container.querySelector(".editor-query-details code")?.textContent).toContain("_time:5m");
  // A 5-minute gap is contiguous at the executed step; the old 10s would split it.
  expect(container.querySelectorAll("polyline")).toHaveLength(1);
  expect(container.querySelector("polyline")?.getAttribute("points")?.split(" ")).toHaveLength(2);
  fireEvent.click(screen.getByRole("button", { name: "Применить" }));
  expect(onApply.mock.calls[0][0].data.groupings[0].interval).toBe(requested);
  expect(draft).toEqual(original);
});

it("controller carries execution metadata through graph and preview without mutating workspace", async () => {
  const workspace: SearchWorkspace = {
    schemaVersion: 1, workspaceId: "bucket-test", title: "Budget workspace", sourceId: "victorialogs", query: "*",
    timeRange: { preset: "1h", startIso: null, endIso: null }, refreshPolicy: "manual", fieldProfiles: fields, widgets: [widget],
  };
  const aggregate = vi.fn().mockResolvedValue({ request_id: "aggregate", source_id: "victorialogs", resolved_time_range: range,
    results: [{ status: "ready", widget_id: widget.id, rows: rows.map((values) => ({ values })), truncated: false, time_intervals: [resolution] }],
  });
  const api: LogExplorerApi = { search: vi.fn(), fields: vi.fn(), fieldValues: vi.fn(), context: vi.fn(), aggregate };
  const { result } = renderHook(() => useWorkspaceController({
    api, initialWorkspace: workspace, query: "*", timeRange: { type: "relative", duration: "1h" }, snapshot,
    execution: { generation: 1, request: { query: "*", time_range: { type: "relative", duration: "1h" }, limit: 100 }, snapshot, timeRange: { type: "absolute", ...range } },
    availableFields: [], initialFields: ["_time"], refreshSeconds: 0,
  }));
  await waitFor(() => expect(result.current.results.budget?.timeIntervals).toEqual([resolution]));
  expect(aggregate.mock.calls[0][0].widgets[0].data.groupings[0].interval).toBe("10s");
  render(<WorkspaceView controller={result.current} snapshot={snapshot} contextLoading={false} onContext={vi.fn()} onShare={vi.fn()} onDrilldown={vi.fn()} />);
  expect(screen.getByText(/Фактический шаг времени: 5m/)).toBeTruthy();
  let preview;
  await act(async () => { preview = await result.current.preview(widget); });
  expect(preview).toMatchObject({ timeIntervals: [resolution] });
  expect(result.current.workspace.widgets[0]).toEqual(widget);
});

it("uses server resolution in the second grouping position and preserves legacy auto fallback", () => {
  const data = { ...widget.data, groupings: [{ id: "service", kind: "field" as const, fieldName: "service", interval: null }, ...widget.data.groupings] };
  expect(resolveExecutedAggregation(data, range, [resolution]).groupings).toMatchObject([{ interval: null }, { interval: "5m" }]);
  const automatic = { ...widget.data, groupings: [{ ...widget.data.groupings[0], interval: "auto" }] };
  expect(resolveExecutedAggregation(automatic, range).groupings[0].interval).toBe("1m");
  expect(automatic.groupings[0].interval).toBe("auto");
});
