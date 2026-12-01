import { useRef, useState } from "react";
import type { SearchWorkspace } from "./model";
import { listSavedWorkspaces, loadWorkspace } from "./store";
import { WorkspaceCatalogError, type WorkspaceCatalogApi, type WorkspaceRecord, type WorkspaceSummary } from "./catalogApi";

export function useWorkspacePersistence(api: WorkspaceCatalogApi | undefined, workspace: SearchWorkspace,
  restore: (workspace: SearchWorkspace) => void, saved: (workspace: SearchWorkspace) => void, persistenceError?: string,
  accessControlEnabled = false, permissions?: readonly string[]) {
  const [persistenceStatus, setPersistenceStatus] = useState<string | null>(null);
  const [nameError, setNameError] = useState<string | null>(null);
  const [persistenceBusy, setBusy] = useState(false);
  const [serverRecord, setServerRecord] = useState<WorkspaceRecord | null>(null);
  const [savedWorkspaces, setList] = useState<WorkspaceSummary[]>([]);
  const [legacyCollection] = useState(() => {
    if (accessControlEnabled) return { status: "loaded" as const, workspaces: [] };
    try { return listSavedWorkspaces(); }
    catch { return { status: "invalid" as const, reason: "storage_error" as const }; }
  });
  const legacyWorkspaces = !accessControlEnabled && legacyCollection.status === "loaded" ? legacyCollection.workspaces : [];
  const legacyError = !accessControlEnabled && legacyCollection.status === "invalid" ? "Локальные сохранения повреждены или недоступны. Оригиналы не изменены." : null;
  const identity = useRef<WorkspaceRecord | null>(null);
  const pending = useRef(false);
  const current = useRef(workspace);
  current.current = workspace;
  const canReadCatalog = !accessControlEnabled || !permissions || permissions.includes("workspace.read");
  const canCreateWorkspace = !accessControlEnabled || !permissions || permissions.includes("workspace.create");

  function remember(record: WorkspaceRecord | null) {
    identity.current = record;
    setServerRecord(record);
  }

  async function perform(action: (catalog: WorkspaceCatalogApi) => Promise<void>) {
    if (pending.current) return false;
    pending.current = true;
    setBusy(true);
    setPersistenceStatus(null);
    setNameError(null);
    try {
      if (!api) throw new Error("Каталог workspace недоступен");
      await action(api);
      return true;
    } catch (error) {
      if (error instanceof WorkspaceCatalogError && error.reason === "name_conflict") setNameError(error.message);
      else setPersistenceStatus(error instanceof Error ? error.message : "Ошибка каталога workspace");
      return false;
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }

  const refreshCatalog = () => perform(async (catalog) => {
    if (!canReadCatalog) throw new Error("Нет права просматривать каталог workspace.");
    setList((await catalog.list()).workspaces);
  });
  const save = (title: string, copy = false) => perform(async (catalog) => {
    if (persistenceError) throw new Error(persistenceError);
    const draft = current.current;
    const named = { ...draft, title: title.trim() || draft.title };
    if ((!identity.current || copy) && !canCreateWorkspace) throw new Error("Нет права создавать workspace.");
    if (accessControlEnabled && identity.current && !copy && !identity.current.access?.edit) {
      throw new Error("Нет права редактировать этот workspace. Можно сохранить личную копию.");
    }
    const record = identity.current && !copy
      ? await catalog.update(identity.current.id, named, identity.current.revision)
      : await catalog.create(named);
    remember(record);
    if (current.current === draft) saved(named);
    setPersistenceStatus("Workspace сохранён на сервере");
  });
  const load = (id: string, options?: { fromLink?: boolean }) => perform(async (catalog) => {
    if (!canReadCatalog) throw new Error("Нет права просматривать workspace.");
    const draft = current.current;
    const record = await catalog.get(id);
    if (!options?.fromLink && current.current !== draft) throw new Error("Черновик изменился во время загрузки. Повторите Load.");
    remember(record);
    restore(record.workspace);
    setPersistenceStatus("Workspace восстановлен");
  });
  const remove = (id: string, revision: number) => perform(async (catalog) => {
    await catalog.remove(id, revision);
    if (identity.current?.id === id) {
      remember(null);
    }
    setList((items) => items.filter((item) => item.id !== id));
    setPersistenceStatus("Workspace удалён из каталога");
  });
  const importLegacy = (id: string) => perform(async (catalog) => {
    if (accessControlEnabled) throw new Error("Локальные сохранения недоступны при включённом контроле доступа.");
    const result = loadWorkspace(id);
    if (result.status !== "loaded") throw new Error("Локальное сохранение повреждено или недоступно");
    const record = await catalog.create(result.workspace);
    setList((items) => [...items, { ...record, title: record.workspace.title, source_id: record.workspace.sourceId }]);
    setPersistenceStatus("Workspace импортирован. Локальный оригинал сохранён.");
  });
  const acceptAccessRevision = (id: string, previousRevision: number, revision: number) => {
    if (identity.current?.id === id && identity.current.revision === previousRevision) remember({ ...identity.current, revision });
    setList((items) => items.map((item) => item.id === id && item.revision === previousRevision ? { ...item, revision } : item));
  };
  return { persistenceStatus, setPersistenceStatus, nameError, setNameError, persistenceBusy,
    accessControlEnabled, hasServerRecord: serverRecord !== null, serverWorkspaceId: serverRecord?.id ?? null,
    access: serverRecord?.access ?? null, ownerName: serverRecord?.owner_name ?? null,
    canEdit: !accessControlEnabled || !serverRecord || Boolean(serverRecord.access?.edit), canReadCatalog, canCreateWorkspace,
    savedWorkspaces, legacyWorkspaces, legacyError, workspaceAccessApi: api, acceptAccessRevision,
    refreshCatalog, save, load, remove, importLegacy };
}
