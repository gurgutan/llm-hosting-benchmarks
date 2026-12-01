import { Database, Settings2, Shield, UserRound, UsersRound } from "lucide-react";

import type { AccessSection } from "./AccessAdmin";
import type { SearchSection } from "./SearchAdmin";

export type ManagementSection = AccessSection | SearchSection;

export const managementGroups = [
  { name: "Доступ", sections: [
    { id: "users", name: "Пользователи", Icon: UserRound, permissions: ["user.manage", "assignment.manage"] },
    { id: "groups", name: "Группы", Icon: UsersRound, permissions: ["group.manage", "assignment.manage"] },
    { id: "roles", name: "Роли", Icon: Shield, permissions: ["role.manage", "assignment.manage"] },
  ] },
  { name: "Данные", sections: [
    { id: "sources", name: "Источники", Icon: Database, permissions: ["source.manage", "source.grant"] },
    { id: "settings", name: "Параметры поиска", Icon: Settings2, permissions: ["settings.manage"] },
  ] },
] satisfies { name: string; sections: { id: ManagementSection; name: string; Icon: typeof Shield; permissions: string[] }[] }[];

export function canOpenManagement(permissions: readonly string[]) {
  return managementGroups.some((group) => group.sections.some((section) =>
    section.permissions.some((permission) => permissions.includes(permission))));
}
