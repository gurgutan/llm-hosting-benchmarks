import { describe, expect, it } from "vitest";

import type { SearchWorkspace } from "./model";
import {
  listSavedWorkspaces,
  loadWorkspace,
  saveWorkspace,
  WORKSPACE_STORAGE_KEY,
} from "./store";

describe("workspace browser storage", () => {
  it("round-trips multiple named workspaces and replaces by id", () => {
    const storage = new MemoryStorage();
    expect(saveWorkspace(workspace("one", "First"), storage)).toEqual({ status: "saved" });
    expect(saveWorkspace(workspace("two", "Second"), storage)).toEqual({ status: "saved" });
    expect(saveWorkspace(workspace("one", "Renamed"), storage)).toEqual({ status: "saved" });

    expect(listSavedWorkspaces(storage)).toEqual({
      status: "loaded",
      workspaces: [
        { workspaceId: "two", title: "Second" },
        { workspaceId: "one", title: "Renamed" },
      ],
    });
    expect(loadWorkspace("one", storage)).toEqual({
      status: "loaded",
      workspace: workspace("one", "Renamed"),
    });
    expect(loadWorkspace("missing", storage)).toEqual({ status: "not_found" });
  });

  it("does not persist results, events, or credentials", () => {
    const storage = new MemoryStorage();
    saveWorkspace(workspace("one", "First"), storage);
    const raw = storage.getItem(WORKSPACE_STORAGE_KEY) ?? "";

    expect(raw).not.toContain("results");
    expect(raw).not.toContain("events");
    expect(raw).not.toContain("credentials");
  });

  it("fails safely without overwriting corrupt storage", () => {
    const storage = new MemoryStorage();
    storage.setItem(WORKSPACE_STORAGE_KEY, "{not-json");

    expect(loadWorkspace("one", storage)).toEqual({ status: "invalid", reason: "corrupt" });
    expect(saveWorkspace(workspace("one", "First"), storage)).toEqual({
      status: "invalid", reason: "corrupt",
    });
    expect(storage.getItem(WORKSPACE_STORAGE_KEY)).toBe("{not-json");
  });

  it("fails safely without overwriting an unknown schema", () => {
    const storage = new MemoryStorage();
    const raw = JSON.stringify({ schemaVersion: 99, workspaces: [] });
    storage.setItem(WORKSPACE_STORAGE_KEY, raw);

    expect(loadWorkspace("one", storage)).toEqual({
      status: "invalid", reason: "unsupported_schema",
    });
    expect(saveWorkspace(workspace("one", "First"), storage)).toEqual({
      status: "invalid", reason: "unsupported_schema",
    });
    expect(storage.getItem(WORKSPACE_STORAGE_KEY)).toBe(raw);
  });

  it("reports an unknown nested workspace schema without overwriting it", () => {
    const storage = new MemoryStorage();
    const raw = JSON.stringify({
      schemaVersion: 1,
      workspaces: [{ ...workspace("old", "Old"), schemaVersion: 2 }],
    });
    storage.setItem(WORKSPACE_STORAGE_KEY, raw);

    expect(loadWorkspace("old", storage)).toEqual({
      status: "invalid", reason: "unsupported_schema",
    });
    expect(saveWorkspace(workspace("new", "New"), storage)).toEqual({
      status: "invalid", reason: "unsupported_schema",
    });
    expect(storage.getItem(WORKSPACE_STORAGE_KEY)).toBe(raw);
  });

  it("rejects extra runtime data instead of serializing it", () => {
    const storage = new MemoryStorage();
    const unsafe = { ...workspace("one", "First"), events: [{ message: "secret" }] };

    expect(saveWorkspace(unsafe, storage)).toEqual({ status: "invalid", reason: "corrupt" });
    expect(storage.getItem(WORKSPACE_STORAGE_KEY)).toBeNull();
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

function workspace(workspaceId: string, title: string): SearchWorkspace {
  return {
    schemaVersion: 1,
    workspaceId,
    title,
    sourceId: "source-1",
    query: "service:api",
    timeRange: { preset: "15m", startIso: null, endIso: null },
    refreshPolicy: "manual",
    fieldProfiles: [{
      fieldName: "message", displayName: "Message", observedKind: "string",
      usageKind: "string", formatterHint: null, unit: null, visible: true, order: 0,
      allowedAggregators: ["count", "cardinality"],
    }],
    widgets: [{
      id: "table", kind: "message_table", title: "Messages",
      layout: { x: 0, y: 0, w: 8, h: 4 }, query: { filterClause: "", limit: 200 },
      columns: ["message"], showMessageInNewRow: false, sortField: "message",
      sortDirection: "descending",
    }],
  };
}

it("migrates legacy message columns without changing ordered fields or preview visibility", () => {
  const storage = new MemoryStorage();
  const saved = workspace("legacy", "Legacy");
  const table = saved.widgets[0];
  if (table.kind !== "message_table") throw new Error("table expected");
  const legacy = { ...saved, fieldProfiles: [...saved.fieldProfiles, { ...saved.fieldProfiles[0], fieldName: "_msg", order: 1 }], widgets: [{ ...table, columns: ["message", "_msg"] }] };
  storage.setItem(WORKSPACE_STORAGE_KEY, JSON.stringify({ schemaVersion: 1, workspaces: [legacy] }));
  const result = loadWorkspace("legacy", storage);
  expect(result.status).toBe("loaded");
  if (result.status !== "loaded") throw new Error("load expected");
  expect(result.workspace.widgets[0]).toMatchObject({ columns: ["message"], showMessageInNewRow: false });
});

it("round-trips an explicitly selected message column and its width", () => {
  const storage = new MemoryStorage();
  const saved = workspace("selected", "Selected");
  const table = saved.widgets[0];
  if (table.kind !== "message_table") throw new Error("table expected");
  const configured: SearchWorkspace = {
    ...saved,
    fieldProfiles: [...saved.fieldProfiles, { ...saved.fieldProfiles[0], fieldName: "_msg", order: 1 }],
    widgets: [{ ...table, columns: ["_msg", "message"], messageColumnSelected: true, columnWidths: { _msg: 240 } }],
  };
  expect(saveWorkspace(configured, storage)).toEqual({ status: "saved" });
  expect(loadWorkspace("selected", storage)).toEqual({ status: "loaded", workspace: configured });
});

it("normalizes a false message selection like legacy data without keeping the marker", () => {
  const storage = new MemoryStorage();
  const saved = workspace("legacy-false", "Legacy");
  const table = saved.widgets[0];
  if (table.kind !== "message_table") throw new Error("table expected");
  const legacy = { ...saved, fieldProfiles: [...saved.fieldProfiles, { ...saved.fieldProfiles[0], fieldName: "_msg", order: 1 }], widgets: [{ ...table, columns: ["_msg", "message"], messageColumnSelected: false }] };
  storage.setItem(WORKSPACE_STORAGE_KEY, JSON.stringify({ schemaVersion: 1, workspaces: [legacy] }));
  const result = loadWorkspace("legacy-false", storage);
  expect(result.status).toBe("loaded");
  if (result.status !== "loaded") throw new Error("load expected");
  expect(result.workspace.widgets[0]).toMatchObject({ columns: ["message"] });
  expect(result.workspace.widgets[0]).not.toHaveProperty("messageColumnSelected");
});
