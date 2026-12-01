import { ChevronRight, Plus } from "lucide-react";
import { useEffect, useMemo, useRef, useState, type MouseEvent } from "react";

import { AccessAdminError, accessAdminApi, type AccessCatalog, type AccessCommand, type AccessRole, type AccessUser } from "./accessAdminApi";
import { AccessEditorForm, EffectivePermissions, type AccessEditor } from "./AccessForms";
import { AccessUsersTable } from "./AccessUsersTable";
import { RoleForm } from "./RoleForm";
import { BuiltinRoleBadge, RoleParticipants, roleParticipants, userCount } from "./RoleParticipants";
import { SettingsDrawer } from "./SettingsDrawer";
import {
  matchesFilter, providerLabel, SettingsActions, SettingsBreadcrumbs, SettingsConfirm, SettingsDetail, SettingsError,
  SettingsFilter, SettingsRecord, SettingsSkeleton, useReturnToRecord,
} from "./SettingsUi";
import "./accessAdmin.css";

export type AccessSection = "users" | "groups" | "roles";

const sectionCopy = {
  users: { title: "Пользователи", create: "Создать пользователя" },
  groups: { title: "Группы", create: "Создать группу", filter: "Поиск по названию группы", empty: "Групп пока нет." },
  roles: { title: "Роли", create: "Создать роль", filter: "Поиск по названию роли", empty: "Ролей пока нет." },
};

type Confirmation = { title: string; description: string; label?: string; command?: AccessCommand };

function isAbort(error: unknown) { return error instanceof DOMException && error.name === "AbortError"; }

function editorTitle(editor: AccessEditor) {
  if (editor.kind === "user") {
    if (editor.mode === "password") return `Сброс пароля · ${editor.item.display_name}`;
    return editor.item ? `Пользователь · ${editor.item.display_name}` : "Новый пользователь";
  }
  if (editor.kind === "group") return editor.item ? `Группа · ${editor.item.name}` : "Новая группа";
  return editor.item.name;
}

export function AccessAdmin({ permissions, section }: { permissions: readonly string[]; section: AccessSection }) {
  const canUsers = permissions.includes("user.manage");
  const canGroups = permissions.includes("group.manage");
  const canRoles = permissions.includes("role.manage");
  const canAssign = permissions.includes("assignment.manage");
  const canEditList = section === "users" ? canUsers : section === "groups" ? canGroups : canRoles;
  const copy = sectionCopy[section];
  const [catalog, setCatalog] = useState<AccessCatalog | null>(null);
  const [filter, setFilter] = useState("");
  const [editor, setEditor] = useState<AccessEditor | null>(null);
  const [confirm, setConfirm] = useState<Confirmation | null>(null);
  const [createRole, setCreateRole] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [notice, setNotice] = useState("");
  const [outdated, setOutdated] = useState(false);
  const catalogGeneration = useRef(0);
  const drawerOpener = useRef<HTMLButtonElement | null>(null);
  const { opener, fallback } = useReturnToRecord(editor !== null);
  const participants = useMemo(() => canAssign && catalog && section === "roles" ? roleParticipants(catalog) : null,
    [canAssign, catalog, section]);

  useEffect(() => {
    const generation = ++catalogGeneration.current;
    const controller = new AbortController();
    setEditor(null);
    setConfirm(null);
    setCreateRole(false);
    setCatalog(null);
    setError(null);
    setNotice("");
    setOutdated(false);
    setBusy(false);
    if (canEditList || canAssign) {
      void accessAdminApi.get(controller.signal).then((result) => {
        if (generation === catalogGeneration.current) setCatalog(result);
      }).catch((reason: unknown) => {
        if (generation === catalogGeneration.current && !isAbort(reason)) setError(reason);
      });
    }
    return () => {
      catalogGeneration.current++;
      controller.abort();
    };
  }, [canUsers, canGroups, canRoles, canAssign, canEditList, section]);

  async function reload() {
    const generation = catalogGeneration.current;
    setBusy(true);
    setError(null);
    try {
      const result = await accessAdminApi.get();
      if (generation === catalogGeneration.current) {
        setCatalog(result);
        setOutdated(false);
        if (editor) setNotice("Данные обновлены. Проверьте черновик перед сохранением.");
      }
    } catch (reason) {
      if (generation === catalogGeneration.current && !isAbort(reason)) setError(reason);
    } finally {
      if (generation === catalogGeneration.current) setBusy(false);
    }
  }

  async function save(command: AccessCommand) {
    if (busy || outdated || (command.id && command.revision === undefined)) return;
    const generation = catalogGeneration.current;
    setBusy(true);
    setError(null);
    setNotice("");
    let saved = false;
    try {
      await accessAdminApi.mutate(command);
      if (generation !== catalogGeneration.current) return;
      saved = true;
      try {
        const result = await accessAdminApi.get();
        if (generation === catalogGeneration.current) {
          setCatalog(result);
          setNotice("Изменения сохранены.");
          if (command.entity === "role" && command.operation === "update") {
            const role = result.roles.find((item) => item.id === command.id);
            setEditor(role ? { kind: "role", mode: "profile", item: role } : null);
          }
        }
      } catch (reason) {
        if (generation === catalogGeneration.current && !isAbort(reason)) {
          setOutdated(true);
          setNotice("Изменения сохранены, но список не обновлён.");
          setError(reason);
        }
      }
    } catch (reason) {
      if (generation === catalogGeneration.current && !isAbort(reason)) {
        setError(reason);
        if (reason instanceof AccessAdminError && ["ACCESS_REVISION", "ACCESS_NOT_FOUND"].includes(reason.code)) setOutdated(true);
      }
    } finally {
      if (generation === catalogGeneration.current) {
        setBusy(false);
        if (saved && command.entity === "role" && command.operation === "create") setCreateRole(false);
        else if (saved && (command.entity !== "role" || command.operation !== "update")) setEditor(null);
      }
    }
  }

  function open(next: AccessEditor, event: MouseEvent<HTMLButtonElement>) {
    if (busy) return;
    opener.current = event.currentTarget;
    if (!outdated) setError(null);
    setNotice("");
    setEditor(next);
  }

  function openUser(user: AccessUser, event: MouseEvent<HTMLButtonElement>) {
    const mode = canUsers && user.provider === "local" ? "profile" : canAssign ? "roles" : "profile";
    open({ kind: "user", mode, item: user }, event);
  }

  function create(event: MouseEvent<HTMLButtonElement>) {
    if (section === "roles") {
      drawerOpener.current = event.currentTarget;
      setError(null);
      setNotice("");
      setCreateRole(true);
    } else {
      open(section === "users" ? { kind: "user", mode: "profile", item: null } : { kind: "group", mode: "profile", item: null }, event);
    }
  }

  function close() {
    if (busy) return;
    setEditor(null);
    if (!outdated) setError(null);
  }

  async function requestSave(command: AccessCommand) {
    if (busy || outdated) return;
    if (user && command.entity === "user" && command.operation === "update" &&
      currentUser?.is_active && command.payload.is_active === false) {
      setConfirm({
        title: `Заблокировать «${user.display_name || user.login}»?`,
        description: "Пользователь потеряет доступ, а его активные сеансы завершатся.",
        label: "Заблокировать", command,
      });
      return;
    }
    const administrator = catalog?.roles.find((candidate) => candidate.builtin === "administrator");
    const savedRoleIds = command.entity === "user" ? currentUser?.direct_role_ids : currentGroup?.role_ids;
    if (administrator && command.operation === "set_roles" && savedRoleIds?.includes(administrator.id) &&
      Array.isArray(command.payload.role_ids) && !command.payload.role_ids.includes(administrator.id)) {
      setConfirm({
        title: `Снять роль «Администратор» у «${user?.display_name || user?.login || group?.name}»?`,
        description: user ? "Прямое назначение будет снято. Права, полученные через другие назначения, сохранятся."
          : "Назначение группе будет снято. Её участники сохранят права, полученные по другим назначениям.",
        label: "Снять роль", command,
      });
      return;
    }
    await save(command);
  }

  if (!canEditList && !canAssign) return null;

  const user = editor?.kind === "user" ? editor.item : null;
  const group = editor?.kind === "group" ? editor.item : null;
  const role = editor?.kind === "role" ? editor.item : null;
  const currentUser = user && catalog?.users.find((item) => item.id === user.id);
  const currentGroup = group && catalog?.groups.find((item) => item.id === group.id);
  const currentRole = role && catalog?.roles.find((item) => item.id === role.id);
  const current = currentUser || currentGroup || currentRole;
  const missing = Boolean(editor?.item && !current);
  const linked = role ? participants?.get(role.id) : undefined;
  const editUser = user?.provider === "local" && canUsers;
  const resetPassword = editUser && editor?.mode !== "password";
  const editGroup = group?.provider === "local" && canGroups;
  const deleteRole = canRoles && role && !role.builtin;
  const readOnlyProfile = editor?.mode === "profile" && ((user && !editUser) || (group && !editGroup));
  const errorMessage = error instanceof AccessAdminError ? error.message : "Не удалось загрузить данные. Повторите попытку.";
  const feedback = error !== null ? <SettingsError>
    <p>{notice || errorMessage}</p>
    {(outdated || !catalog) && <button className="settings-secondary" type="button" disabled={busy} onClick={() => void reload()}>
      {catalog ? "Обновить данные" : "Повторить загрузку"}
    </button>}
  </SettingsError> : notice ? <p className="settings-feedback" role="status">{notice}</p> : null;

  const editProps = { revision: current?.revision, busy, readOnly: missing || outdated, onSave: requestSave, onClose: close };

  function closeRoleDrawer() {
    if (busy) return;
    setCreateRole(false);
    if (!outdated) setError(null);
  }

  function confirmDelete() {
    if (group && currentGroup) {
      setConfirm({
        title: `Удалить «${group.name}»?`,
        description: "Членство и назначения этой группы будут сняты.",
        command: { entity: "group", operation: "delete", id: currentGroup.id, revision: currentGroup.revision, payload: {} },
      });
    } else if (role && currentRole) {
      const assigned = linked && (linked.direct.size > 0 || linked.groups.size > 0);
      setConfirm({
        title: `Удалить «${role.name}»?`,
        description: assigned
          ? `Роль назначена: ${userCount(linked.users.size)}. Групп с ролью — ${linked.groups.size}. Сначала снимите назначения.`
          : linked ? "Роль и её состав прав будут удалены из каталога."
            : "Роль и её состав прав будут удалены, если для неё нет действующих назначений.",
        command: assigned ? undefined : { entity: "role", operation: "delete", id: currentRole.id, revision: currentRole.revision, payload: {} },
      });
    }
  }

  return <section className={`access-admin access-admin-${section} settings-entities`}>
    <div className="settings-directory">
      {!editor && <SettingsBreadcrumbs section={copy.title} />}
      <header className="settings-section-heading">
        <h2 ref={fallback} tabIndex={-1}>{copy.title}</h2>
        {canEditList && <button className="settings-primary" type="button" disabled={busy || outdated || !catalog}
          onClick={create}><Plus size={15} aria-hidden="true" />{copy.create}</button>}
      </header>
      {!editor && !createRole && feedback}
      {catalog ? <>
        {section === "users" ? <AccessUsersTable catalog={catalog} showRoles={canAssign} showGroups={canAssign || canGroups}
          selected={user?.id} busy={busy} onOpen={openUser} /> : <>
          {catalog[section].length > 0 && <SettingsFilter label={sectionCopy[section].filter} value={filter} onChange={setFilter} />}
          {section === "groups" ? <GroupsList catalog={catalog} filter={filter} selected={group?.id} busy={busy}
            onOpen={open} canEdit={canGroups} canAssign={canAssign} /> :
            <RolesList roles={catalog.roles} filter={filter} selected={role?.id} busy={busy}
              participants={participants} onOpen={open} />}
        </>}
        {!editor && <button className="settings-back access-refresh" type="button" disabled={busy}
          onClick={() => void reload()}>Обновить</button>}
      </> : error === null && <SettingsSkeleton label="Загрузка данных…" rows={4} />}
    </div>
    {editor && catalog && <SettingsDetail title={editorTitle(editor)} section={copy.title}
      record={user?.display_name || user?.login || group?.name || role?.name} onClose={close} busy={busy}
      tools={(resetPassword || editGroup || deleteRole) && <SettingsActions>
        {resetPassword && user && <button type="button" disabled={busy || missing}
          onClick={() => { setError(null); setEditor({ kind: "user", mode: "password", item: user }); }}>Сбросить пароль</button>}
        {(editGroup || deleteRole) && <button type="button" className="settings-danger-text" disabled={busy || outdated || missing}
          onClick={confirmDelete}>{editGroup ? "Удалить группу" : "Удалить роль"}</button>}
      </SettingsActions>}>
      {((user && (canAssign || (editUser && editor.mode === "password"))) || (group && editGroup) || (role && linked)) &&
        <div className="settings-detail-nav" role="group" aria-label="Детали записи">
          {user && <>
            <button type="button" disabled={busy} aria-pressed={editor.mode === "profile"}
              onClick={() => setEditor({ kind: "user", mode: "profile", item: user })}>Профиль</button>
            {canAssign && <>
              <button type="button" disabled={busy} aria-pressed={editor.mode === "roles"}
                onClick={() => setEditor({ kind: "user", mode: "roles", item: user })}>Роли</button>
              <button type="button" disabled={busy} aria-pressed={editor.mode === "effective"}
                onClick={() => setEditor({ kind: "user", mode: "effective", item: user })}>Итоговые права</button>
            </>}
          </>}
          {group && editGroup && <>
            <button type="button" disabled={busy} aria-pressed={editor.mode === "profile"}
              onClick={() => setEditor({ kind: "group", mode: "profile", item: group })}>Профиль</button>
            <button type="button" disabled={busy} aria-pressed={editor.mode === "members"}
              onClick={() => setEditor({ kind: "group", mode: "members", item: group })}>Участники</button>
          </>}
          {canAssign && group && <button type="button" disabled={busy} aria-pressed={editor.mode === "roles"}
            onClick={() => setEditor({ kind: "group", mode: "roles", item: group })}>Роли</button>}
          {role && linked && <>
            <button type="button" disabled={busy} aria-pressed={editor.mode === "profile"}
              onClick={() => setEditor({ kind: "role", mode: "profile", item: role })}>Права</button>
            <button type="button" disabled={busy} aria-pressed={editor.mode === "members"}
              onClick={() => setEditor({ kind: "role", mode: "members", item: role })}>Участники</button>
          </>}
        </div>}
      {(feedback || missing) && <div className="access-detail-feedback">
        {feedback}
        {missing && <p className="settings-feedback" role="alert">Запись больше недоступна. Черновик сохранён в форме.</p>}
      </div>}
      {editor.kind === "role" ? <>
        <div hidden={editor.mode !== "profile"}>
          <RoleForm key={`${editor.item.id}:${editor.item.revision}`} role={editor.item.builtin || !canRoles ? currentRole || editor.item : editor.item}
            catalog={catalog} editable={canRoles && !editor.item.builtin} {...editProps} />
        </div>
        {editor.mode === "members" && linked && <RoleParticipants catalog={catalog} participants={linked} />}
      </> : <>
        {user && canAssign && <div key={user.id} hidden={editor.mode !== "roles"}>
          <AccessEditorForm editor={{ kind: "user", mode: "roles", item: user }} catalog={catalog} {...editProps} />
        </div>}
        {editor.mode === "effective" && currentUser && canAssign && <EffectivePermissions user={currentUser} catalog={catalog} />}
        {readOnlyProfile ? <div className="settings-detail-body"><p className="settings-muted">
          {user ? `${user.login} · ${providerLabel(user.provider)} · ${user.is_active ? "Активен" : "Заблокирован"}`
            : group && providerLabel(group.provider)}
        </p></div> : editor.mode !== "effective" && !(user && editor.mode === "roles") &&
          <AccessEditorForm key={`${editor.kind}:${editor.mode}:${editor.item?.id ?? "new"}`}
            editor={editor} catalog={catalog} {...editProps} />}
      </>}
    </SettingsDetail>}
    {section === "roles" && Boolean(catalog?.roles.length) && !editor && <div className="role-workarea-empty">
      <p>Выберите роль, чтобы увидеть её права.</p>
    </div>}
    {createRole && catalog && <SettingsDrawer title="Новая роль" busy={busy}
      onClose={closeRoleDrawer}
      onReturnFocus={() => {
        const trigger = drawerOpener.current;
        if (trigger?.isConnected && !trigger.disabled) trigger.focus();
        else fallback.current?.focus();
      }}>
      {feedback && <div className="access-detail-feedback">{feedback}</div>}
      <RoleForm role={null} catalog={catalog} editable busy={busy} readOnly={outdated}
        onSave={save} onClose={closeRoleDrawer} />
    </SettingsDrawer>}
    {confirm && <SettingsConfirm title={confirm.title} description={confirm.description} confirmLabel={confirm.label}
      onCancel={() => setConfirm(null)} onConfirm={confirm.command ? () => {
        const command = confirm.command;
        setConfirm(null);
        if (command) void save(command);
      } : undefined} />}
  </section>;
}

function GroupsList({ catalog, filter, selected, busy, canEdit, canAssign, onOpen }: {
  catalog: AccessCatalog;
  filter: string;
  selected?: string;
  busy: boolean;
  canEdit: boolean;
  canAssign: boolean;
  onOpen: (editor: AccessEditor, event: MouseEvent<HTMLButtonElement>) => void;
}) {
  const visible = catalog.groups.filter((group) => matchesFilter(filter, group.name, providerLabel(group.provider)));
  return visible.length ? <ul className="settings-records" role="list">
    {visible.map((group) => <li key={group.id}><SettingsRecord title={group.name} meta={providerLabel(group.provider)}
      busy={busy} selected={selected === group.id} onClick={(event) => onOpen({
        kind: "group", mode: canEdit && group.provider === "local" ? "profile" : canAssign ? "roles" : "profile", item: group,
      }, event)} /></li>)}
  </ul> : <p className="settings-empty">{filter ? "По этому запросу ничего не найдено." : sectionCopy.groups.empty}</p>;
}

function RolesList({ roles, filter, selected, busy, participants, onOpen }: {
  roles: AccessRole[];
  filter: string;
  selected?: string;
  busy: boolean;
  participants: ReturnType<typeof roleParticipants> | null;
  onOpen: (editor: AccessEditor, event: MouseEvent<HTMLButtonElement>) => void;
}) {
  const visible = roles.filter((role) => matchesFilter(filter, role.name, role.description));
  return visible.length ? <ul className="settings-records role-list" role="list">
    {visible.map((role) => {
      const count = participants?.get(role.id)?.users.size;
      return <li key={role.id}><button type="button" className="settings-record" disabled={busy}
        aria-label={[role.name, role.builtin ? "Встроенная" : "", count === undefined ? "" : userCount(count)].filter(Boolean).join(" · ")}
        aria-expanded={selected === role.id} onClick={(event) => onOpen({ kind: "role", mode: "profile", item: role }, event)}>
        <span><strong>{role.name}</strong>
          {(role.builtin || count !== undefined) && <span className="role-list-meta">
            {role.builtin && <BuiltinRoleBadge />}
            {count !== undefined && <small>{userCount(count)}</small>}
          </span>}
        </span>
        <ChevronRight size={15} aria-hidden="true" />
      </button></li>;
    })}
  </ul> : <p className="settings-empty">{filter ? "По этому запросу ничего не найдено." : sectionCopy.roles.empty}</p>;
}
