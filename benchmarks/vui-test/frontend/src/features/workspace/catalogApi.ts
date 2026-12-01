import { assertValidWorkspace, type SearchWorkspace } from "./model";
import { normalizeTableColumns } from "./store";
import { authFetch } from "../auth/sessionApi";

export interface WorkspacePermissions {
  read: boolean;
  edit: boolean;
  share: boolean;
  delete: boolean;
}

export interface WorkspaceRecipient {
  type: "user" | "group";
  id: string;
  name: string;
  provider: string;
}

export interface WorkspaceGrant extends WorkspaceRecipient {
  level: "read" | "edit";
}

export interface WorkspaceAccess {
  owner_id: string;
  revision: number;
  grants: WorkspaceGrant[];
}

export interface WorkspaceSummary {
  id: string;
  title: string;
  source_id: string;
  revision: number;
  created_at: string;
  updated_at: string;
  owner_id?: string | null;
  owner_name?: string | null;
  access?: WorkspacePermissions | null;
}
export interface WorkspaceRecord extends Omit<WorkspaceSummary, "title" | "source_id"> {
  workspace: SearchWorkspace;
}
export interface WorkspaceCatalogApi {
  list(): Promise<{ workspaces: WorkspaceSummary[] }>;
  get(id: string): Promise<WorkspaceRecord>;
  create(workspace: SearchWorkspace): Promise<WorkspaceRecord>;
  update(id: string, workspace: SearchWorkspace, revision: number): Promise<WorkspaceRecord>;
  remove(id: string, revision: number): Promise<void>;
  getAccess?(id: string): Promise<WorkspaceAccess>;
  updateAccess?(id: string, revision: number, grants: Pick<WorkspaceGrant, "type" | "id" | "level">[]): Promise<WorkspaceAccess>;
  recipients?(id: string, query: string): Promise<{ recipients: WorkspaceRecipient[] }>;
}

export class WorkspaceCatalogError extends Error {
  constructor(readonly status: number, readonly reason: "name_conflict" | "request" = "request") {
    super(reason === "name_conflict" ? "Workspace с таким именем уже существует. Выберите другое имя."
      : status === 409 ? "Workspace изменён другим пользователем. Загрузите актуальную версию или сохраните копию."
      : status === 404 ? "Workspace удалён или не найден. Можно сохранить копию."
      : status === 400 ? "Конфигурация workspace не прошла проверку."
      : status === 401 ? "Для доступа к каталогу требуется аутентификация."
      : status === 403 ? "Недостаточно прав для этого действия с workspace."
      : "Не удалось обратиться к каталогу workspace. Изменения сохранены в черновике; повторите запрос.");
  }
}

async function request<T>(path = "", method = "GET", body?: object): Promise<T> {
  const response = await authFetch(`/api/v1/workspaces${path}`, {
    method, credentials: "same-origin",
    headers: body ? { "Content-Type": "application/json" } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  }).catch(() => { throw new WorkspaceCatalogError(0); });
  if (!response.ok) {
    let reason: WorkspaceCatalogError["reason"] = "request";
    if (response.status === 409) {
      try {
        const payload = await response.json() as { error_code?: number };
        if (payload.error_code === 2004) reason = "name_conflict";
      } catch { /* Keep the generic conflict message for malformed responses. */ }
    }
    throw new WorkspaceCatalogError(response.status, reason);
  }
  return response.status === 204 ? undefined as T : await response.json() as T;
}

export function validateRecord(record: WorkspaceRecord): WorkspaceRecord {
  assertValidWorkspace(record.workspace);
  return { ...record, workspace: normalizeTableColumns(record.workspace) };
}

export const workspaceCatalogApi: WorkspaceCatalogApi = {
  list: () => request(),
  get: async (id) => validateRecord(await request(`/${encodeURIComponent(id)}`)),
  create: async (workspace) => validateRecord(await request("", "POST", { workspace })),
  update: async (id, workspace, revision) => validateRecord(await request(`/${encodeURIComponent(id)}`, "PUT", { workspace, revision })),
  remove: (id, revision) => request(`/${encodeURIComponent(id)}?revision=${revision}`, "DELETE"),
  getAccess: (id) => request(`/${encodeURIComponent(id)}/access`),
  updateAccess: (id, revision, grants) => request(`/${encodeURIComponent(id)}/access`, "PUT", {
    revision, grants: grants.map(({ type, id: recipientId, level }) => ({ type, id: recipientId, level })),
  }),
  recipients: (id, query) => request(`/${encodeURIComponent(id)}/recipients?q=${encodeURIComponent(query)}`),
};
