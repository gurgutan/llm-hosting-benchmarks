import type { SearchRequest } from "../../shared/api/client";
import { relativeRangeSeconds } from "./timeRange";

export interface SearchUiState {
  query: string;
  sourceId?: string;
  timeRange: SearchRequest["time_range"];
  refreshSeconds: number;
  limit: number;
  fields: string[];
  streamIds?: readonly string[];
  streamRevision?: string;
  streamError?: string;
}

export const defaultSearchState: SearchUiState = {
  query: "",
  timeRange: { type: "relative", duration: "15m" },
  refreshSeconds: 0,
  limit: 200,
  fields: [],
};

const allowedDurations = new Set(["15m", "1h", "6h", "24h"]);
const allowedRefresh = new Set([0, 5, 15, 120, 300]);
const maxFragmentLength = 16_384;

export function encodeSearchState(state: SearchUiState) {
  const params = new URLSearchParams({
    v: "1",
    q: state.query,
    refresh: String(state.refreshSeconds),
    limit: String(state.limit),
  });
  if (state.timeRange.type === "relative") {
    if (typeof state.timeRange.from === "string" && typeof state.timeRange.until === "string") {
      params.set("range", "relative");
      params.set("from", state.timeRange.from);
      params.set("until", state.timeRange.until);
    } else {
      params.set("range", state.timeRange.duration ?? "15m");
    }
  } else {
    params.set("range", "absolute");
    params.set("start", state.timeRange.start);
    params.set("end", state.timeRange.end);
  }
  if (state.sourceId) params.set("source", state.sourceId);
  if (state.fields.length) params.set("fields", state.fields.join(","));
  if (state.streamIds?.length) params.set("streams", JSON.stringify(state.streamIds));
  if (state.streamRevision) params.set("stream_revision", state.streamRevision);
  const fragment = `#${params.toString()}`;
  if (fragment.length > maxFragmentLength) throw new Error("Настройки поиска слишком велики для ссылки.");
  return fragment;
}

export function decodeSearchState(fragment: string): SearchUiState {
  if (!fragment.startsWith("#") || fragment.length > maxFragmentLength) {
    return fragment.length > maxFragmentLength ? { ...defaultSearchState, streamError: "Ссылка поиска слишком велика. Выберите стримы заново." } : defaultSearchState;
  }
  const params = new URLSearchParams(fragment.slice(1));
  if (params.get("v") !== "1") return defaultSearchState;
  return {
    query: params.get("q") ?? "",
    sourceId: params.get("source") ?? undefined,
    timeRange: decodeTimeRange(params),
    refreshSeconds: decodeRefresh(params.get("refresh")),
    limit: decodeLimit(params.get("limit")),
    fields: decodeFields(params.get("fields")),
    ...decodeStreams(params),
  };
}

function decodeStreams(params: URLSearchParams): Pick<SearchUiState, "streamIds" | "streamRevision" | "streamError"> {
  if (!params.has("streams") && !params.has("stream_revision")) return {};
  try {
    const ids: unknown = params.has("streams") ? JSON.parse(params.get("streams")!) : [];
    const revision = params.get("stream_revision") ?? undefined;
    if (!Array.isArray(ids) || ids.some((id) => typeof id !== "string" || !id.trim())
      || new Set(ids).size !== ids.length || revision === "" || params.getAll("streams").length > 1
      || params.getAll("stream_revision").length > 1) throw new Error("invalid");
    return { streamIds: ids, streamRevision: revision };
  } catch {
    return { streamError: "Ссылка содержит некорректные стримы. Выберите стримы заново." };
  }
}

function decodeTimeRange(params: URLSearchParams): SearchUiState["timeRange"] {
  const range = params.get("range") ?? "15m";
  if (allowedDurations.has(range)) return { type: "relative", duration: range };
  const from = params.get("from");
  const until = params.get("until");
  if (range === "relative" && from && until
    && relativeRangeSeconds({ type: "relative", from, until }) !== null) {
    return { type: "relative", from, until };
  }
  const start = params.get("start");
  const end = params.get("end");
  if (range === "absolute" && isDate(start) && isDate(end) && start < end) {
    return { type: "absolute", start, end };
  }
  return defaultSearchState.timeRange;
}

function decodeRefresh(value: string | null) {
  const refresh = Number(value ?? 0);
  return allowedRefresh.has(refresh) ? refresh : 0;
}

function decodeLimit(value: string | null) {
  const limit = Number(value ?? 200);
  return Number.isInteger(limit) && limit >= 1 && limit <= 1000 ? limit : 200;
}

function decodeFields(value: string | null) {
  if (!value) return [];
  return [...new Set(value.split(",").filter(Boolean))].slice(0, 20);
}

function isDate(value: string | null): value is string {
  return value !== null && !Number.isNaN(Date.parse(value));
}
