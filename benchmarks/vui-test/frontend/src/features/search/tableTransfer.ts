import { createIdentifier } from "../../shared/identifiers";
import { assertValidWorkspace, type MessageTableWidgetSpec, type SearchWorkspace } from "../workspace/model";
import { normalizeTableColumns } from "../workspace/store";
import type { SearchExecution } from "./execution";
import type { SearchUiState } from "./urlState";

const maxFragmentLength = 16_384;

export interface TableTransfer {
  readonly workspace: SearchWorkspace;
  readonly limit: number;
}

export type TransferResult = { readonly status: "none" }
  | { readonly status: "invalid"; readonly message: string }
  | { readonly status: "ready"; readonly transfer: TableTransfer };

export function eventWindow(value: unknown): SearchExecution["timeRange"] | null {
  if (typeof value !== "string") return null;
  const parts = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(\.\d{1,9})?(Z|[+-]\d{2}:\d{2})$/.exec(value);
  if (!parts) return null;
  const seconds = Date.parse(`${parts[1]}${parts[3]}`);
  if (!Number.isFinite(seconds)) return null;
  const offset = (delta: number) => new Date(seconds + delta).toISOString().replace(".000Z", `${parts[2] ?? ".000"}Z`);
  return { type: "absolute", start: offset(-5_000), end: offset(5_000) };
}

export function createTableTransfer(
  source: SearchWorkspace,
  table: MessageTableWidgetSpec,
  execution: SearchExecution,
  query: string,
  timeRange: SearchExecution["timeRange"],
  streams = { streamIds: execution.request.stream_ids ?? [], streamRevision: execution.request.stream_revision ?? undefined },
): TableTransfer {
  const fields = new Set(["_time", "_msg", ...table.columns, table.sortField]);
  return {
    limit: execution.request.limit ?? 200,
    workspace: {
      ...source, sourceId: execution.request.source_id ?? execution.snapshot.source_id, workspaceId: `table-${createIdentifier()}`, title: table.title, query,
      ...streams,
      timeRange: { preset: null, startIso: timeRange.start, endIso: timeRange.end }, refreshPolicy: "manual",
      fieldProfiles: source.fieldProfiles.filter(({ fieldName }) => fields.has(fieldName)),
      widgets: [{ ...table, layout: { ...table.layout, x: 0, y: 0 } }],
    },
  };
}

export function encodeTableTransfer(transfer: TableTransfer): string {
  validateTransfer(transfer);
  const fragment = `#${new URLSearchParams({ v: "2", table: JSON.stringify(transfer) })}`;
  if (fragment.length > maxFragmentLength) throw new Error("Настройки таблицы слишком велики для ссылки. Сократите число колонок или длину запроса.");
  return fragment;
}

export function decodeTableTransfer(fragment: string): TransferResult {
  const params = new URLSearchParams(fragment.replace(/^#/, ""));
  if (params.get("v") !== "2") return { status: "none" };
  try {
    if (fragment.length > maxFragmentLength) throw new Error("oversized");
    const transfer: unknown = JSON.parse(params.get("table") ?? "null");
    validateTransfer(transfer);
    return { status: "ready", transfer: { ...transfer, workspace: normalizeTableColumns(transfer.workspace) } };
  } catch {
    return { status: "invalid", message: "Не удалось открыть таблицу: ссылка повреждена или содержит неподдерживаемые настройки." };
  }
}

export function openSessionTableTransfer(transfer: TableTransfer, sessionId: string): void {
  const id = crypto.randomUUID();
  const fragment = encodeTableTransfer(transfer);
  const url = new URL(window.location.href);
  url.hash = `table-session=${id}`;
  const child = window.open("about:blank", "_blank");
  if (!child) throw new Error("Разрешите открытие новой вкладки и повторите попытку.");
  try {
    child.opener = null;
    child.sessionStorage.setItem(`vui:table:${id}`, JSON.stringify({ sessionId, fragment }));
    child.location.replace(url.href);
  } catch {
    child.close();
    throw new Error("Не удалось передать настройки таблицы.");
  }
}

export function readSessionTableTransfer(hash: string, sessionId: string | null): TransferResult {
  const match = /^#table-session=([a-f0-9-]{36})$/i.exec(hash);
  if (!match) return { status: "none" };
  try {
    const entry = JSON.parse(window.sessionStorage.getItem(`vui:table:${match[1]}`) ?? "null");
    if (sessionId && entry?.sessionId === sessionId && typeof entry.fragment === "string") {
      return decodeTableTransfer(entry.fragment);
    }
  } catch { /* The transfer is unavailable if the tab cannot read its storage. */ }
  return { status: "invalid", message: "Настройки таблицы недоступны в текущем сеансе." };
}

export function transferSearchState(transfer: TableTransfer): SearchUiState {
  return {
    sourceId: transfer.workspace.sourceId,
    query: transfer.workspace.query, limit: transfer.limit, refreshSeconds: 0, fields: [],
    streamIds: transfer.workspace.streamIds, streamRevision: transfer.workspace.streamRevision,
    timeRange: { type: "absolute", start: transfer.workspace.timeRange.startIso!, end: transfer.workspace.timeRange.endIso! },
  };
}

function validateTransfer(value: unknown): asserts value is TableTransfer {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Invalid transfer");
  const data = value as Record<string, unknown>;
  if (Object.keys(data).some((key) => !["workspace", "limit"].includes(key))) throw new Error("Unknown transfer property");
  assertValidWorkspace(data.workspace);
  const workspace = data.workspace;
  if (!Number.isInteger(data.limit) || Number(data.limit) < 1 || Number(data.limit) > 1000) throw new Error("Invalid limit");
  if (!workspace.query.trim() || workspace.widgets.length !== 1 || workspace.widgets[0].kind !== "message_table"
    || workspace.timeRange.preset !== null || workspace.refreshPolicy !== "manual") throw new Error("Invalid table search");
}
