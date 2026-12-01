import { Check, ChevronDown, Minus } from "lucide-react";
import { useState, type FormEvent } from "react";

import type { AccessCatalog, AccessCommand, AccessRole } from "./accessAdminApi";
import { groupPermissions } from "./PermissionGroups";
import { permissionName } from "./permissionName";
import { matchesFilter, SettingsFilter, SettingsFormActions, SettingsTable } from "./SettingsUi";

const resources: Record<string, string> = {
  search: "Поиск", source: "Источники", workspace: "Workspace", user: "Пользователи",
  group: "Группы", role: "Роли", assignment: "Назначения ролей", settings: "Параметры поиска",
};
const actions = [
  { id: "read", name: "Просмотр" },
  { id: "create", name: "Создание" },
  { id: "update", name: "Изменение" },
  { id: "delete", name: "Удаление" },
  { id: "export", name: "Экспорт" },
  { id: "manage", name: "Управление" },
  { id: "grant", name: "Выдать доступ", label: <>Выдать<br />доступ</> },
  { id: "all", name: "Все объекты", label: <>Все<br />объекты</> },
  { id: "other", name: "Другое" },
] as const;
type MatrixAction = typeof actions[number]["id"];

function matrixCell(code: string): { row: string; action: MatrixAction } {
  const [resource, action, ...suffix] = code.split(".");
  if (!Object.hasOwn(resources, resource) || suffix.length) return { row: code, action: "other" };
  if (action === "share" || action === "grant") return { row: resources[resource], action: "grant" };
  if (action === "admin" || action === "all") return { row: resources[resource], action: "all" };
  const column = actions.find((item) => item.id === action && item.id !== "other");
  return column ? { row: resources[resource], action: column.id } : { row: code, action: "other" };
}

type MatrixProps = {
  codes: string[];
  selected: string[];
  onChange?: (selected: string[]) => void;
};

function PermissionMatrix({ codes, selected, onChange }: MatrixProps) {
  const [filter, setFilter] = useState("");
  const [collapsed, setCollapsed] = useState<string[]>([]);
  const selectedSet = new Set(selected);
  const visible = codes.filter((code) => matchesFilter(filter, permissionName(code), code, matrixCell(code).row));
  const shownActions = new Set(codes.map((code) => matrixCell(code).action));
  const columns = actions.filter((action) => shownActions.has(action.id));
  const groups = groupPermissions(visible, (code) => code);

  function setPermissions(items: string[], checked: boolean) {
    const changed = new Set(items);
    onChange?.(checked ? [...new Set([...selected, ...items])] : selected.filter((code) => !changed.has(code)));
  }

  return <section className="role-matrix" aria-label="Права роли">
    <div className="role-matrix-tools">
      <SettingsFilter label="Поиск по названию или коду права" value={filter} onChange={setFilter} />
      <span className="settings-muted">Выбрано {selected.length} из {codes.length}</span>
    </div>
    {groups.length ? <SettingsTable className="role-permission-table" label="Матрица прав">
      <thead><tr>
        <th scope="col">Ресурс</th>
        {columns.map((column) => <th key={column.id} scope="col" aria-label={column.name}>
          {"label" in column ? column.label : column.name}
        </th>)}
      </tr></thead>
      {groups.map(({ name, items }) => {
        const open = Boolean(filter.trim()) || !collapsed.includes(name);
        const rows = new Map<string, Map<MatrixAction, string>>();
        for (const code of items) {
          const cell = matrixCell(code);
          const row = rows.get(cell.row) ?? new Map();
          // A new permission sharing an existing cell still needs its own control.
          if (row.has(cell.action)) rows.set(code, new Map([[cell.action, code]]));
          else { row.set(cell.action, code); rows.set(cell.row, row); }
        }
        return <tbody key={name}>
          <tr className="role-permission-group"><th colSpan={columns.length + 1} scope="rowgroup">
            <div className="role-permission-group-tools">
              <button type="button" className="role-permission-toggle" aria-expanded={open}
                disabled={Boolean(filter.trim())}
                onClick={() => setCollapsed(open ? [...collapsed, name] : collapsed.filter((value) => value !== name))}>
                <ChevronDown size={14} aria-hidden="true" />{name}
              </button>
              {open && onChange && <div className="role-permission-actions">
                <button type="button" aria-label={`Выбрать всё: ${name}`} onClick={() => setPermissions(items, true)}>Выбрать всё</button>
                <button type="button" aria-label={`Сбросить: ${name}`} onClick={() => setPermissions(items, false)}>Сбросить</button>
              </div>}
            </div>
          </th></tr>
          {open && [...rows].map(([name, cells]) => <tr key={name}>
            <th scope="row">{name}</th>
            {columns.map(({ id }) => {
              const code = cells.get(id);
              return <td key={id}>{code ? <PermissionCell code={code} checked={selectedSet.has(code)} onChange={
                onChange && ((checked) => setPermissions([code], checked))
              } /> : <span className="role-matrix-na" aria-label="Неприменимо">—</span>}</td>;
            })}
          </tr>)}
        </tbody>;
      })}
    </SettingsTable> : <p className="settings-empty">{codes.length ? "Совпадений нет." : "Нет доступных прав."}</p>}
  </section>;
}

function PermissionCell({ code, checked, onChange }: { code: string; checked: boolean; onChange?: (checked: boolean) => void }) {
  if (onChange) return <label className="role-permission-cell" title={permissionName(code)}>
    <input type="checkbox" aria-label={permissionName(code)} checked={checked}
      onChange={(event) => onChange(event.target.checked)} />
  </label>;

  return <span className={checked ? "permission-granted" : "permission-absent"} title={permissionName(code)}>
    {checked ? <Check size={16} aria-hidden="true" /> : <Minus size={13} aria-hidden="true" />}
    <span className="sr-only">{permissionName(code)} — {checked ? "Разрешено" : "Нет права"}</span>
  </span>;
}

export function RoleForm({ role, catalog, editable, revision, busy, readOnly, onSave, onClose }: {
  role: AccessRole | null;
  catalog: AccessCatalog;
  editable: boolean;
  revision?: number;
  busy: boolean;
  readOnly: boolean;
  onSave: (command: AccessCommand) => Promise<void>;
  onClose: () => void;
}) {
  const [name, setName] = useState(role?.name ?? "");
  const [description, setDescription] = useState(role?.description ?? "");
  const [selected, setSelected] = useState(role?.permissions ?? []);
  const [cloneId, setCloneId] = useState("");
  const codes = [...new Set([...catalog.permissions, ...(role?.permissions ?? []), ...selected])];

  function clone(id: string) {
    setCloneId(id);
    const source = catalog.roles.find((item) => item.id === id);
    setDescription(source?.description ?? "");
    setSelected(source?.permissions ?? []);
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || readOnly) return;
    void onSave({
      entity: "role", operation: role ? "update" : "create",
      ...(role ? { id: role.id, revision } : {}),
      payload: { name, description, permissions: selected },
    });
  }

  if (!editable && role) return <div className="settings-detail-body">
    <p className="settings-muted">{role.builtin ? "Встроенная роль с фиксированным составом прав." : "Только чтение."}</p>
    {role.description && <p>{role.description}</p>}
    <PermissionMatrix codes={codes} selected={selected} />
  </div>;

  return <form className="access-admin-form" onSubmit={submit}>
    <fieldset className="settings-detail-body access-form-fields" disabled={busy}>
      {!role && catalog.roles.length > 0 && <label>Клонировать из роли
        <select value={cloneId} onChange={(event) => clone(event.target.value)}>
          <option value="">Пустая роль</option>
          {catalog.roles.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
        </select>
      </label>}
      <label>Название<input value={name} onChange={(event) => setName(event.target.value)} required maxLength={128} /></label>
      <label>Описание<textarea value={description} onChange={(event) => setDescription(event.target.value)} maxLength={512} rows={2} /></label>
      <PermissionMatrix codes={codes} selected={selected} onChange={setSelected} />
    </fieldset>
    <SettingsFormActions busy={busy} disabled={readOnly} onCancel={onClose} />
  </form>;
}
