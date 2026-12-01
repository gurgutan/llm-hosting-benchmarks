import { X } from "lucide-react";
import { useRef, useState, type FormEvent } from "react";

import type { AccessCatalog, AccessCommand, AccessGroup, AccessRole, AccessUser } from "./accessAdminApi";
import { PermissionGroups } from "./PermissionGroups";
import { matchesFilter, providerLabel, SettingsFilter, SettingsFormActions, SettingsRecordLabel } from "./SettingsUi";

export type AccessEditor =
  | { kind: "user"; mode: "profile"; item: AccessUser | null }
  | { kind: "user"; mode: "roles" | "password" | "effective"; item: AccessUser }
  | { kind: "group"; mode: "profile"; item: AccessGroup | null }
  | { kind: "group"; mode: "members" | "roles"; item: AccessGroup }
  | { kind: "role"; mode: "profile" | "members"; item: AccessRole };

type FormEditor = Exclude<AccessEditor, { kind: "role" }>;

type FormProps = {
  revision?: number;
  busy: boolean;
  readOnly: boolean;
  onSave: (command: AccessCommand) => Promise<void>;
  onClose: () => void;
};

function commandTarget(entity: AccessCommand["entity"], id: string | undefined, revision: number | undefined) {
  return id === undefined ? { entity } : { entity, id, revision };
}

export function AccessEditorForm({ editor, catalog, ...form }: FormProps & {
  editor: FormEditor;
  catalog: AccessCatalog;
}) {
  if (editor.kind === "user") {
    if (editor.mode === "password") return <PasswordResetForm item={editor.item} {...form} />;
    if (editor.mode === "roles") return <AssignmentForm kind="user" item={editor.item} catalog={catalog} {...form} />;
    if (editor.mode === "effective") return null;
    return <UserForm item={editor.item} {...form} />;
  }
  if (editor.mode === "members") return <MembersForm item={editor.item} catalog={catalog} {...form} />;
  if (editor.mode === "roles") return <AssignmentForm kind="group" item={editor.item} catalog={catalog} {...form} />;
  return <GroupForm item={editor.item} {...form} />;
}

function UserForm({ item, revision, busy, readOnly, onSave, onClose }: FormProps & { item: AccessUser | null }) {
  const [login, setLogin] = useState("");
  const [name, setName] = useState(item?.display_name ?? "");
  const [password, setPassword] = useState("");
  const [active, setActive] = useState(item?.is_active ?? true);

  function submit(event: FormEvent) {
    event.preventDefault();
    const payload = item ? { display_name: name, is_active: active } : { login, display_name: name, password };
    void onSave({ ...commandTarget("user", item?.id, revision), operation: item ? "update" : "create", payload });
  }

  return <form className="access-admin-form" onSubmit={submit}>
    <fieldset className="settings-detail-body access-form-fields" disabled={busy}>
      {item ? <p className="settings-muted">{item.login} · {providerLabel(item.provider)}</p>
        : <label>Логин<input value={login} onChange={(event) => setLogin(event.target.value)}
          required maxLength={128} autoComplete="off" spellCheck={false} /></label>}
      <label>Имя<input value={name} onChange={(event) => setName(event.target.value)} required maxLength={128} /></label>
      {!item && <label>Начальный пароль
        <input type="password" value={password} onChange={(event) => setPassword(event.target.value)}
          autoComplete="new-password" required minLength={12} maxLength={256} />
        <small>От 12 до 256 символов.</small>
      </label>}
      {item && <label className="access-admin-check">
        <input type="checkbox" checked={active} onChange={(event) => setActive(event.target.checked)} />Учётная запись активна
      </label>}
    </fieldset>
    <SettingsFormActions busy={busy} disabled={readOnly} onCancel={onClose} />
  </form>;
}

function PasswordResetForm({ item, revision, busy, readOnly, onSave, onClose }: FormProps & { item: AccessUser }) {
  const [password, setPassword] = useState("");

  function submit(event: FormEvent) {
    event.preventDefault();
    void onSave({ ...commandTarget("user", item.id, revision), operation: "reset_password", payload: { password } });
  }

  return <form className="access-admin-form" onSubmit={submit}>
    <fieldset className="settings-detail-body access-form-fields" disabled={busy}>
      <p className="settings-muted">После сброса прежние сеансы пользователя завершатся.</p>
      <label>Новый пароль
        <input type="password" value={password} onChange={(event) => setPassword(event.target.value)}
          autoComplete="new-password" required minLength={12} maxLength={256} />
        <small>От 12 до 256 символов.</small>
      </label>
    </fieldset>
    <SettingsFormActions busy={busy} disabled={readOnly} onCancel={onClose} submit="Сбросить пароль" />
  </form>;
}

function GroupForm({ item, revision, busy, readOnly, onSave, onClose }: FormProps & { item: AccessGroup | null }) {
  const [name, setName] = useState(item?.name ?? "");

  function submit(event: FormEvent) {
    event.preventDefault();
    void onSave({ ...commandTarget("group", item?.id, revision), operation: item ? "update" : "create", payload: { name } });
  }

  return <form className="access-admin-form" onSubmit={submit}>
    <fieldset className="settings-detail-body access-form-fields" disabled={busy}>
      <label>Название<input value={name} onChange={(event) => setName(event.target.value)} required maxLength={128} /></label>
    </fieldset>
    <SettingsFormActions busy={busy} disabled={readOnly} onCancel={onClose} />
  </form>;
}

type Choice = { id: string; name: string; detail?: string };

function ChoiceRows({ options, selected, onChange }: {
  options: Choice[];
  selected: string[];
  onChange: (selected: string[]) => void;
}) {
  return <div className="access-admin-choice-list">
    {options.map((option) => <label key={option.id} className="access-admin-check">
      <input type="checkbox" checked={selected.includes(option.id)}
        onChange={(event) => onChange(event.target.checked ? [...selected, option.id] : selected.filter((id) => id !== option.id))} />
      <SettingsRecordLabel name={option.name} detail={option.detail} />
    </label>)}
  </div>;
}

function Choices({ legend, options, selected, onChange, filterLabel }: {
  legend: string;
  options: Choice[];
  selected: string[];
  onChange: (value: string[]) => void;
  filterLabel: string;
}) {
  const [filter, setFilter] = useState("");
  const visible = options.filter((option) => matchesFilter(filter, option.name, option.detail));
  return <fieldset className="access-admin-choices">
    <legend>{legend}</legend>
    {options.length > 0 && <SettingsFilter label={filterLabel} value={filter} onChange={setFilter} />}
    <ChoiceRows options={visible} selected={selected} onChange={onChange} />
    {!visible.length && <p className="settings-empty">{filter ? "Совпадений нет." : "Нет доступных вариантов."}</p>}
  </fieldset>;
}

function RoleChoices({ legend, roles, selected, onChange }: {
  legend: string;
  roles: AccessRole[];
  selected: string[];
  onChange: (selected: string[]) => void;
}) {
  const [filter, setFilter] = useState("");
  const field = useRef<HTMLFieldSetElement>(null);
  const visible = roles.filter((role) => matchesFilter(filter, role.name, role.description));
  const names = new Map(roles.map((role) => [role.id, role.name]));

  return <fieldset ref={field} className="access-admin-choices role-choices">
    <legend>{legend}</legend>
    {selected.length > 0 && <ul className="settings-chip-list" aria-label="Выбранные роли" role="list">
      {selected.map((id) => <li className="settings-chip" key={id}>
        <span>{names.get(id) ?? id}</span>
        <button type="button" aria-label={`Снять роль «${names.get(id) ?? id}»`} onClick={() => {
          onChange(selected.filter((value) => value !== id));
          field.current?.querySelector<HTMLInputElement>("input[type='search']")?.focus();
        }}><X size={13} aria-hidden="true" /></button>
      </li>)}
    </ul>}
    {roles.length > 0 && <SettingsFilter label="Поиск по названию роли" value={filter} onChange={setFilter} />}
    <ChoiceRows options={visible.map((role) => ({ id: role.id, name: role.name, detail: role.builtin ? "Встроенная роль" : role.description }))}
      selected={selected} onChange={onChange} />
    {!visible.length && <p className="settings-empty">{filter ? "Совпадений нет." : "Нет доступных ролей."}</p>}
  </fieldset>;
}

function MembersForm({ item, catalog, revision, busy, readOnly, onSave, onClose }: FormProps & {
  item: AccessGroup;
  catalog: AccessCatalog;
}) {
  const [selected, setSelected] = useState(item.member_ids ?? []);

  function submit(event: FormEvent) {
    event.preventDefault();
    void onSave({ ...commandTarget("group", item.id, revision), operation: "set_members", payload: { user_ids: selected } });
  }

  return <form className="access-admin-form" onSubmit={submit}>
    <fieldset className="settings-detail-body access-form-fields" disabled={busy}>
      <Choices legend="Участники группы" filterLabel="Поиск по имени или логину"
        options={catalog.users.map(({ id, display_name, login, provider }) => ({
          id, name: display_name || login,
          detail: display_name && display_name !== login ? `${login} · ${providerLabel(provider)}` : providerLabel(provider),
        }))}
        selected={selected} onChange={setSelected} />
    </fieldset>
    <SettingsFormActions busy={busy} disabled={readOnly} onCancel={onClose} />
  </form>;
}

function AssignmentForm({ kind, item, catalog, revision, busy, readOnly, onSave, onClose }: FormProps & {
  kind: "user" | "group";
  item: AccessUser | AccessGroup;
  catalog: AccessCatalog;
}) {
  const user = kind === "user" ? item as AccessUser : null;
  const group = kind === "group" ? item as AccessGroup : null;
  const [selected, setSelected] = useState(user?.direct_role_ids ?? group?.role_ids ?? []);
  const savedUser = user && catalog.users.find((value) => value.id === user.id);
  const savedGroup = group && catalog.groups.find((value) => value.id === group.id);
  const saved = savedUser?.direct_role_ids ?? savedGroup?.role_ids ?? [];
  const roleNames = new Map(catalog.roles.map((role) => [role.id, role.name]));
  const added = selected.filter((id) => !saved.includes(id));
  const removed = saved.filter((id) => !selected.includes(id));
  const inherited = catalog.groups.filter((candidate) => savedUser?.group_ids?.includes(candidate.id) && candidate.role_ids?.length);

  function submit(event: FormEvent) {
    event.preventDefault();
    void onSave({ ...commandTarget(kind, item.id, revision), operation: "set_roles", payload: { role_ids: selected } });
  }

  return <form className="access-admin-form" onSubmit={submit}>
    <fieldset className="settings-detail-body access-form-fields" disabled={busy}>
      <RoleChoices legend={user ? "Прямые роли" : "Роли группы"} roles={catalog.roles} selected={selected} onChange={setSelected} />
      {savedUser && <section className="access-permission-area">
        <h4>Через группы</h4>
        {inherited.length ? <dl className="access-group-origins">{inherited.map((candidate) =>
          <div key={candidate.id}><dt>{candidate.name}</dt><dd>{candidate.role_ids?.map((id) => roleNames.get(id) ?? id).join(", ")}</dd></div>)}
        </dl> : <p className="settings-muted">Групповых ролей нет.</p>}
      </section>}
      {(added.length > 0 || removed.length > 0) && <section className="access-assignment-diff" aria-label="Изменения назначений">
        {added.length > 0 && <p><strong>Добавить</strong> {added.map((id) => roleNames.get(id) ?? id).join(", ")}</p>}
        {removed.length > 0 && <p><strong>Снять</strong> {removed.map((id) => roleNames.get(id) ?? id).join(", ")}</p>}
      </section>}
    </fieldset>
    <SettingsFormActions busy={busy} disabled={readOnly} onCancel={onClose} />
  </form>;
}

export function EffectivePermissions({ user, catalog }: { user: AccessUser; catalog: AccessCatalog }) {
  const roleNames = new Map(catalog.roles.map((role) => [role.id, role.name]));
  const groupNames = new Map(catalog.groups.map((group) => [group.id, group.name]));
  return <section className="settings-detail-body access-admin-effective" aria-label="Итоговые права">
    <h4>Итоговые права</h4>
    <p className="settings-muted">По сохранённым назначениям. Выберите право, чтобы увидеть его основания.</p>
    {user.effective_permissions?.length ? <PermissionGroups headingLevel="h5" permissions={user.effective_permissions.map(({ permission, sources }) => ({
      code: permission,
      origins: sources.map((source) => {
        const role = roleNames.get(source.role_id) ?? source.role_id;
        const group = source.group_id && (groupNames.get(source.group_id) ?? source.group_id);
        return { key: `${source.role_id}:${source.group_id ?? "direct"}`, label: `${group ? `Группа «${group}»` : "Напрямую"} — роль «${role}»` };
      }),
    }))} /> : <p className="settings-muted">Нет действующих прав.</p>}
  </section>;
}
