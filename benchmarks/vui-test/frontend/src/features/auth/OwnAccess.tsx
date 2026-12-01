import { Database, KeyRound } from "lucide-react";
import { useEffect, useState } from "react";

import { apiClient } from "../../shared/api/client";
import { accountInitials, type SessionUser } from "./AccountMenu";
import { loadOwnAccess, type OwnAccessSnapshot } from "./ownAccessApi";
import { PermissionGroups } from "./PermissionGroups";
import { knownPermissions } from "./permissionName";
import { providerLabel, SettingsError, SettingsHeader, SettingsSkeleton } from "./SettingsUi";
import "./settings.css";

function accessSummary(snapshot: OwnAccessSnapshot) {
  const roles = new Map<string, { name: string; assignments: { key: string; label: string }[] }>();
  const groups = new Map<string, string>();
  const origins = new Map<string, { key: string; label: string }[]>();
  for (const role of snapshot.roles) {
    const group = role.group_name ?? role.group_id;
    const assignment = {
      key: role.group_id ?? "direct",
      label: group === null ? "Назначена напрямую" : `Через группу «${group}»`,
    };
    if (role.group_id !== null && group !== null) groups.set(role.group_id, group);
    const entry = roles.get(role.id) ?? { name: role.name, assignments: [] };
    entry.assignments.push(assignment);
    roles.set(role.id, entry);
    for (const code of role.permissions) {
      const sources = origins.get(code) ?? [];
      sources.push({
        key: `${role.id}:${assignment.key}`,
        label: `${group === null ? "Напрямую" : `Группа «${group}»`} — роль «${role.name}»`,
      });
      origins.set(code, sources);
    }
  }
  return { roles, groups, origins };
}

function ProfileCard({ user, summary, loading, onChangePassword }: {
  user: SessionUser;
  summary: ReturnType<typeof accessSummary> | null;
  loading: boolean;
  onChangePassword?: () => void;
}) {
  const name = user.display_name || user.login;
  return <section className="own-profile" aria-label="Учётная запись">
    <div className="own-profile-identity">
      <span className="account-avatar" aria-hidden="true">{accountInitials(name)}</span>
      <div><h2>{name}</h2><p><span>{user.login}</span><span>{providerLabel(user.provider)}</span></p></div>
      {onChangePassword && user.provider === "local" && <button className="settings-secondary" type="button" onClick={onChangePassword}>
        <KeyRound size={15} aria-hidden="true" />Изменить пароль
      </button>}
    </div>
    {loading && <SettingsSkeleton label="Загрузка прав…" rows={2} />}
    {summary && <div className="own-profile-assignments">
      <section aria-label="Основания прав">
        <h3>Назначенные роли</h3>
        {summary.roles.size ? <ul className="own-access-roles" role="list">
          {[...summary.roles].map(([id, role]) => <li key={id}>
            <strong className="settings-chip">{role.name}</strong>
            <ul>{role.assignments.map((assignment) => <li key={assignment.key}>{assignment.label}</li>)}</ul>
          </li>)}
        </ul> : <p className="settings-muted">Нет назначенных ролей.</p>}
      </section>
      <section>
        <h3>Группы, дающие роли</h3>
        {summary.groups.size ? <ul className="settings-chip-list" role="list">
          {[...summary.groups].map(([id, group]) => <li className="settings-chip" key={id}>{group}</li>)}
        </ul> : <p className="settings-muted">Нет ролей через группы.</p>}
      </section>
    </div>}
  </section>;
}

function AvailableSources({ canSearch }: { canSearch: boolean }) {
  const [sources, setSources] = useState<readonly { id: string; name: string }[] | null>(null);
  const [error, setError] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    setSources(null);
    setError(false);
    if (!canSearch) return;
    const controller = new AbortController();
    void apiClient.sources?.(controller.signal).then((catalog) => {
      if (!controller.signal.aborted) setSources(catalog.sources);
    }).catch(() => {
      if (!controller.signal.aborted) setError(true);
    });
    return () => controller.abort();
  }, [attempt, canSearch]);

  return <section className="own-access-section own-sources" aria-label="Доступные источники">
    <h2><Database size={17} aria-hidden="true" />Доступные источники</h2>
    {!canSearch ? <p className="settings-muted">Для просмотра источников требуется право на поиск.</p>
      : error ? <SettingsError autoFocus={false}>
        <p>Не удалось загрузить источники.</p>
        <button className="settings-secondary" type="button" onClick={() => setAttempt((value) => value + 1)}>Повторить загрузку источников</button>
      </SettingsError> : !sources ? <SettingsSkeleton label="Загрузка источников…" rows={2} />
        : sources.length ? <ul className="own-source-list" role="list">
          {sources.map((source) => <li key={source.id}><Database size={15} aria-hidden="true" />{source.name}</li>)}
        </ul> : <p className="settings-muted">Нет доступных источников.</p>}
  </section>;
}

export function OwnAccess({ user, permissions, page, onChangePassword }: {
  user: SessionUser;
  permissions: readonly string[];
  page: "profile" | "access";
  onChangePassword: () => void;
}) {
  const [snapshot, setSnapshot] = useState<OwnAccessSnapshot | null>(null);
  const [error, setError] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const permissionKey = permissions.join(",");

  useEffect(() => {
    const controller = new AbortController();
    setSnapshot(null);
    setError(false);
    void loadOwnAccess(controller.signal).then((result) => {
      if (!controller.signal.aborted) setSnapshot(result);
    }).catch(() => {
      if (!controller.signal.aborted) setError(true);
    });
    return () => controller.abort();
  }, [attempt, permissionKey]);

  const title = page === "profile" ? "Профиль" : "Мои права";
  const summary = snapshot && accessSummary(snapshot);
  const granted = new Set(snapshot?.permissions);
  return <main className="vui-settings own-access" aria-label={title}>
    <SettingsHeader title={title} />
    <ProfileCard user={user} summary={summary} loading={!error && !snapshot}
      onChangePassword={page === "profile" ? onChangePassword : undefined} />
    {error && <SettingsError>
      <p>Не удалось загрузить права.</p>
      <button className="settings-secondary" type="button" onClick={() => setAttempt((value) => value + 1)}>Повторить загрузку</button>
    </SettingsError>}
    {page === "access" && <div className="own-access-summary">
      <AvailableSources canSearch={permissions.includes("search.read")} />
      {summary && <section className="own-access-section own-permissions" aria-label="Итоговые права">
        <h2>Итоговые права</h2>
        {granted.size === 0 && <p className="settings-muted">Нет действующих прав.</p>}
        <PermissionGroups permissions={[...new Set([...knownPermissions, ...granted])].map((code) => ({
          code, granted: granted.has(code), origins: summary.origins.get(code),
        }))} />
      </section>}
    </div>}
  </main>;
}
