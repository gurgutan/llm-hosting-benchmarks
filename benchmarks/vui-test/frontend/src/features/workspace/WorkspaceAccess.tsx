import { useEffect, useState } from "react";

import { WorkspaceCatalogError, type WorkspaceAccess as AccessRecord, type WorkspaceCatalogApi, type WorkspaceGrant, type WorkspaceRecipient } from "./catalogApi";

interface WorkspaceAccessProps {
  readonly api: WorkspaceCatalogApi | undefined;
  readonly workspaceId: string;
  readonly canShare: boolean;
  readonly onRevision: (id: string, previousRevision: number, revision: number) => void;
  readonly onClose: () => void;
}

function recipientKey(recipient: Pick<WorkspaceRecipient, "type" | "id">): string {
  return `${recipient.type}:${recipient.id}`;
}

function recipientLabel(recipient: WorkspaceRecipient): string {
  return `${recipient.name} · ${recipient.type === "user" ? "Пользователь" : "Группа"} · ${recipient.provider}`;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : "Не удалось изменить доступ к workspace";
}

export function WorkspaceAccess({ api, workspaceId, canShare, onRevision, onClose }: WorkspaceAccessProps) {
  const [access, setAccess] = useState<AccessRecord | null>(null);
  const [grants, setGrants] = useState<WorkspaceGrant[]>([]);
  const [query, setQuery] = useState("");
  const [recipients, setRecipients] = useState<WorkspaceRecipient[]>([]);
  const [searched, setSearched] = useState(false);
  const [busy, setBusy] = useState(canShare);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [conflict, setConflict] = useState(false);
  const [serverVersion, setServerVersion] = useState<AccessRecord | null>(null);
  const url = new URL(window.location.pathname, window.location.origin);
  url.hash = `workspace=${encodeURIComponent(workspaceId)}`;

  useEffect(() => {
    if (!canShare) return undefined;
    let active = true;
    if (!api?.getAccess) {
      setError("Управление доступом недоступно.");
      setBusy(false);
      return undefined;
    }
    void api.getAccess(workspaceId).then((result) => {
      if (!active) return;
      setAccess(result);
      setGrants(result.grants);
    }).catch((reason: unknown) => { if (active) setError(errorMessage(reason)); })
      .finally(() => { if (active) setBusy(false); });
    return () => { active = false; };
  }, [api, canShare, workspaceId]);

  async function findRecipients() {
    if (!api?.recipients) { setError("Поиск получателей недоступен."); return; }
    setBusy(true);
    setError(null);
    try { setRecipients((await api.recipients(workspaceId, query.trim())).recipients); setSearched(true); }
    catch (reason) { setError(errorMessage(reason)); }
    finally { setBusy(false); }
  }

  async function saveAccess() {
    if (!api?.updateAccess || !access) return;
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      const result = await api.updateAccess(workspaceId, access.revision,
        grants.map(({ type, id, level }) => ({ type, id, level })));
      setAccess(result);
      setGrants(result.grants);
      onRevision(workspaceId, access.revision, result.revision);
      setMessage("Доступ сохранён.");
    } catch (reason) {
      if (reason instanceof WorkspaceCatalogError && reason.status === 409) {
        setConflict(true);
        setError("Назначения изменились на сервере. Ваши изменения сохранены в форме; загрузите серверную версию для сравнения.");
      } else setError(errorMessage(reason));
    }
    finally { setBusy(false); }
  }

  async function loadServerVersion() {
    if (!api?.getAccess) return;
    setBusy(true);
    try { setServerVersion(await api.getAccess(workspaceId)); }
    catch (reason) { setError(errorMessage(reason)); }
    finally { setBusy(false); }
  }

  function resolveConflict(keepDraft: boolean) {
    if (!serverVersion) return;
    setAccess(serverVersion);
    if (!keepDraft) setGrants(serverVersion.grants);
    setServerVersion(null);
    setConflict(false);
    setError(null);
    setMessage(keepDraft ? "При сохранении ваши назначения заменят текущие серверные." : "Загружены текущие серверные назначения.");
  }

  async function copyLink() {
    try {
      await navigator.clipboard.writeText(url.href);
      setMessage("Ссылка скопирована.");
    } catch { setError("Не удалось скопировать ссылку. Выделите её в поле выше."); }
  }

  return <section className="persistence-dialog workspace-access-dialog" role="dialog" aria-labelledby="workspace-access-title">
    <h2 id="workspace-access-title">Доступ к workspace</h2>
    <label><span>Ссылка на сохранённый workspace</span><input aria-label="Ссылка на workspace" readOnly value={url.href} onFocus={(event) => event.currentTarget.select()} /></label>
    <p>Ссылка не предоставляет доступ к workspace или источнику.</p>
    <button type="button" onClick={() => void copyLink()}>Скопировать ссылку</button>
    {canShare && <>
      <h3>Получатели доступа</h3>
      {busy && !access && <p role="status">Загрузка доступа…</p>}
      {access && <>
        {grants.length ? <ul className="workspace-grants">{grants.map((grant) => <li key={recipientKey(grant)}>
          <span>{recipientLabel(grant)}</span>
          <select aria-label={`Уровень доступа ${recipientLabel(grant)}`} value={grant.level} disabled={busy} onChange={(event) => {
            const level = event.target.value as WorkspaceGrant["level"];
            setGrants((items) => items.map((item) => recipientKey(item) === recipientKey(grant) ? { ...item, level } : item));
          }}><option value="read">Просмотр</option><option value="edit">Редактирование</option></select>
          <button type="button" disabled={busy} aria-label={`Отозвать доступ ${recipientLabel(grant)}`} onClick={() => setGrants((items) => items.filter((item) => recipientKey(item) !== recipientKey(grant)))}>Удалить</button>
        </li>)}</ul> : <p>Назначений пока нет.</p>}
        <form onSubmit={(event) => { event.preventDefault(); void findRecipients(); }}>
          <label><span>Найти пользователя или группу</span><input value={query} maxLength={128} disabled={busy} onChange={(event) => { setQuery(event.target.value); setSearched(false); setRecipients([]); }} /></label>
          <button type="submit" disabled={busy || !query.trim()}>Найти</button>
        </form>
        {recipients.length > 0 && <ul className="workspace-recipients">{recipients.map((recipient) => <li key={recipientKey(recipient)}>
          <span>{recipientLabel(recipient)}</span><button type="button" disabled={busy || grants.some((grant) => recipientKey(grant) === recipientKey(recipient))}
            onClick={() => setGrants((items) => [...items, { ...recipient, level: "read" }])}>Добавить</button>
        </li>)}</ul>}
        {searched && recipients.length === 0 && <p>Получатели не найдены.</p>}
      </>}
    </>}
    {error && <p className="workspace-name-error" role="alert">{error}</p>}
    {conflict && <div className="workspace-access-conflict">
      {!serverVersion ? <button type="button" disabled={busy} onClick={() => void loadServerVersion()}>Загрузить серверную версию</button> : <>
        <strong>Текущие назначения на сервере</strong>
        {serverVersion.grants.length ? <ul>{serverVersion.grants.map((grant) => <li key={recipientKey(grant)}>{recipientLabel(grant)} — {grant.level === "edit" ? "Редактирование" : "Просмотр"}</li>)}</ul> : <p>Назначений нет.</p>}
        <button type="button" disabled={busy} onClick={() => resolveConflict(true)}>Оставить мои назначения</button>
        <button type="button" disabled={busy} onClick={() => resolveConflict(false)}>Использовать серверные назначения</button>
      </>}
    </div>}
    {message && <p role="status">{message}</p>}
    <div className="persistence-dialog-actions"><button type="button" className="secondary" disabled={busy} onClick={onClose}>Закрыть</button>
      {canShare && <button type="button" disabled={busy || !access || conflict} onClick={() => void saveAccess()}>Сохранить доступ</button>}</div>
  </section>;
}
