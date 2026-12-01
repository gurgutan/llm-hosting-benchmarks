import { useState, type FormEvent, type ReactNode } from "react";

import {
  matchesFilter, providerLabel, SettingsActions, SettingsConfirm, SettingsDetail, SettingsFilter, SettingsFormActions, SettingsRecordLabel,
} from "./SettingsUi";
import type { AdminSource, SearchAdminSnapshot, SearchAdminMutation } from "./searchAdminApi";

export type WriteSearchSettings = (mutation: SearchAdminMutation, onSaved: () => void) => Promise<void>;
type Recipients = NonNullable<SearchAdminSnapshot["recipients"]>;

export function SourceDetails({ source, canManage, recipients, busy, blocked, feedback, onClose, mutate }: {
  source: AdminSource | null;
  canManage: boolean;
  recipients: Recipients | null;
  busy: boolean;
  blocked: boolean;
  feedback: ReactNode;
  onClose: () => void;
  mutate: WriteSearchSettings;
}) {
  const [section, setSection] = useState(canManage ? "connection" : "access");
  const [confirm, setConfirm] = useState(false);
  const canGrant = Boolean(source && recipients);
  const showConnection = canManage && (section === "connection" || !canGrant);

  return <SettingsDetail title={source?.name ?? "Новый источник"} section="Источники" onClose={onClose} busy={busy}
    tools={source && canManage && <SettingsActions>
      <button className="settings-danger-text" type="button" disabled={busy || blocked}
        onClick={() => setConfirm(true)}>Удалить источник</button>
    </SettingsActions>}>
    {canManage && canGrant && <div className="settings-detail-nav" role="group" aria-label="Детали источника">
      <button type="button" aria-pressed={showConnection} disabled={busy} onClick={() => setSection("connection")}>Подключение</button>
      <button type="button" aria-pressed={!showConnection} disabled={busy} onClick={() => setSection("access")}>Доступ</button>
    </div>}
    {feedback && <div className="access-detail-feedback">{feedback}</div>}
    {showConnection ? <SourceEditor source={source} busy={busy} blocked={blocked} onClose={onClose} mutate={mutate} />
      : source && recipients && <GrantsEditor source={source} recipients={recipients} busy={busy} blocked={blocked} onClose={onClose} mutate={mutate} />}
    {confirm && source && <SettingsConfirm title={`Удалить «${source.name}»?`}
      description="Назначения доступа к этому источнику будут сняты. Источник с сохранёнными рабочими пространствами защищён от удаления."
      onCancel={() => setConfirm(false)} onConfirm={() => {
        setConfirm(false);
        void mutate({ entity: "source", operation: "delete", id: source.id, revision: source.revision, payload: {} }, onClose);
      }} />}
  </SettingsDetail>;
}

function SourceEditor({ source, busy, blocked, onClose, mutate }: {
  source: AdminSource | null;
  busy: boolean;
  blocked: boolean;
  onClose: () => void;
  mutate: WriteSearchSettings;
}) {
  const [name, setName] = useState(source?.name ?? "");
  const [baseUrl, setBaseUrl] = useState("");
  const [accountId, setAccountId] = useState("");
  const [projectId, setProjectId] = useState("");
  const [authKind, setAuthKind] = useState<"none" | "basic">(source?.auth_kind ?? "none");
  const [login, setLogin] = useState("");
  const [password, setPassword] = useState("");

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const credentials = authKind === "basic" ? { ...(login ? { login } : {}), ...(password ? { password } : {}) } : {};
    const payload = source ? { name: name.trim(), auth_kind: authKind, ...credentials } : {
      name: name.trim(), base_url: baseUrl.trim(), auth_kind: authKind, ...credentials,
      ...(accountId.trim() ? { account_id: accountId.trim() } : {}),
      ...(projectId.trim() ? { project_id: projectId.trim() } : {}),
    };
    void mutate({ entity: "source", operation: source ? "update" : "create",
      ...(source ? { id: source.id, revision: source.revision } : {}), payload }, onClose);
  }

  return <form onSubmit={submit} autoComplete="off">
    <fieldset className="settings-detail-body source-form-fields" disabled={busy || blocked}>
      <label>Название<input value={name} onChange={(event) => setName(event.target.value)} maxLength={100} required /></label>
      {source ? <div className="source-connection">
        <dl><div><dt>Адрес</dt><dd>{source.base_url}</dd></div>
          <div><dt>Account ID</dt><dd>{source.account_id || "—"}</dd></div>
          <div><dt>Project ID</dt><dd>{source.project_id || "—"}</dd></div></dl>
        <small>Адрес и tenant изменить нельзя. Для другого подключения создайте новый источник и назначьте доступ заново.</small>
      </div> : <>
        <label>Адрес VictoriaLogs<input type="url" pattern="https?://.+" value={baseUrl}
          onChange={(event) => setBaseUrl(event.target.value)} placeholder="https://logs.example" required spellCheck={false} /></label>
        <div className="search-settings-grid">
          <label>Account ID <small>необязательно</small><input value={accountId}
            onChange={(event) => setAccountId(event.target.value)} maxLength={256} /></label>
          <label>Project ID <small>необязательно</small><input value={projectId}
            onChange={(event) => setProjectId(event.target.value)} maxLength={256} /></label>
        </div>
      </>}
      <label>Аутентификация<select value={authKind} onChange={(event) => {
        setAuthKind(event.target.value as "none" | "basic");
        setLogin("");
        setPassword("");
      }}><option value="none">Без аутентификации</option><option value="basic">Basic</option></select></label>
      {authKind === "basic" && <>
        <label>Логин<input type="password" autoComplete="new-password" value={login}
          onChange={(event) => setLogin(event.target.value)} maxLength={1024} required={!source || !source.has_login} />
          {source && <small>{source.has_login ? "Сохранён. Оставьте поле пустым, чтобы не менять." : "Не задан."}</small>}</label>
        <label>Пароль<input type="password" autoComplete="new-password" value={password}
          onChange={(event) => setPassword(event.target.value)} maxLength={1024} required={!source || !source.has_password} />
          {source && <small>{source.has_password ? "Сохранён. Оставьте поле пустым, чтобы не менять." : "Не задан."}</small>}</label>
      </>}
    </fieldset>
    <SettingsFormActions busy={busy} disabled={blocked} onCancel={onClose} />
  </form>;
}

type Recipient = { id: string; name: string; provider: string };

function RecipientPicker({ label, searchLabel, records, selected, onChange }: {
  label: string;
  searchLabel: string;
  records: Recipient[];
  selected: string[];
  onChange: (value: string[]) => void;
}) {
  const [filter, setFilter] = useState("");
  const visible = records.filter((item) => matchesFilter(filter, item.name, providerLabel(item.provider), item.id));
  const nameCounts = new Map<string, number>();
  for (const item of records) {
    const key = `${item.provider}:${item.name}`;
    nameCounts.set(key, (nameCounts.get(key) ?? 0) + 1);
  }

  return <fieldset className="access-admin-choices">
    <legend>{label} · {selected.length}</legend>
    {records.length > 0 && <SettingsFilter label={searchLabel} value={filter} onChange={setFilter} />}
    <div className="access-admin-choice-list">{visible.map((item) => {
      const provider = providerLabel(item.provider);
      const ambiguous = (nameCounts.get(`${item.provider}:${item.name}`) ?? 0) > 1;
      return <label key={item.id} className="access-admin-check">
        <input type="checkbox" checked={selected.includes(item.id)} onChange={(event) => onChange(
          event.target.checked ? [...selected, item.id] : selected.filter((id) => id !== item.id),
        )} />
        <SettingsRecordLabel name={item.name} detail={ambiguous ? `${provider} · ${item.id}` : provider} />
      </label>;
    })}</div>
    {!visible.length && <p className="settings-empty">{filter ? "Совпадений нет." : "Нет получателей."}</p>}
  </fieldset>;
}

function GrantsEditor({ source, recipients, busy, blocked, onClose, mutate }: {
  source: AdminSource;
  recipients: Recipients;
  busy: boolean;
  blocked: boolean;
  onClose: () => void;
  mutate: WriteSearchSettings;
}) {
  const [users, setUsers] = useState(source.user_ids ?? []);
  const [groups, setGroups] = useState(source.group_ids ?? []);

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void mutate({ entity: "source", operation: "set_grants", id: source.id, revision: source.revision,
      payload: { user_ids: users, group_ids: groups } }, onClose);
  }

  return <form onSubmit={submit}>
    <fieldset className="settings-detail-body source-form-fields" disabled={busy || blocked}>
      <div>
        <h4>Прямые назначения</h4>
        <p className="settings-muted">Доступ также может действовать через группу или право «Доступ ко всем источникам».
          Доступ к рабочему пространству назначается отдельно.</p>
      </div>
      <RecipientPicker label="Пользователи" searchLabel="Поиск получателей"
        records={recipients.users.map((user) => ({ id: user.id, name: user.display_name, provider: user.provider }))}
        selected={users} onChange={setUsers} />
      <RecipientPicker label="Группы" searchLabel="Поиск групп"
        records={recipients.groups} selected={groups} onChange={setGroups} />
    </fieldset>
    <SettingsFormActions busy={busy} disabled={blocked} onCancel={onClose} submit="Сохранить доступ" />
  </form>;
}
