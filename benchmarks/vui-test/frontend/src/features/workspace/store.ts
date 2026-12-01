import {
  assertValidWorkspace,
  type MessageTableWidgetSpec,
  type SearchWorkspace,
  WorkspaceValidationError,
} from "./model";

export const WORKSPACE_STORAGE_KEY = "vui.search-workspaces";
const STORAGE_SCHEMA_VERSION = 1;

interface StoredWorkspaces {
  readonly schemaVersion: typeof STORAGE_SCHEMA_VERSION;
  readonly workspaces: readonly SearchWorkspace[];
}

export type WorkspaceStoreFailure = "corrupt" | "unsupported_schema" | "storage_error";

export type WorkspaceLoadResult =
  | { readonly status: "loaded"; readonly workspace: SearchWorkspace }
  | { readonly status: "not_found" }
  | { readonly status: "invalid"; readonly reason: WorkspaceStoreFailure };

export type WorkspaceSaveResult =
  | { readonly status: "saved" }
  | { readonly status: "invalid"; readonly reason: WorkspaceStoreFailure };

export function saveWorkspace(
  workspace: SearchWorkspace,
  storage: Storage = window.localStorage,
): WorkspaceSaveResult {
  try {
    assertValidWorkspace(workspace);
    const current = readCollection(storage);
    if (current.status === "invalid") return current;
    const workspaces = current.workspaces.filter((item) => item.workspaceId !== workspace.workspaceId);
    const payload: StoredWorkspaces = {
      schemaVersion: STORAGE_SCHEMA_VERSION,
      workspaces: [...workspaces, workspace],
    };
    storage.setItem(WORKSPACE_STORAGE_KEY, JSON.stringify(payload));
    return { status: "saved" };
  } catch (error) {
    return { status: "invalid", reason: failureReason(error) };
  }
}

export function loadWorkspace(
  workspaceId: string,
  storage: Storage = window.localStorage,
): WorkspaceLoadResult {
  const collection = readCollection(storage);
  if (collection.status === "invalid") return collection;
  const workspace = collection.workspaces.find((item) => item.workspaceId === workspaceId);
  return workspace ? { status: "loaded", workspace } : { status: "not_found" };
}

export function listSavedWorkspaces(storage: Storage = window.localStorage) {
  const collection = readCollection(storage);
  if (collection.status === "invalid") return collection;
  return {
    status: "loaded" as const,
    workspaces: collection.workspaces.map(({ workspaceId, title }) => ({ workspaceId, title })),
  };
}

type CollectionResult =
  | { readonly status: "loaded"; readonly workspaces: readonly SearchWorkspace[] }
  | { readonly status: "invalid"; readonly reason: WorkspaceStoreFailure };

function readCollection(storage: Storage): CollectionResult {
  try {
    const raw = storage.getItem(WORKSPACE_STORAGE_KEY);
    if (raw === null) return { status: "loaded", workspaces: [] };
    return decodeCollection(JSON.parse(raw));
  } catch (error) {
    return { status: "invalid", reason: failureReason(error) };
  }
}

function decodeCollection(value: unknown): CollectionResult {
  if (!isRecord(value) || typeof value.schemaVersion !== "number") {
    return { status: "invalid", reason: "corrupt" };
  }
  if (value.schemaVersion !== STORAGE_SCHEMA_VERSION) {
    return { status: "invalid", reason: "unsupported_schema" };
  }
  if (!Array.isArray(value.workspaces) || Object.keys(value).some((key) => !["schemaVersion", "workspaces"].includes(key))) {
    return { status: "invalid", reason: "corrupt" };
  }
  if (value.workspaces.some(hasUnsupportedWorkspaceSchema)) {
    return { status: "invalid", reason: "unsupported_schema" };
  }
  value.workspaces.forEach(assertValidWorkspace);
  return { status: "loaded", workspaces: value.workspaces.map(normalizeTableColumns) };
}

function hasUnsupportedWorkspaceSchema(value: unknown) {
  return isRecord(value)
    && typeof value.schemaVersion === "number"
    && value.schemaVersion !== STORAGE_SCHEMA_VERSION;
}

function failureReason(error: unknown): WorkspaceStoreFailure {
  return error instanceof WorkspaceValidationError || error instanceof SyntaxError
    ? "corrupt"
    : "storage_error";
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function normalizeMessageTableColumns(widget: MessageTableWidgetSpec): MessageTableWidgetSpec {
  if (widget.messageColumnSelected) return widget;
  if (widget.messageColumnSelected === undefined && !widget.columns.includes("_msg")) return widget;
  const columns = widget.columns.filter((field) => field !== "_msg");
  const normalized = { ...widget, columns: columns.length || widget.showMessageInNewRow ? columns : ["_time"] };
  delete normalized.messageColumnSelected;
  return normalized;
}

export function normalizeTableColumns(workspace: SearchWorkspace): SearchWorkspace {
  return { ...workspace, widgets: workspace.widgets.map((widget) =>
    widget.kind === "message_table" ? normalizeMessageTableColumns(widget) : widget) };
}
