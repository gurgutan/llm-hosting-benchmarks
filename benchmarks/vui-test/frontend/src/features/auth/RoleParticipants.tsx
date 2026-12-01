import { LockKeyhole, UserRound, UsersRound } from "lucide-react";

import type { AccessCatalog } from "./accessAdminApi";
import { SettingsRecordLabel } from "./SettingsUi";

type Participants = { users: Set<string>; direct: Set<string>; groups: Set<string> };

export function roleParticipants(catalog: AccessCatalog) {
  const byRole = new Map(catalog.roles.map((role) => [role.id, {
    users: new Set<string>(), direct: new Set<string>(), groups: new Set<string>(),
  }]));
  for (const user of catalog.users) {
    for (const roleId of user.direct_role_ids ?? []) {
      const participants = byRole.get(roleId);
      participants?.users.add(user.id);
      participants?.direct.add(user.id);
    }
  }
  for (const group of catalog.groups) {
    for (const roleId of group.role_ids ?? []) {
      const participants = byRole.get(roleId);
      participants?.groups.add(group.id);
      for (const userId of group.member_ids ?? []) participants?.users.add(userId);
    }
  }
  return byRole;
}

const plural = new Intl.PluralRules("ru");

export function userCount(count: number) {
  const form = plural.select(count);
  return `${count} ${form === "one" ? "пользователь" : form === "few" ? "пользователя" : "пользователей"}`;
}

export function BuiltinRoleBadge() {
  return <span className="settings-chip role-builtin"><LockKeyhole size={12} aria-hidden="true" />Встроенная</span>;
}

export function RoleParticipants({ catalog, participants }: { catalog: AccessCatalog; participants: Participants }) {
  const direct = catalog.users.filter((user) => participants.direct.has(user.id));
  const groups = catalog.groups.filter((group) => participants.groups.has(group.id));
  return <div className="settings-detail-body role-participants">
    <p className="role-participants-total">{userCount(participants.users.size)} с назначением</p>
    <section><h4>Прямые назначения</h4>
      {direct.length ? <ul role="list">
        {direct.map((user) => <li key={user.id}><UserRound size={15} aria-hidden="true" />
          <SettingsRecordLabel name={user.display_name || user.login}
            detail={user.display_name && user.display_name !== user.login ? user.login : undefined} />
        </li>)}
      </ul> : <p className="settings-muted">Нет прямых назначений.</p>}
    </section>
    <section><h4>Через группы</h4>
      {groups.length ? <ul role="list">
        {groups.map((group) => <li key={group.id}><UsersRound size={15} aria-hidden="true" />
          <SettingsRecordLabel name={group.name} detail={userCount(group.member_ids?.length ?? 0)} />
        </li>)}
      </ul> : <p className="settings-muted">Нет назначений через группы.</p>}
    </section>
  </div>;
}
