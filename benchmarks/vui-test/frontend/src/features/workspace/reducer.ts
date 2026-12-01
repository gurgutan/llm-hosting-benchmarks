import {
  assertValidWidget,
  assertValidWorkspace,
  type SearchWorkspace,
  type WidgetLayout,
  type WidgetSpec,
} from "./model";

export type WorkspaceAction =
  | { readonly type: "prepend"; readonly widget: WidgetSpec }
  | { readonly type: "add"; readonly widget: WidgetSpec }
  | { readonly type: "edit"; readonly widget: WidgetSpec }
  | { readonly type: "delete"; readonly widgetId: string }
  | { readonly type: "duplicate"; readonly widgetId: string; readonly newWidgetId: string }
  | { readonly type: "move"; readonly widgetId: string; readonly x: number; readonly y: number }
  | { readonly type: "resize"; readonly widgetId: string; readonly w: number; readonly h: number }
  | { readonly type: "replace"; readonly workspace: SearchWorkspace };

export function workspaceReducer(state: SearchWorkspace, action: WorkspaceAction): SearchWorkspace {
  if (action.type === "replace") {
    assertValidWorkspace(action.workspace);
    return action.workspace;
  }
  if (action.type === "prepend") return prependWidget(state, action.widget);
  if (action.type === "add") return addWidget(state, action.widget);
  if (action.type === "edit") return editWidget(state, action.widget);
  if (action.type === "delete") return deleteWidget(state, action.widgetId);
  if (action.type === "duplicate") return duplicateWidget(state, action.widgetId, action.newWidgetId);
  if (action.type === "move") return moveWidget(state, action.widgetId, action.x, action.y);
  return resizeWidget(state, action.widgetId, action.w, action.h);
}

function prependWidget(state: SearchWorkspace, widget: WidgetSpec) {
  assertValidWidget(widget, state.fieldProfiles);
  if (hasWidget(state, widget.id)) return state;
  const widgets = [
    { ...widget, layout: { ...widget.layout, x: 0, y: 0 } },
    ...state.widgets.map((item) => ({ ...item, layout: { ...item.layout, y: item.layout.y + widget.layout.h } })),
  ];
  return checked({ ...state, widgets });
}

function addWidget(state: SearchWorkspace, widget: WidgetSpec) {
  assertValidWidget(widget, state.fieldProfiles);
  if (hasWidget(state, widget.id)) return state;
  return checked({ ...state, widgets: [...state.widgets, widget] });
}

function editWidget(state: SearchWorkspace, widget: WidgetSpec) {
  assertValidWidget(widget, state.fieldProfiles);
  if (!hasWidget(state, widget.id)) return state;
  return checked({
    ...state,
    widgets: state.widgets.map((current) => current.id === widget.id ? widget : current),
  });
}

function deleteWidget(state: SearchWorkspace, widgetId: string) {
  if (!hasWidget(state, widgetId)) return state;
  const remaining = state.widgets.filter((widget) => widget.id !== widgetId);
  return checked({ ...state, widgets: compactWidgets(remaining) });
}

function duplicateWidget(state: SearchWorkspace, widgetId: string, newWidgetId: string) {
  if (hasWidget(state, newWidgetId)) return state;
  const source = state.widgets.find((widget) => widget.id === widgetId);
  if (!source) return state;
  const duplicate = { ...source, id: newWidgetId, layout: { ...source.layout } };
  assertValidWidget(duplicate, state.fieldProfiles);
  return checked({ ...state, widgets: [...state.widgets, duplicate] });
}

function resizeWidget(state: SearchWorkspace, widgetId: string, w: number, h: number) {
  const source = state.widgets.find((widget) => widget.id === widgetId);
  if (!source) return state;
  const resized = { ...source, layout: { ...source.layout, w, h } };
  assertValidWidget(resized, state.fieldProfiles);
  return checked({ ...state, widgets: reflowAfterResize(state.widgets, resized) });
}

function moveWidget(state: SearchWorkspace, widgetId: string, x: number, y: number) {
  const source = state.widgets.find((widget) => widget.id === widgetId);
  if (!source) return state;
  const moved = { ...source, layout: { ...source.layout, x, y } };
  const remaining = state.widgets.filter((widget) => widget.id !== widgetId)
    .sort((left, right) => left.layout.y - right.layout.y || left.layout.x - right.layout.x);
  const index = moveInsertIndex(remaining, moved, source);
  const ordered = [...remaining.slice(0, index), moved, ...remaining.slice(index)];
  return checked({
    ...state,
    widgets: compactInOrder(ordered),
  });
}

function checked(workspace: SearchWorkspace) {
  assertValidWorkspace(workspace);
  return workspace;
}

function hasWidget(workspace: SearchWorkspace, widgetId: string) {
  return workspace.widgets.some((widget) => widget.id === widgetId);
}

export function compactWidgets(widgets: readonly WidgetSpec[]) {
  const ordered = [...widgets].sort((left, right) => left.layout.y - right.layout.y || left.layout.x - right.layout.x);
  return compactInOrder(ordered);
}

function compactInOrder(widgets: readonly WidgetSpec[]) {
  return widgets.reduce<WidgetSpec[]>((placed, widget) => {
    let y = 0;
    while (placed.some((item) => overlaps(item.layout, { ...widget.layout, y }))) y += 1;
    placed.push({ ...widget, layout: { ...widget.layout, y } });
    return placed;
  }, []);
}

function reflowAfterResize(widgets: readonly WidgetSpec[], resized: WidgetSpec) {
  const ordered = widgets.map((widget) => widget.id === resized.id ? resized : widget)
    .sort((left, right) => left.layout.y - right.layout.y || left.layout.x - right.layout.x);
  const placed: WidgetSpec[] = [];
  const layouts = new Map<string, WidgetLayout>();
  for (const widget of ordered) {
    let y = widget.layout.y;
    while (placed.some((item) => overlaps(item.layout, { ...widget.layout, y }))) y += 1;
    const next = y === widget.layout.y ? widget : { ...widget, layout: { ...widget.layout, y } };
    placed.push(next);
    layouts.set(widget.id, next.layout);
  }
  return widgets.map((widget) => ({ ...widget, layout: layouts.get(widget.id)! }));
}

function moveInsertIndex(ordered: readonly WidgetSpec[], moved: WidgetSpec, source: WidgetSpec) {
  const colliders = ordered.map((widget, index) => overlaps(widget.layout, moved.layout) ? index : -1).filter((index) => index >= 0);
  if (moved.layout.y > source.layout.y && colliders.length) return colliders[colliders.length - 1] + 1;
  if (moved.layout.y < source.layout.y && colliders.length) return colliders[0];
  if (moved.layout.y > source.layout.y) return ordered.filter((widget) => widget.layout.y <= moved.layout.y).length;
  const index = ordered.findIndex((widget) => widget.layout.y >= moved.layout.y);
  return index === -1 ? ordered.length : index;
}

function overlaps(left: WidgetLayout, right: WidgetLayout) {
  const columnsOverlap = left.x < right.x + right.w && right.x < left.x + left.w;
  const rowsOverlap = left.y < right.y + right.h && right.y < left.y + left.h;
  return columnsOverlap && rowsOverlap;
}
