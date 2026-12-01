import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { describePipeline, WidgetEditor } from "./editor";
import type { FieldProfile, SearchWorkspace, WidgetSpec } from "./model";
import { aggregateRenderers } from "./renderers";
import { loadWorkspace, saveWorkspace } from "./store";

const fields: FieldProfile[] = [{
  fieldName: "duration", displayName: "Duration", observedKind: "float", usageKind: "float",
  formatterHint: null, unit: null, visible: true, order: 0,
  allowedAggregators: ["count", "avg", "percentile"],
}];

function table(): Extract<WidgetSpec, { kind: "aggregation" }> {
  return {
    id: "table", kind: "aggregation", title: "Metrics", layout: { x: 0, y: 0, w: 6, h: 3 },
    query: { filterClause: "", limit: null },
    data: { groupings: [], metrics: [
      { id: "latency", aggregator: "percentile", fieldName: "duration", percentile: .95, displayName: null },
      { id: "requests", aggregator: "count", fieldName: null, percentile: null, displayName: null },
    ], sort: [{ targetId: "latency", direction: "descending" }], rowLimit: null },
    visualization: { kind: "data_table", unit: null },
  };
}

function editor(widget = table()) {
  const props = { widget, fields, baseQuery: "*", onApply: vi.fn(), onCancel: vi.fn(), onPreview: vi.fn() };
  render(<WidgetEditor {...props} />);
  return props;
}

function rename(index: number, value: string) {
  fireEvent.change(screen.getByLabelText(`Имя метрики ${index}`), { target: { value } });
}

afterEach(cleanup);

describe("REQ-27 metric column names", () => {
  it("applies independent names, restores them on reopen, and clears only the selected name", () => {
    const props = editor();
    rename(1, "Latency");
    rename(2, "Requests");
    fireEvent.click(screen.getByRole("button", { name: "Применить" }));
    const applied = props.onApply.mock.calls[0][0];
    expect(applied.data.metrics.map((metric: { displayName: string }) => metric.displayName)).toEqual(["Latency", "Requests"]);
    expect(applied.data.sort).toEqual(props.widget.data.sort);
    expect(describePipeline("*", applied)).toBe(describePipeline("*", props.widget));
    cleanup();
    const reopened = editor(applied);
    expect((screen.getByLabelText("Имя метрики 1") as HTMLInputElement).value).toBe("Latency");
    expect((screen.getByLabelText("Имя метрики 2") as HTMLInputElement).value).toBe("Requests");
    rename(1, "");
    fireEvent.click(screen.getByRole("button", { name: "Применить" }));
    expect(reopened.onApply.mock.calls[0][0].data.metrics.map((metric: { displayName: string | null }) => metric.displayName)).toEqual([null, "Requests"]);
  });

  it("cancels both edits without mutating the saved widget", () => {
    const props = editor();
    rename(1, "Discard first");
    rename(2, "Discard second");
    fireEvent.click(screen.getByRole("button", { name: "Отмена" }));
    expect(props.onCancel).toHaveBeenCalledOnce();
    expect(props.onApply).not.toHaveBeenCalled();
    expect(props.widget.data.metrics.map((metric) => metric.displayName)).toEqual([null, null]);
    cleanup();
    editor(props.widget);
    expect((screen.getByLabelText("Имя метрики 1") as HTMLInputElement).value).toBe("");
    expect((screen.getByLabelText("Имя метрики 2") as HTMLInputElement).value).toBe("");
  });

  it("retains explicitly entered generated-looking names when editing the metrics", () => {
    const props = editor();
    rename(1, "p95");
    rename(2, "Количество");
    fireEvent.change(screen.getByLabelText("Процентиль 1"), { target: { value: "99" } });
    fireEvent.change(screen.getByLabelText("Агрегатор 2"), { target: { value: "avg" } });
    fireEvent.change(screen.getByLabelText("Поле метрики 2"), { target: { value: "duration" } });
    fireEvent.click(screen.getByRole("button", { name: "Применить" }));
    expect(props.onApply.mock.calls[0][0].data.metrics).toMatchObject([
      { id: "latency", percentile: .99, displayName: "p95" },
      { id: "requests", aggregator: "avg", fieldName: "duration", displayName: "Количество" },
    ]);
  });

  it("keeps response order and values when metric labels duplicate a grouping label", () => {
    const widget = table();
    const aggregation = { ...widget.data,
      groupings: [{ id: "service", kind: "field" as const, fieldName: "service", interval: null }],
      metrics: widget.data.metrics.map((metric) => ({ ...metric, displayName: "service" })),
    };
    const rows = [{ requests: 42, service: "api", latency: 7 }];
    render(aggregateRenderers.data_table({ title: "Metrics", result: { status: "ready", rows }, aggregation }));
    expect(screen.getAllByRole("columnheader").map((header) => header.textContent)).toEqual(["service", "service", "service"]);
    expect(screen.getAllByRole("cell").map((cell) => cell.textContent)).toEqual(["42", "api", "7"]);
    expect(Object.keys(rows[0])).toEqual(["requests", "service", "latency"]);
  });

  it("renders automatic metric labels for unnamed columns", () => {
    render(aggregateRenderers.data_table({ title: "Metrics", result: { status: "ready", rows: [{ latency: 7, requests: 42 }] }, aggregation: table().data }));
    const labels = screen.getAllByRole("columnheader").map((header) => header.textContent);
    expect(labels).toEqual(["P95(duration)", "Количество"]);
  });

  it("round-trips custom column names through workspace storage", () => {
    const widget = table();
    const workspace: SearchWorkspace = {
      schemaVersion: 1, workspaceId: "named", title: "Named", sourceId: "source-1", query: "*",
      timeRange: { preset: "15m", startIso: null, endIso: null }, refreshPolicy: "manual", fieldProfiles: fields,
      widgets: [{ ...widget, data: { ...widget.data, metrics: widget.data.metrics.map((metric) => ({ ...metric, displayName: "service" })) } }],
    };
    const storage = new MemoryStorage();
    expect(saveWorkspace(workspace, storage)).toEqual({ status: "saved" });
    expect(loadWorkspace("named", storage)).toEqual({ status: "loaded", workspace });
  });
});

class MemoryStorage implements Storage {
  private readonly values = new Map<string, string>();
  get length() { return this.values.size; }
  clear() { this.values.clear(); }
  getItem(key: string) { return this.values.get(key) ?? null; }
  key(index: number) { return [...this.values.keys()][index] ?? null; }
  removeItem(key: string) { this.values.delete(key); }
  setItem(key: string, value: string) { this.values.set(key, value); }
}
