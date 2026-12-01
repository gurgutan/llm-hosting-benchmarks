import type { SearchSnapshot } from "../../shared/api/client";

export const MAX_EXPORT_ROWS = 10_000;
export type ExportFormat = "csv" | "jsonl";

export function exportLimit(value: string): number {
  if (!value.trim()) return MAX_EXPORT_ROWS;
  if (!/^\d+$/.test(value.trim()) || Number(value) < 1) {
    throw new Error("Лимит должен быть положительным целым числом");
  }
  return Math.min(Number(value), MAX_EXPORT_ROWS);
}

export function serializeExport(logs: readonly Record<string, unknown>[], fields: readonly string[], format: ExportFormat): string {
  if (format === "jsonl") return logs.map((event) => "{" + fields
    .filter((field) => Object.hasOwn(event, field) && event[field] !== undefined)
    .map((field) => `${JSON.stringify(field)}:${JSON.stringify(event[field])}`).join(",") + "}\n").join("");
  return [fields, ...logs.map((event) => fields.map((field) => Object.hasOwn(event, field) ? event[field] : undefined))]
    .map((row) => row.map(csvCell).join(",") + "\r\n").join("");
}

function csvCell(value: unknown): string {
  if (value === null || value === undefined) return "";
  const text = typeof value === "string" ? value : JSON.stringify(value);
  return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

export function exportStatus(snapshot: SearchSnapshot, limit: number): string {
  if (snapshot.has_next && limit === MAX_EXPORT_ROWS) return "Выгружено не всё: только 10000 сообщений";
  return `Передано на загрузку: ${snapshot.logs.length} сообщений${snapshot.has_next ? ". Выгрузка ограничена заданным лимитом" : ""}`;
}

export function downloadExport(content: string, format: ExportFormat): void {
  const mime = format === "csv" ? "text/csv;charset=utf-8" : "application/x-ndjson;charset=utf-8";
  const url = URL.createObjectURL(new Blob([content], { type: mime }));
  const link = document.createElement("a");
  link.href = url;
  link.download = `messages-${new Date().toISOString().replaceAll(":", "-")}.${format}`;
  document.body.append(link);
  try { link.click(); }
  finally {
    link.remove();
    // Keep the blob available until the browser has accepted the download.
    window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
  }
}
