import { authFetch } from "./sessionApi";

export interface AccessUser {
  id: string;
  login: string;
  display_name: string;
  provider: string;
  is_active: boolean;
  revision: number;
  group_ids?: string[];
  direct_role_ids?: string[];
  effective_permissions?: { permission: string; sources: { role_id: string; group_id: string | null }[] }[];
}

export interface AccessGroup {
  id: string;
  name: string;
  provider: string;
  revision: number;
  member_ids?: string[];
  role_ids?: string[];
}

export interface AccessRole {
  id: string;
  name: string;
  description: string;
  builtin: "administrator" | "operator" | null;
  revision: number;
  permissions: string[];
}

export interface AccessCatalog {
  users: AccessUser[];
  groups: AccessGroup[];
  roles: AccessRole[];
  permissions: string[];
}

export interface AccessCommand {
  entity: "user" | "group" | "role";
  operation: "create" | "update" | "delete" | "reset_password" | "set_members" | "set_roles";
  id?: string;
  revision?: number;
  payload: Record<string, unknown>;
}

const errorMessages: Record<string, string> = {
  ACCESS_INPUT: "Проверьте заполнение и корректность полей.",
  ACCESS_REVISION: "Запись была изменена. Обновите данные и проверьте черновик перед повторным сохранением.",
  ACCESS_CONFLICT: "Конфликт данных: проверьте имя и обновите список записей.",
  ACCESS_BUILTIN: "Встроенную роль нельзя изменить или удалить.",
  ACCESS_ASSIGNED: "Роль назначена пользователю или группе. Сначала снимите назначения.",
  ACCESS_LAST_ADMIN: "Нельзя лишить систему последнего активного локального администратора.",
  ACCESS_NOT_FOUND: "Запись больше недоступна. Обновите данные.",
  AUTH_FORBIDDEN: "Недостаточно прав для этого действия.",
  AUTH_SESSION: "Сеанс завершён. Войдите снова.",
  AUTH_UNAVAILABLE: "Хранилище доступа недоступно. Повторите попытку позже.",
};

export class AccessAdminError extends Error {
  constructor(public readonly code: string, public readonly status: number) {
    super(errorMessages[code] ?? "Не удалось выполнить действие. Повторите попытку.");
  }
}

async function checked(response: Response): Promise<Response> {
  if (response.ok) return response;
  let code = "";
  try {
    const body: unknown = await response.json();
    if (body && typeof body === "object" && "error_details" in body) {
      const details = body.error_details;
      if (details && typeof details === "object" && "code" in details && typeof details.code === "string") code = details.code;
    }
  } catch { /* Never display the response body, which may contain unexpected data. */ }
  throw new AccessAdminError(code, response.status);
}

export const accessAdminApi = {
  async get(signal?: AbortSignal): Promise<AccessCatalog> {
    const response = await checked(await authFetch("/api/v1/admin/access", { signal }));
    return await response.json() as AccessCatalog;
  },
  async mutate(command: AccessCommand): Promise<void> {
    await checked(await authFetch("/api/v1/admin/access", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(command),
    }));
  },
};
