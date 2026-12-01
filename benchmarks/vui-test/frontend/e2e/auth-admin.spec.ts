import { expect, test } from "@playwright/test";

test("access administration creates roles, memberships and independent assignments", async ({ page }) => {
  type Role = { id: string; name: string; description: string; builtin: "administrator" | null; revision: number; permissions: string[] };
  type Group = { id: string; name: string; provider: string; revision: number; member_ids: string[]; role_ids: string[] };
  type User = { id: string; login: string; display_name: string; provider: string; is_active: boolean; revision: number; direct_role_ids: string[] };
  const rolePermissions = [
    "search.read", "search.export", "source.all", "source.manage", "source.grant",
    "workspace.read", "workspace.create", "workspace.update", "workspace.delete", "workspace.share", "workspace.admin",
    "user.manage", "group.manage", "role.manage", "assignment.manage", "settings.manage",
  ];
  const roles: Role[] = [{ id: "admin-role", name: "Администратор", description: "", builtin: "administrator", revision: 1, permissions: rolePermissions }];
  const groups: Group[] = [];
  const users: User[] = [{ id: "another-user", login: "long-platform-operator-account", provider: "local", is_active: false,
    display_name: "Дежурный инженер платформенной команды с расширенной зоной ответственности", revision: 1,
    direct_role_ids: ["admin-role"] }];
  const permissions = ["user.manage", "group.manage", "role.manage", "assignment.manage", "source.grant"];
  await page.route("**/api/v1/version", (route) => route.fulfill({ json: { backend_version: "test" } }));
  await page.route("**/api/v1/sources", (route) => route.fulfill({ json: { default_source_id: null, sources: [] } }));
  await page.route("**/api/v1/auth/session", (route) => route.fulfill({ json: {
    enabled: true, user: { id: "admin", login: "admin", display_name: "Администратор", provider: "local" }, session_id: "session-1", permissions,
  } }));
  await page.route("**/api/v1/admin/search", (route) => route.fulfill({ json: {
    sources: [{ id: "primary", revision: 1, name: "Primary", user_ids: [], group_ids: [] }],
    recipients: { users, groups }, settings: null,
  } }));
  await page.route("**/api/v1/admin/access", async (route) => {
    const request = route.request();
    if (request.method() === "GET") {
      const resolvedUsers = users.map((user) => {
        const memberGroups = groups.filter((group) => group.member_ids.includes(user.id));
        const sources = new Map<string, { role_id: string; group_id: string | null }[]>();
        function add(roleId: string, groupId: string | null) {
          for (const permission of roles.find((role) => role.id === roleId)?.permissions ?? []) {
            sources.set(permission, [...sources.get(permission) ?? [], { role_id: roleId, group_id: groupId }]);
          }
        }
        user.direct_role_ids.forEach((role) => add(role, null));
        memberGroups.forEach((group) => group.role_ids.forEach((role) => add(role, group.id)));
        return { ...user, group_ids: memberGroups.map((group) => group.id), effective_permissions: [...sources].map(([permission, found]) => ({ permission, sources: found })) };
      });
      await route.fulfill({ json: { users: resolvedUsers, groups, roles, permissions: rolePermissions } });
      return;
    }
    const command = request.postDataJSON();
    if (command.entity === "user" && command.operation === "create") {
      users.push({ id: "user-1", login: command.payload.login, display_name: command.payload.display_name, provider: "local", is_active: true, revision: 1, direct_role_ids: [] });
    } else if (command.entity === "group" && command.operation === "create") {
      groups.push({ id: "group-1", name: command.payload.name, provider: "local", revision: 1, member_ids: [], role_ids: [] });
    } else if (command.entity === "role" && command.operation === "create") {
      roles.push({ id: "role-1", name: command.payload.name, description: command.payload.description, builtin: null, revision: 1, permissions: command.payload.permissions });
    } else if (command.entity === "group" && command.operation === "set_members") {
      const group = groups.find((item) => item.id === command.id)!;
      group.member_ids = command.payload.user_ids; group.revision++;
    } else if (command.entity === "group" && command.operation === "set_roles") {
      const group = groups.find((item) => item.id === command.id)!;
      group.role_ids = command.payload.role_ids; group.revision++;
    } else if (command.entity === "user" && command.operation === "set_roles") {
      const user = users.find((item) => item.id === command.id)!;
      user.direct_role_ids = command.payload.role_ids; user.revision++;
    } else throw new Error(`Unexpected access operation: ${command.entity}.${command.operation}`);
    await route.fulfill({ json: { id: command.id ?? "created", revision: 1 } });
  });
  await page.goto("/");
  await page.getByRole("button", { name: "Управление" }).click();
  await expect(page.getByRole("heading", { name: "Пользователи", exact: true })).toBeVisible();

  await page.getByRole("button", { name: "Создать пользователя" }).click();
  await page.getByLabel("Логин", { exact: true }).fill("test-user");
  await page.getByLabel("Имя", { exact: true }).fill("Тестовый пользователь");
  await page.getByLabel("Начальный пароль").fill("synthetic-password");
  await page.getByRole("button", { name: "Сохранить", exact: true }).click();
  await expect(page.getByText("Тестовый пользователь", { exact: true })).toBeVisible();
  await expect(page.getByLabel("Начальный пароль")).toHaveCount(0);

  await page.getByRole("tab", { name: "Роли", exact: true }).click();
  const builtin = page.getByRole("button", { name: /^Администратор · Встроенная/ });
  await builtin.click();
  await expect(page.getByText("Встроенная роль с фиксированным составом прав.")).toBeVisible();
  await expect(page.getByRole("table", { name: "Матрица прав" })).toBeVisible();
  await expect(page.getByRole("checkbox")).toHaveCount(0);
  await page.setViewportSize({ width: 320, height: 650 });
  const matrix = page.getByRole("region", { name: "Матрица прав" });
  await matrix.focus();
  await expect(matrix).toBeFocused();
  expect(await matrix.evaluate((node) => node.scrollWidth > node.clientWidth)).toBe(true);
  await matrix.press("ArrowRight");
  await expect.poll(() => matrix.evaluate((node) => node.scrollLeft)).toBeGreaterThan(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
  await page.setViewportSize({ width: 1280, height: 720 });
  const createRole = page.getByRole("button", { name: "Создать роль" });
  await createRole.click();
  const drawer = page.getByRole("dialog", { name: "Новая роль" });
  await expect(drawer).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(createRole).toBeFocused();
  await createRole.click();
  await drawer.getByLabel("Клонировать из роли").selectOption("admin-role");
  await drawer.getByLabel("Название").fill("Читатель");
  await drawer.getByLabel("Описание").fill("Тестовая роль");
  await expect(drawer.getByRole("checkbox", { name: /Поиск и просмотр результатов/ })).toBeChecked();
  await drawer.getByRole("searchbox").fill("search.export");
  await drawer.getByRole("button", { name: "Сбросить: Поиск" }).click();
  await drawer.getByRole("searchbox").clear();
  await expect(drawer.getByRole("checkbox", { name: /Поиск и просмотр результатов/ })).toBeChecked();
  await expect(drawer.getByRole("checkbox", { name: /Экспорт результатов/ })).not.toBeChecked();
  await drawer.getByRole("button", { name: "Сбросить: Источники" }).click();
  await drawer.getByRole("button", { name: "Сбросить: Рабочие пространства" }).click();
  await drawer.getByRole("button", { name: "Сбросить: Администрирование" }).click();
  await drawer.getByRole("button", { name: "Сохранить", exact: true }).click();
  await expect(page.getByText("Читатель", { exact: true })).toBeVisible();
  expect(roles[1].permissions).toEqual(["search.read"]);
  await expect(page.getByRole("button", { name: "Удалить роль Администратор" })).toHaveCount(0);

  await page.getByRole("tab", { name: "Группы", exact: true }).click();
  await page.getByRole("button", { name: "Создать группу" }).click();
  await page.getByLabel("Название").fill("Команда");
  await page.getByRole("button", { name: "Сохранить", exact: true }).click();
  const team = page.getByRole("button", { name: /^Команда / });
  await team.click();
  await page.getByRole("button", { name: "Участники", exact: true }).click();
  await page.getByRole("checkbox", { name: /Тестовый пользователь/ }).check();
  await page.getByRole("button", { name: "Сохранить", exact: true }).click();
  await team.click();
  await page.getByRole("button", { name: "Роли", exact: true }).click();
  await page.getByRole("checkbox", { name: /Читатель/ }).check();
  await page.getByRole("button", { name: "Сохранить", exact: true }).click();

  await page.getByRole("tab", { name: "Пользователи", exact: true }).click();
  const user = page.getByRole("button", { name: /^Тестовый пользователь / });
  const userRoles = page.getByRole("button", { name: "Роли", exact: true });
  const effectiveTab = page.getByRole("button", { name: "Итоговые права", exact: true });
  await user.click();
  await userRoles.click();
  await page.getByRole("checkbox", { name: /Читатель/ }).check();
  await page.getByRole("button", { name: "Сохранить", exact: true }).click();
  await user.click();
  await effectiveTab.click();
  const effective = page.getByRole("region", { name: "Итоговые права" });
  const origin = effective.getByText("Поиск и просмотр результатов", { exact: true });
  await origin.click();
  await expect(effective.getByText("Напрямую — роль «Читатель»")).toBeVisible();
  await expect(effective.getByText("Группа «Команда» — роль «Читатель»")).toBeVisible();
  await page.getByRole("tab", { name: "Роли", exact: true }).click();
  await page.getByRole("button", { name: /^Читатель · 1 пользователь$/ }).click();
  await page.getByRole("button", { name: "Участники", exact: true }).click();
  await expect(page.getByText("1 пользователь с назначением")).toBeVisible();
  await expect(page.getByText("Прямые назначения", { exact: true })).toBeVisible();
  await expect(page.getByText("Команда", { exact: true })).toBeVisible();
  await page.getByRole("tab", { name: "Пользователи", exact: true }).click();
  await user.click();
  await userRoles.click();
  await page.getByRole("checkbox", { name: /Читатель/ }).uncheck();
  await expect(page.getByRole("region", { name: "Изменения назначений" })).toContainText("Снять Читатель");
  await page.getByRole("button", { name: "Сохранить", exact: true }).click();
  await page.reload();
  await page.getByRole("button", { name: "Управление" }).click();
  await user.click();
  await effectiveTab.click();
  await origin.click();
  await expect(effective.getByText("Группа «Команда» — роль «Читатель»")).toBeVisible();
  await expect(effective.getByText("Напрямую — роль «Читатель»")).toHaveCount(0);
  const filter = page.getByRole("searchbox", { name: "Поиск по имени или логину" });
  const detail = page.getByRole("heading", { name: "Пользователь · Тестовый пользователь" });
  const back = page.getByRole("button", { name: "К списку: Пользователи" });
  await back.click();
  const longUser = page.getByRole("button", { name: /^Дежурный инженер платформенной команды/ });
  await longUser.click();
  const wideTable = page.getByRole("region", { name: "Каталог пользователей" });
  expect(await wideTable.evaluate((node) => node.scrollWidth === node.clientWidth)).toBe(true);
  const longRow = longUser.getByText("long-platform-operator-account", { exact: true });
  const longName = (await longUser.getByText("Дежурный инженер платформенной команды с расширенной зоной ответственности", { exact: true }).boundingBox())!;
  const longLogin = (await longRow.boundingBox())!;
  const userCell = (await longUser.boundingBox())!;
  expect(longLogin.y).toBeGreaterThan(longName.y);
  expect(longLogin.x + longLogin.width).toBeLessThanOrEqual(userCell.x + userCell.width);
  await back.click();
  await page.getByLabel("Фильтр по роли").selectOption("role-1");
  await page.getByLabel("Фильтр по группе").selectOption("group-1");
  await page.getByLabel("Фильтр по статусу").selectOption("blocked");
  await expect(page.getByText("По этим фильтрам никого не найдено.")).toBeVisible();
  await page.getByLabel("Фильтр по статусу").selectOption("active");
  await page.getByRole("button", { name: "Статус" }).click();
  const sort = page.getByRole("columnheader", { name: "Статус" });
  for (const width of [1280, 1120, 664, 320]) {
    await page.setViewportSize({ width, height: 650 });
    await filter.fill("test-user");
    const createUser = page.getByRole("button", { name: "Создать пользователя" });
    expect((await createUser.boundingBox())?.height).toBeLessThan(36);
    await user.focus();
    await user.press("Enter");
    await expect(detail).toBeFocused();
    const table = page.getByRole("region", { name: "Каталог пользователей" });
    if (width === 1280) {
      await expect(table).toBeVisible();
      const profile = page.getByRole("region", { name: "Пользователь · Тестовый пользователь" });
      expect((await table.boundingBox())!.width).toBeGreaterThan((await profile.boundingBox())!.width);
      expect(await table.evaluate((node) => node.scrollWidth === node.clientWidth)).toBe(true);
      const name = (await user.getByText("Тестовый пользователь", { exact: true }).boundingBox())!;
      const login = (await user.getByText("test-user", { exact: true }).boundingBox())!;
      expect(login.x).toBeGreaterThan(name.x + name.width);
      expect(login.y).toBeLessThan(name.y + name.height);
    } else await expect(table).toBeHidden();
    if (width === 320) {
      const actions = page.getByText("Действия", { exact: true });
      await actions.click();
      const resetPassword = page.getByRole("button", { name: "Сбросить пароль" });
      await expect(resetPassword).toBeInViewport({ ratio: 1 });
      await actions.click();
    }
    await userRoles.click();
    await expect(page.getByRole("button", { name: "Сохранить", exact: true })).toBeInViewport();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
    await back.press("Enter");
    await expect(user).toBeFocused();
    await expect(filter).toHaveValue("test-user");
    await expect(page.getByLabel("Фильтр по роли")).toHaveValue("role-1");
    await expect(sort).toHaveAttribute("aria-sort", "ascending");
  }
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.getByRole("tab", { name: "Источники", exact: true }).click();
  await page.getByRole("button", { name: "Primary primary", exact: true }).click();
  const recipient = page.getByRole("checkbox", { name: /^Тестовый пользователь Локальный$/ });
  await expect(recipient).toBeVisible();
  const recipientLabel = recipient.locator("..");
  expect((await recipientLabel.boundingBox())!.height).toBeLessThan(36);
  const recipientName = (await recipientLabel.getByText("Тестовый пользователь", { exact: true }).boundingBox())!;
  const provider = (await recipientLabel.getByText("Локальный", { exact: true }).boundingBox())!;
  expect(provider.x).toBeGreaterThan(recipientName.x + recipientName.width);
  expect(provider.y).toBeLessThan(recipientName.y + recipientName.height);
  await page.getByRole("button", { name: "Поиск", exact: true }).click();
  const management = page.getByRole("button", { name: "Управление", exact: true });
  await management.focus();
  await management.press("Enter");
  await expect(page.getByRole("heading", { name: "Управление приложением" })).toBeFocused();
});
