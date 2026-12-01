import { describe, expect, it } from "vitest";

import { createTableTransfer, decodeTableTransfer, encodeTableTransfer, eventWindow, readSessionTableTransfer } from "./tableTransfer";
import type { SearchWorkspace, MessageTableWidgetSpec } from "../workspace/model";
import type { SearchExecution } from "./execution";

const table: MessageTableWidgetSpec = {
  id: "source-table", kind: "message_table", title: "Source",
  layout: { x: 2, y: 4, w: 8, h: 6 }, query: { filterClause: "", limit: 500 },
  columns: ["_time", "_msg"], columnWidths: { _time: 230, _msg: 400 },
  showMessageInNewRow: false, sortField: "_time", sortDirection: "ascending",
};
const source: SearchWorkspace = {
  schemaVersion: 1, workspaceId: "original", title: "Workspace", sourceId: "victorialogs",
  query: "draft", timeRange: { preset: "15m", startIso: null, endIso: null }, refreshPolicy: "5s",
  widgets: [table, { ...table, id: "other" }],
  fieldProfiles: ["_time", "_msg"].map((fieldName, order) => ({
    fieldName, order, displayName: fieldName, observedKind: "string", usageKind: "string",
    visible: true, formatterHint: null, unit: null, allowedAggregators: ["count"],
  })),
};
const range = { type: "absolute" as const, start: "2026-09-05T09:59:55Z", end: "2026-09-05T10:00:05Z" };
const execution: SearchExecution = {
  generation: 1, request: { query: "service:api", time_range: { type: "relative", duration: "15m" }, limit: 500 }, timeRange: range,
  snapshot: { request_id: "x", source_id: "victorialogs", resolved_time_range: range, logs: [{ _msg: "not-in-link" }], hits: { values: [], timestamps: [], total: 0 }, warnings: [], timings_ms: { total: 0, logs: 0, hits: 0 } },
};

describe("table transfer", () => {
  it("inherits executed streams for context and explicitly clears them for drilldown", () => {
    const executed = { ...execution, request: { ...execution.request, stream_ids: ["api"], stream_revision: "rev" } };
    expect(createTableTransfer({ ...source, streamIds: ["draft"] }, table, executed, "*", range).workspace).toMatchObject({ streamIds: ["api"], streamRevision: "rev" });
    expect(createTableTransfer(source, table, executed, "level:error", range, { streamIds: [], streamRevision: undefined }).workspace.streamIds).toEqual([]);
  });
  it("round-trips only the source table with widths and executed criteria", () => {
    const transfer = createTableTransfer(source, table, execution, execution.request.query, range);
    const link = encodeTableTransfer(transfer);
    const decoded = decodeTableTransfer(link);
    expect(decoded).toEqual({ status: "ready", transfer: { ...transfer, workspace: { ...transfer.workspace, widgets: transfer.workspace.widgets.map((widget) => widget.kind === "message_table" ? { ...widget, columns: widget.columns.filter((field) => field !== "_msg") } : widget) } } });
    expect(transfer.workspace.widgets).toEqual([{ ...table, layout: { ...table.layout, x: 0, y: 0 } }]);
    expect(transfer.workspace.query).toBe("service:api");
    expect(transfer.workspace.refreshPolicy).toBe("manual");
    expect(link).not.toContain("not-in-link");
    expect(source.widgets).toHaveLength(2);
  });

  it("preserves the explicit message column through links and authenticated sessions", () => {
    const selected = { ...table, columns: ["_msg", "_time"], messageColumnSelected: true };
    const transfer = createTableTransfer(source, selected, execution, execution.request.query, range);
    const fragment = encodeTableTransfer(transfer);
    const serialized = JSON.parse(JSON.stringify(transfer));
    expect(decodeTableTransfer(fragment)).toEqual({ status: "ready", transfer: serialized });
    const id = "00000000-0000-0000-0000-000000000001";
    sessionStorage.setItem(`vui:table:${id}`, JSON.stringify({ sessionId: "session", fragment }));
    expect(readSessionTableTransfer(`#table-session=${id}`, "session")).toEqual({ status: "ready", transfer: serialized });
    sessionStorage.removeItem(`vui:table:${id}`);
  });

  it("rejects malformed, oversized and runtime-bearing transfers", () => {
    expect(decodeTableTransfer("#v=1&q=legacy")).toEqual({ status: "none" });
    expect(decodeTableTransfer("#v=2&table={}").status).toBe("invalid");
    const transfer = createTableTransfer(source, table, execution, "x".repeat(17000), range);
    expect(() => encodeTableTransfer(transfer)).toThrow("слишком велики");
    const unsafe = { ...transfer, workspace: { ...transfer.workspace, events: execution.snapshot.logs } };
    expect(() => encodeTableTransfer(unsafe)).toThrow();
  });

  it("preserves fractional timestamp precision across date and timezone boundaries", () => {
    expect(eventWindow("2026-09-05T00:00:02.123456789+04:00")).toEqual({
      type: "absolute", start: "2026-09-04T19:59:57.123456789Z", end: "2026-09-04T20:00:07.123456789Z",
    });
    expect(eventWindow("2026-09-05T10:00:00Z")).toEqual({ type: "absolute", start: "2026-09-05T09:59:55.000Z", end: "2026-09-05T10:00:05.000Z" });
    expect(eventWindow("invalid")).toBeNull();
    expect(eventWindow(undefined)).toBeNull();
  });
});
