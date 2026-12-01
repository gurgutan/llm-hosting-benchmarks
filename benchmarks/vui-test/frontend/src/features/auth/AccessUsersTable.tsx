import { ArrowDown, ArrowDownUp, ArrowUp } from "lucide-react";
import { useState, type MouseEvent } from "react";

import { accountInitials } from "./AccountMenu";
import type { AccessCatalog, AccessUser } from "./accessAdminApi";
import { matchesFilter, SettingsFilter, SettingsRecordLabel, SettingsTable } from "./SettingsUi";

type Sort = "name" | "status";
type Direction = "ascending" | "descending";
const collator = new Intl.Collator("ru", { numeric: true, sensitivity: "base" });

export function AccessUsersTable({ catalog, showRoles, showGroups, selected, busy, onOpen }: {
  catalog: AccessCatalog;
  showRoles: boolean;
  showGroups: boolean;
  selected?: string;
  busy: boolean;
  onOpen: (user: AccessUser, event: MouseEvent<HTMLButtonElement>) => void;
}) {
  const [query, setQuery] = useState("");
  const [roleFilter, setRoleFilter] = useState("");
  const [groupFilter, setGroupFilter] = useState("");
  const [statusFilter, setStatusFilter] = useState("");
  const [sort, setSort] = useState<{ by: Sort; direction: Direction }>({ by: "name", direction: "ascending" });
  const roles = new Map(catalog.roles.map((role) => [role.id, role]));
  const groups = new Map(catalog.groups.map((group) => [group.id, group]));

  const rows = catalog.users.map((user) => {
    const memberships = (user.group_ids ?? []).flatMap((id) => groups.get(id) ?? []);
    const roleIds = new Set([...(user.direct_role_ids ?? []), ...memberships.flatMap((group) => group.role_ids ?? [])]);
    return { user, memberships, roleIds };
  }).filter(({ user, roleIds }) => matchesFilter(query, user.login, user.display_name) &&
    (!roleFilter || roleIds.has(roleFilter)) &&
    (!groupFilter || user.group_ids?.includes(groupFilter)) &&
    (!statusFilter || user.is_active === (statusFilter === "active")));

  rows.sort(({ user: a }, { user: b }) => {
    const name = collator.compare(a.display_name || a.login, b.display_name || b.login) || collator.compare(a.login, b.login);
    const order = sort.by === "status" ? Number(b.is_active) - Number(a.is_active) || name : name;
    return sort.direction === "ascending" ? order : -order;
  });

  function sortHeader(by: Sort, label: string) {
    const direction = sort.by === by ? sort.direction : undefined;
    const SortIcon = direction === "ascending" ? ArrowUp : direction === "descending" ? ArrowDown : ArrowDownUp;
    return <th scope="col" className={by === "status" ? "user-table-status" : undefined} aria-sort={direction}>
      <button type="button" onClick={() => setSort({ by, direction: direction === "ascending" ? "descending" : "ascending" })}>
        {label}<SortIcon size={13} aria-hidden="true" />
      </button>
    </th>;
  }

  if (!catalog.users.length) return <p className="settings-empty">Пользователей пока нет.</p>;
  const filtered = Boolean(query.trim() || roleFilter || groupFilter || statusFilter);

  return <>
    <div className="user-table-tools">
      <SettingsFilter label="Поиск по имени или логину" value={query} onChange={setQuery} />
      <div className="user-table-filters">
        {showRoles && <label><span className="sr-only">Фильтр по роли</span>
          <select value={roleFilter} onChange={(event) => setRoleFilter(event.target.value)}>
            <option value="">Все роли</option>
            {catalog.roles.map((role) => <option key={role.id} value={role.id}>{role.name}</option>)}
          </select>
        </label>}
        {showGroups && <label><span className="sr-only">Фильтр по группе</span>
          <select value={groupFilter} onChange={(event) => setGroupFilter(event.target.value)}>
            <option value="">Все группы</option>
            {catalog.groups.map((group) => <option key={group.id} value={group.id}>{group.name}</option>)}
          </select>
        </label>}
        <label><span className="sr-only">Фильтр по статусу</span>
          <select value={statusFilter} onChange={(event) => setStatusFilter(event.target.value)}>
            <option value="">Все статусы</option>
            <option value="active">Активные</option>
            <option value="blocked">Заблокированные</option>
          </select>
        </label>
        {filtered && <button type="button" className="settings-back" onClick={() => {
          setQuery(""); setRoleFilter(""); setGroupFilter(""); setStatusFilter("");
        }}>Сбросить фильтры</button>}
      </div>
    </div>
    {rows.length ? <SettingsTable label="Каталог пользователей" className="access-user-table">
      <thead><tr>
        {sortHeader("name", "Пользователь")}
        {showRoles && <th scope="col" className="user-table-roles">Роли</th>}
        {showGroups && <th scope="col" className="user-table-groups">Группы</th>}
        {sortHeader("status", "Статус")}
      </tr></thead>
      <tbody>{rows.map(({ user, memberships, roleIds }) => <tr key={user.id} data-selected={selected === user.id}>
        <th scope="row"><button type="button" className="user-table-record" disabled={busy}
          aria-expanded={selected === user.id} onClick={(event) => onOpen(user, event)}>
          <span className="account-avatar" aria-hidden="true">{accountInitials(user.display_name || user.login)}</span>
          <SettingsRecordLabel name={user.display_name || user.login}
            detail={user.display_name && user.login !== user.display_name ? user.login : undefined} />
        </button></th>
        {showRoles && <td><CellTags items={[...roleIds].flatMap((id) => roles.get(id) ?? [])} /></td>}
        {showGroups && <td><CellTags items={memberships} /></td>}
        <td><span className="user-status" data-active={user.is_active}>{user.is_active ? "Активен" : "Заблокирован"}</span></td>
      </tr>)}</tbody>
    </SettingsTable> : <p className="settings-empty">По этим фильтрам никого не найдено.</p>}
  </>;
}

function CellTags({ items }: { items: { id: string; name: string }[] }) {
  return items.length ? <ul className="settings-chip-list" role="list">
    {items.map(({ id, name }) => <li className="settings-chip" key={id}>{name}</li>)}
  </ul> : <span className="settings-muted">—</span>;
}
