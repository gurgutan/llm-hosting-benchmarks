const permissionNames: Record<string, string> = {
  "search.read": "Поиск и просмотр результатов", "search.export": "Экспорт результатов",
  "workspace.read": "Просмотр workspace", "workspace.create": "Создание workspace",
  "workspace.update": "Изменение workspace", "workspace.delete": "Удаление workspace",
  "workspace.share": "Предоставление доступа к workspace", "workspace.admin": "Управление всеми workspace",
  "source.all": "Доступ ко всем источникам", "source.manage": "Управление источниками",
  "source.grant": "Предоставление доступа к источникам", "user.manage": "Управление пользователями",
  "group.manage": "Управление группами и членством", "role.manage": "Управление ролями",
  "assignment.manage": "Назначение ролей", "settings.manage": "Управление настройками поиска",
};

export const knownPermissions = Object.keys(permissionNames);

export function permissionName(permission: string): string {
  return Object.hasOwn(permissionNames, permission) ? permissionNames[permission] : permission;
}
