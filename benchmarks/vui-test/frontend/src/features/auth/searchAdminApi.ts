import { authFetch } from "./sessionApi";

export interface AdminSource {
  id: string;
  revision: number;
  name: string;
  base_url?: string;
  auth_kind?: "none" | "basic";
  account_id?: string | null;
  project_id?: string | null;
  has_login?: boolean;
  has_password?: boolean;
  user_ids?: string[];
  group_ids?: string[];
}

export interface SearchLimits {
  timeout_seconds: number;
  max_query_range_seconds: number;
  max_page_offset: number;
  search_deadline_seconds: number;
  count_deadline_seconds: number;
  aggregate_deadline_seconds: number;
  max_aggregation_buckets: number;
  max_response_bytes: number;
  max_concurrent: number | null;
  max_queued: number | null;
  max_concurrent_aggregates: number | null;
  aggregate_max_series: number;
  aggregate_max_groups: number;
  heavy_aggregate_max_range_seconds: number;
  heavy_aggregate_max_concurrent: number;
  heavy_aggregate_max_queued: number;
}

export interface SearchAdminSnapshot {
  sources: AdminSource[];
  settings: { revision: number; values: SearchLimits; apply: "immediate" } | null;
  recipients: {
    users: { id: string; display_name: string; provider: string }[];
    groups: { id: string; name: string; provider: string }[];
  } | null;
}

export interface SearchAdminMutation {
  entity: "source" | "settings";
  operation: "create" | "update" | "delete" | "set_grants";
  id?: string;
  revision?: number;
  payload: object;
}

export class SearchAdminError extends Error {
  constructor(readonly status: number, readonly code: string | undefined) {
    const messages: Record<string, string> = {
      SOURCE_REVISION: "Данные изменились в другом сеансе. Черновик остался в форме; отмените его и загрузите актуальную версию.",
      SOURCE_IN_USE: "Источник используется в сохранённых workspace. Удалите или измените их, прежде чем удалить источник.",
      SOURCE_INPUT: "Проверьте значения полей и повторите сохранение.",
      SOURCE_RECIPIENT: "Получатель доступа больше не найден. Обновите список и повторите назначение.",
      SOURCE_NOT_FOUND: "Источник удалён или больше недоступен. Обновите список.",
      SOURCE_NOT_ACTIVE: "Настройки поиска ещё не активированы. Обратитесь к администратору развёртывания.",
      AUTH_FORBIDDEN: "Недостаточно прав для этого действия. Обновите страницу, чтобы проверить доступные разделы.",
      SOURCE_UNAVAILABLE: "Настройки поиска временно недоступны. Повторите попытку.",
    };
    super((code && messages[code]) || (status === 401
      ? "Сеанс завершён. Войдите снова."
      : status === 409
        ? "Данные изменились в другом сеансе. Черновик остался в форме; отмените его и загрузите актуальную версию."
        : "Не удалось обратиться к настройкам поиска. Повторите попытку."));
  }
}

async function request<T>(init?: RequestInit, hasBody = true): Promise<T> {
  let response: Response;
  try {
    response = await authFetch("/api/v1/admin/search", init);
  } catch (error) {
    if (error instanceof DOMException && error.name === "AbortError") throw error;
    throw new SearchAdminError(0, undefined);
  }
  if (!response.ok) {
    let code: string | undefined;
    try {
      const body = await response.json() as { error_details?: { code?: unknown } | null };
      if (typeof body.error_details?.code === "string") code = body.error_details.code;
    } catch { /* Do not display an untrusted response body. */ }
    throw new SearchAdminError(response.status, code);
  }
  if (!hasBody) return undefined as T;
  try { return await response.json() as T; }
  catch { throw new SearchAdminError(0, undefined); }
}

export const searchAdminApi = {
  get: (signal?: AbortSignal) => request<SearchAdminSnapshot>({ signal, cache: "no-store" }),
  mutate: (mutation: SearchAdminMutation) => request<void>({
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(mutation),
  }, false),
};
