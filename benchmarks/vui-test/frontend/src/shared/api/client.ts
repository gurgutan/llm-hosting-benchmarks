import type { components, operations } from "./schema";
import { authFetch } from "../../features/auth/sessionApi";
import { workspaceCatalogApi, type WorkspaceCatalogApi } from "../../features/workspace/catalogApi";

type GeneratedSearchRequest = operations["search"]["requestBody"]["content"]["application/json"];
export type SearchRequest = Omit<GeneratedSearchRequest, "offset" | "sort_field" | "sort_direction"> & Partial<Pick<GeneratedSearchRequest, "offset" | "sort_field" | "sort_direction">>;
type GeneratedSearchSnapshot = operations["search"]["responses"][200]["content"]["application/json"];
export type SearchSnapshot = Omit<GeneratedSearchSnapshot, "has_next"> & Partial<Pick<GeneratedSearchSnapshot, "has_next">>;
export type SearchPageRequest = operations["searchPage"]["requestBody"]["content"]["application/json"];
export type SearchPageSnapshot = operations["searchPage"]["responses"][200]["content"]["application/json"];
export type SearchHitsRequest = operations["searchHits"]["requestBody"]["content"]["application/json"];
export type SearchHitsSnapshot = operations["searchHits"]["responses"][200]["content"]["application/json"];
export type EventPageSnapshot = SearchPageSnapshot | SearchSnapshot;
export type ContextRequest =
  operations["searchContext"]["requestBody"]["content"]["application/json"];
export type ContextSnapshot =
  operations["searchContext"]["responses"][200]["content"]["application/json"];
export type FieldRequest =
  operations["searchFields"]["requestBody"]["content"]["application/json"];
export type FieldSnapshot =
  operations["searchFields"]["responses"][200]["content"]["application/json"];
export type FieldValueRequest =
  operations["searchFieldValues"]["requestBody"]["content"]["application/json"];
export type FieldValueSnapshot =
  operations["searchFieldValues"]["responses"][200]["content"]["application/json"];
export type AggregateBatchRequest =
  operations["searchAggregate"]["requestBody"]["content"]["application/json"];
export type AggregateBatchSnapshot =
  operations["searchAggregate"]["responses"][200]["content"]["application/json"];
export type TimeIntervalResolution = components["schemas"]["TimeIntervalResolutionOutput"];

type GeneratedSourceCatalog = operations["sources"]["responses"][200]["content"]["application/json"];
export type QueryLimits = GeneratedSourceCatalog["query_limits"];

export type StreamCatalog = operations["streams"]["responses"][200]["content"]["application/json"];
export type BuildVersionOutput = operations["buildVersion"]["responses"][200]["content"]["application/json"];

export interface SourceCatalog {
  sources: { id: string; name: string }[];
  default_source_id: string | null;
  /** Older test doubles may omit this capability; the backend remains authoritative. */
  query_limits?: QueryLimits;
}

export interface ApiErrorOptions {
  readonly status?: number;
  readonly code?: string;
  readonly retryable?: boolean;
  readonly details?: unknown;
}

export class ApiRequestError extends Error {
  readonly status?: number;
  readonly code?: string;
  readonly retryable?: boolean;
  readonly details?: unknown;

  constructor(message: string, options: ApiErrorOptions = {}) {
    super(message);
    this.name = "ApiRequestError";
    this.status = options.status;
    this.code = options.code;
    this.retryable = options.retryable;
    this.details = options.details;
  }
}

export function isQueryRangeError(reason: unknown): reason is ApiRequestError {
  return reason instanceof ApiRequestError
    && (reason.code === "QUERY_RANGE_INVALID" || reason.code === "QUERY_RANGE_EXCEEDED");
}

export interface LogExplorerApi {
  workspaces?: WorkspaceCatalogApi;
  buildVersion?(signal: AbortSignal): Promise<BuildVersionOutput>;
  sources?(signal: AbortSignal): Promise<SourceCatalog>;
  streams?(signal: AbortSignal, sourceId?: string): Promise<StreamCatalog>;
  search(request: SearchRequest, signal: AbortSignal): Promise<SearchSnapshot>;
  export?(request: SearchRequest, signal: AbortSignal): Promise<SearchSnapshot>;
  /** Legacy embedded clients may keep the combined search operation. */
  page?(request: SearchPageRequest, signal: AbortSignal): Promise<SearchPageSnapshot>;
  hits?(request: SearchHitsRequest, signal: AbortSignal): Promise<SearchHitsSnapshot>;
  context(request: ContextRequest, signal: AbortSignal): Promise<ContextSnapshot>;
  fields(request: FieldRequest, signal: AbortSignal): Promise<FieldSnapshot>;
  fieldValues(
    request: FieldValueRequest,
    signal: AbortSignal,
  ): Promise<FieldValueSnapshot>;
  aggregate?(
    request: AggregateBatchRequest,
    signal: AbortSignal,
  ): Promise<AggregateBatchSnapshot>;
}

async function postJson<Response>(
  path: string,
  body: object,
  signal: AbortSignal,
): Promise<Response> {
  const response = await authFetch(path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    signal,
  });
  if (!response.ok) {
    const payload = (await response.json().catch(() => null)) as {
      error_message?: string | null;
      error_details?: { code?: string; retryable?: boolean } | null;
    } | null;
    throw new ApiRequestError(payload?.error_message ?? `Ошибка запроса (${response.status})`, {
      status: response.status,
      code: payload?.error_details?.code,
      retryable: payload?.error_details?.retryable,
      details: payload?.error_details,
    });
  }
  return (await response.json()) as Response;
}

export const apiClient: LogExplorerApi = {
  workspaces: workspaceCatalogApi,
  buildVersion: async (signal) => {
    const response = await fetch("/api/v1/version", { signal, cache: "no-store" });
    if (!response.ok) throw new Error("Не удалось загрузить версию backend");
    return await response.json() as BuildVersionOutput;
  },
  sources: async (signal) => {
    const response = await authFetch("/api/v1/sources", { signal });
    if (!response.ok) throw new Error("Не удалось загрузить источники");
    return await response.json() as SourceCatalog;
  },
  streams: async (signal, sourceId) => {
    const response = await authFetch(`/api/v1/streams${sourceId ? `?source_id=${encodeURIComponent(sourceId)}` : ""}`, { signal });
    if (!response.ok) throw new Error("Не удалось загрузить каталог стримов");
    return await response.json() as StreamCatalog;
  },
  search: (request, signal) => postJson("/api/v1/search", request, signal),
  export: (request, signal) => postJson("/api/v1/search/export", request, signal),
  page: (request, signal) => postJson("/api/v1/search/page", request, signal),
  hits: (request, signal) => postJson("/api/v1/search/hits", request, signal),
  context: (request, signal) =>
    postJson("/api/v1/search/context", request, signal),
  fields: (request, signal) =>
    postJson("/api/v1/search/fields", request, signal),
  fieldValues: (request, signal) =>
    postJson("/api/v1/search/field-values", request, signal),
  aggregate: (request, signal) =>
    postJson("/api/v1/search/aggregate", request, signal),
};
