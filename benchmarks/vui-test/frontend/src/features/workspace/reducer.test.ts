import { describe, expect, it } from "vitest";

import { type SearchWorkspace, type WidgetSpec } from "./model";
import { workspaceReducer } from "./reducer";

describe("workspaceReducer", () => {
  it("adds, edits, duplicates, and deletes widgets immutably", () => {
    const initial = workspace();
    const added = workspaceReducer(initial, { type: "add", widget: widget("second") });
    const editedWidget = { ...added.widgets[1], title: "Edited" } as WidgetSpec;
    const edited = workspaceReducer(added, { type: "edit", widget: editedWidget });
    const duplicated = workspaceReducer(edited, {
      type: "duplicate", widgetId: "second", newWidgetId: "copy",
    });
    const deleted = workspaceReducer(duplicated, { type: "delete", widgetId: "second" });

    expect(initial.widgets).toHaveLength(1);
    expect(edited.widgets[1].title).toBe("Edited");
    expect(duplicated.widgets.map(({ id }) => id)).toEqual(["first", "second", "copy"]);
    expect(deleted.widgets.map(({ id }) => id)).toEqual(["first", "copy"]);
  });

  it("moves into the nearest gap-free position without changing widget data", () => {
    const initial = workspace();
    const moved = workspaceReducer(initial, { type: "move", widgetId: "first", x: 3, y: 5 });
    const resized = workspaceReducer(moved, { type: "resize", widgetId: "first", w: 9, h: 6 });

    expect(resized.widgets[0].layout).toEqual({ x: 3, y: 0, w: 9, h: 6 });
    expect(resized.widgets[0].query).toBe(initial.widgets[0].query);
  });

  it("moves a lower widget below a vertically resized neighbor", () => {
    const top = widget("top", { x: 0, y: 0, w: 12, h: 3 });
    const bottom = widget("bottom", { x: 0, y: 3, w: 12, h: 4 });

    const resized = workspaceReducer({ ...workspace(), widgets: [top, bottom] }, {
      type: "resize", widgetId: "top", w: 12, h: 5,
    });

    expect(resized.widgets.map(({ id, layout }) => [id, layout])).toEqual([
      ["top", { x: 0, y: 0, w: 12, h: 5 }],
      ["bottom", { x: 0, y: 5, w: 12, h: 4 }],
    ]);
  });

  it("moves a side neighbor down when width expansion intersects it", () => {
    const left = widget("left", { x: 0, y: 0, w: 6, h: 3 });
    const right = widget("right", { x: 6, y: 0, w: 6, h: 3 });

    const resized = workspaceReducer({ ...workspace(), widgets: [left, right] }, {
      type: "resize", widgetId: "left", w: 8, h: 3,
    });

    expect(resized.widgets.map(({ id, layout }) => [id, layout])).toEqual([
      ["left", { x: 0, y: 0, w: 8, h: 3 }],
      ["right", { x: 6, y: 3, w: 6, h: 3 }],
    ]);
  });

  it("resolves cascading resize collisions without changing neighbor dimensions", () => {
    const top = widget("top", { x: 0, y: 0, w: 12, h: 2 });
    const middle = widget("middle", { x: 0, y: 2, w: 12, h: 3 });
    const bottom = widget("bottom", { x: 0, y: 5, w: 12, h: 2 });

    const resized = workspaceReducer({ ...workspace(), widgets: [top, middle, bottom] }, {
      type: "resize", widgetId: "top", w: 12, h: 4,
    });

    expect(resized.widgets.map(({ id, layout }) => [id, layout])).toEqual([
      ["top", { x: 0, y: 0, w: 12, h: 4 }],
      ["middle", { x: 0, y: 4, w: 12, h: 3 }],
      ["bottom", { x: 0, y: 7, w: 12, h: 2 }],
    ]);
  });

  it("repairs a pre-existing collision while resizing either widget", () => {
    const top = widget("top", { x: 0, y: 0, w: 12, h: 5 });
    const bottom = widget("bottom", { x: 0, y: 3, w: 12, h: 4 });

    const repaired = workspaceReducer({ ...workspace(), widgets: [top, bottom] }, {
      type: "resize", widgetId: "bottom", w: 12, h: 5,
    });

    expect(repaired.widgets.map(({ id, layout }) => [id, layout])).toEqual([
      ["top", { x: 0, y: 0, w: 12, h: 5 }],
      ["bottom", { x: 0, y: 5, w: 12, h: 5 }],
    ]);
  });

  it("replaces the full workspace and ignores commands for missing ids", () => {
    const initial = workspace();
    const replacement = { ...workspace(), workspaceId: "replacement", title: "Replacement" };

    expect(workspaceReducer(initial, { type: "delete", widgetId: "missing" })).toBe(initial);
    expect(workspaceReducer(initial, { type: "replace", workspace: replacement })).toBe(replacement);
  });

  it("rejects invalid layout updates", () => {
    expect(() => workspaceReducer(workspace(), {
      type: "resize", widgetId: "first", w: 0, h: 2,
    })).toThrow("layout.w");
  });

  it("compacts the vertical stack after deleting a middle widget", () => {
    const first = widget("first", { x: 0, y: 0, w: 12, h: 3 });
    const middle = widget("middle", { x: 0, y: 3, w: 12, h: 2 });
    const last = widget("last", { x: 0, y: 5, w: 12, h: 4 });
    const initial = { ...workspace(), widgets: [first, middle, last] };

    const compacted = workspaceReducer(initial, { type: "delete", widgetId: "middle" });

    expect(compacted.widgets.map(({ id, layout }) => [id, layout.y])).toEqual([["first", 0], ["last", 3]]);
  });

  it("preserves side-by-side widgets while compacting", () => {
    const left = widget("left", { x: 0, y: 0, w: 6, h: 3 });
    const right = widget("right", { x: 6, y: 0, w: 6, h: 3 });
    const bottom = widget("bottom", { x: 0, y: 3, w: 12, h: 2 });
    const initial = { ...workspace(), widgets: [left, right, bottom] };

    const compacted = workspaceReducer(initial, { type: "delete", widgetId: "left" });

    expect(compacted.widgets.map(({ id, layout }) => [id, layout.y])).toEqual([["right", 0], ["bottom", 3]]);
  });

  it("reflows an occupied target while preserving each widget dimensions", () => {
    const count = widget("count", { x: 0, y: 0, w: 12, h: 3 });
    const messages = widget("messages", { x: 0, y: 3, w: 12, h: 6 });
    const initial = { ...workspace(), widgets: [count, messages] };

    const reflowed = workspaceReducer(initial, { type: "move", widgetId: "count", x: 0, y: 3 });

    expect(reflowed.widgets.map(({ id, layout }) => [id, layout])).toEqual([
      ["messages", { x: 0, y: 0, w: 12, h: 6 }],
      ["count", { x: 0, y: 6, w: 12, h: 3 }],
    ]);
    expect(initial.widgets.map(({ layout }) => layout)).toEqual([count.layout, messages.layout]);
  });

  it("inserts after a collider on the first downward grid step", () => {
    const count = widget("count", { x: 0, y: 0, w: 12, h: 3 });
    const messages = widget("messages", { x: 0, y: 3, w: 12, h: 6 });
    const initial = { ...workspace(), widgets: [count, messages] };

    const reflowed = workspaceReducer(initial, { type: "move", widgetId: "count", x: 0, y: 1 });

    expect(reflowed.widgets.map(({ id, layout }) => [id, layout.y])).toEqual([["messages", 0], ["count", 6]]);
  });

  it("packs a move across multiple occupied slots without overlap or gaps", () => {
    const source = widget("source", { x: 0, y: 0, w: 12, h: 3 });
    const left = widget("left", { x: 0, y: 3, w: 6, h: 3 });
    const right = widget("right", { x: 6, y: 3, w: 6, h: 3 });
    const initial = { ...workspace(), widgets: [source, left, right] };

    const reflowed = workspaceReducer(initial, { type: "move", widgetId: "source", x: 0, y: 3 });

    expect(reflowed.widgets.map(({ id, layout }) => [id, layout])).toEqual([
      ["left", { x: 0, y: 0, w: 6, h: 3 }],
      ["right", { x: 6, y: 0, w: 6, h: 3 }],
      ["source", { x: 0, y: 3, w: 12, h: 3 }],
    ]);
  });
});

function workspace(): SearchWorkspace {
  return {
    schemaVersion: 1,
    workspaceId: "workspace-1",
    title: "Investigation",
    sourceId: "source-1",
    query: "",
    timeRange: { preset: "15m", startIso: null, endIso: null },
    refreshPolicy: "manual",
    fieldProfiles: [{
      fieldName: "message", displayName: "Message", observedKind: "string",
      usageKind: "string", formatterHint: null, unit: null, visible: true, order: 0,
      allowedAggregators: ["count", "cardinality"],
    }],
    widgets: [widget("first")],
  };
}

function widget(id: string, layout = { x: 0, y: 0, w: 6, h: 4 }): WidgetSpec {
  return {
    id,
    kind: "message_table",
    title: "Messages",
    layout,
    query: { filterClause: "", limit: 200 },
    columns: ["message"],
    showMessageInNewRow: false,
    sortField: "message",
    sortDirection: "descending",
  };
}
