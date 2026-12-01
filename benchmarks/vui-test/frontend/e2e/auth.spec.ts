import { expect, test, type BrowserContext, type Page, type Route } from "@playwright/test";

type Snapshot = {
  enabled: boolean;
  user: { id: string; login: string; display_name: string; provider: string } | null;
  session_id: string | null;
  permissions: string[];
};
const anonymous: Snapshot = { enabled: true, user: null, session_id: null, permissions: [] };
const authenticated = (name: string): Snapshot => ({
  enabled: true,
  user: { id: `user-${name}`, login: name, display_name: name, provider: "local" },
  session_id: `session-${name}`,
  permissions: name === "empty" ? [] : name === "ordinary" ? ["search.read", "workspace.read", "future.audit"] : ["search.read", "workspace.read", "user.manage"],
});

async function mockServer(context: BrowserContext) {
  let session: Snapshot = anonymous;
  let expired = false;
  let refreshes = 0;
  let passwordChanges = 0;
  const range = { start: "2026-09-03T09:45:00Z", end: "2026-09-03T10:00:00Z" };
  await context.route("**/api/v1/**", async (route: Route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (path === "/api/v1/auth/session") return route.fulfill({ json: expired ? anonymous : session });
    if (path === "/api/v1/auth/access") {
      expect(request.headers()["x-vui-session"]).toBe(session.session_id);
      if (expired || !session.session_id) return route.fulfill({ status: 401, json: {} });
      return route.fulfill({ json: {
        permissions: ["search.read", "workspace.read", "future.audit"],
        roles: [
          { id: "00000000-0000-0000-0000-000000000001", name: "Читатель", group_id: null, group_name: null, permissions: ["search.read", "future.audit"] },
          { id: "00000000-0000-0000-0000-000000000001", name: "Читатель", group_id: "00000000-0000-0000-0000-000000000002", group_name: "Команда А", permissions: ["search.read", "workspace.read"] },
        ],
      } });
    }
    if (path.startsWith("/api/v1/auth/")) {
      expect(request.headers()["x-vui-request"]).toBe("1");
      const expected = request.headers()["x-vui-session"];
      if (!path.endsWith("/login") && expected && session.session_id && expected !== session.session_id) {
        return route.fulfill({ status: 409, json: { error_details: { code: "AUTH_SESSION_CHANGED" } } });
      }
      if (path.endsWith("/login")) {
        const body = request.postDataJSON() as { login: string; password: string };
        if (body.password !== "synthetic-password") return route.fulfill({ status: 401, json: {} });
        session = authenticated(body.login); expired = false;
        return route.fulfill({ json: session });
      }
      if (path.endsWith("/refresh")) {
        refreshes += 1;
        if (!session.session_id) return route.fulfill({ status: 401, json: {} });
        expired = false;
        return route.fulfill({ json: session });
      }
      if (path.endsWith("/logout")) { session = anonymous; return route.fulfill({ status: 204 }); }
      if (path.endsWith("/password")) {
        passwordChanges += 1; session = anonymous;
        return route.fulfill({ status: 204 });
      }
    }
    const expected = request.headers()["x-vui-session"];
    if (expected && session.session_id && expected !== session.session_id) {
      return route.fulfill({ status: 409, json: { error_details: { code: "AUTH_SESSION_CHANGED" } } });
    }
    if (expired || !session.session_id) return route.fulfill({ status: 401, json: {} });
    if (path === "/api/v1/version") return route.fulfill({ json: { backend_version: "test" } });
    if (path === "/api/v1/sources") return route.fulfill({ json: { sources: [{ id: "fixture", name: "Тестовый" }], default_source_id: "fixture" } });
    if (path === "/api/v1/streams") return route.fulfill({ json: { source_id: "fixture", revision: "1", streams: [] } });
    if (path === "/api/v1/workspaces") return route.fulfill({ json: { workspaces: [] } });
    if (path === "/api/v1/admin/access") return route.fulfill({ json: { users: [], groups: [], roles: [], permissions: [] } });
    const fixture = { request_id: "test", source_id: "fixture", resolved_time_range: range, warnings: [], timings_ms: { total: 1, logs: 1, hits: 1 } };
    if (path.endsWith("/page")) return route.fulfill({ json: { ...fixture, logs: [{ _time: range.end, _msg: "Событие пользователя A" }], has_next: false } });
    if (path.endsWith("/hits")) return route.fulfill({ json: { ...fixture, hits: { timestamps: [range.start], values: [1], total: 1 } } });
    if (path.endsWith("/fields")) return route.fulfill({ json: { ...fixture, fields: ["_time", "_msg"] } });
    if (path.endsWith("/field-values")) return route.fulfill({ json: { ...fixture, values: [], truncated: false } });
    if (path.endsWith("/aggregate")) {
      const body = request.postDataJSON() as { widgets: { widget_id: string }[] };
      return route.fulfill({ json: { ...fixture, results: body.widgets.map(({ widget_id }) => ({ status: "ready", widget_id, rows: [], truncated: false })) } });
    }
    return route.fulfill({ json: fixture });
  });
  return {
    expire: () => { expired = true; },
    revoke: () => { expired = true; session = anonymous; },
    switchUser: (name: string) => { session = authenticated(name); expired = false; },
    refreshes: () => refreshes,
    passwordChanges: () => passwordChanges,
  };
}

async function signIn(page: Page, name: string) {
  await page.getByLabel("Логин").fill(name);
  await page.getByLabel("Пароль", { exact: true }).fill("synthetic-password");
  await page.getByRole("button", { name: "Войти", exact: true }).click();
  await expect(page.getByLabel("LogsQL запрос")).toBeVisible();
}

function accountTrigger(page: Page) {
  return page.getByRole("button", { name: /^Меню аккаунта:/ });
}

async function selectAccountAction(page: Page, name: string) {
  await accountTrigger(page).click();
  await page.getByRole("menuitem", { name, exact: true }).click();
}

test("requires login and clears the previous user's search on logout", async ({ page, context }) => {
  await mockServer(context);
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Вход в VUI" })).toBeVisible();
  await expect(page.getByLabel("LogsQL запрос")).toHaveCount(0);
  await page.getByLabel("Логин").fill("a");
  await page.getByLabel("Пароль", { exact: true }).fill("incorrect-password");
  await page.getByRole("button", { name: "Войти", exact: true }).click();
  await expect(page.getByRole("alert")).toContainText("Неверный логин или пароль");
  await expect(page.getByLabel("Пароль", { exact: true })).toHaveValue("");
  await signIn(page, "a");
  await page.getByLabel("LogsQL запрос").fill("private-query-a");
  await page.getByRole("button", { name: "Найти", exact: true }).click();
  await expect(page.getByText("Событие пользователя A", { exact: true })).toBeVisible();
  await selectAccountAction(page, "Выйти");
  await expect(page.getByRole("heading", { name: "Вход в VUI" })).toBeVisible();
  expect(new URL(page.url()).hash).toBe("");
  await signIn(page, "b");
  await expect(page.getByLabel("LogsQL запрос")).not.toHaveValue("private-query-a");
  await expect(page.getByText("Событие пользователя A", { exact: true })).toHaveCount(0);
  const storage = await page.evaluate(() => JSON.stringify({ local: { ...localStorage }, session: { ...sessionStorage } }));
  expect(storage).not.toContain("synthetic-password");
});

test("refreshes an expired access cookie once for parallel requests and closes a revoked session", async ({ page, context }) => {
  const server = await mockServer(context);
  await page.goto("/");
  await signIn(page, "a");
  const initial = server.refreshes();
  server.expire();
  await page.getByRole("button", { name: "Найти", exact: true }).click();
  await expect(page.getByText("Событие пользователя A", { exact: true })).toBeVisible();
  expect(server.refreshes() - initial).toBe(1);
  server.revoke();
  await page.getByRole("button", { name: "Найти", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Вход в VUI" })).toBeVisible();
  await expect(page.getByText("Событие пользователя A", { exact: true })).toHaveCount(0);
});

test("validates a local password change and revokes the current session on success", async ({ page, context }) => {
  const server = await mockServer(context);
  await page.route("**/api/v1/auth/password", async (route) => {
    if (route.request().postDataJSON().current_password === "incorrect-password") {
      return route.fulfill({ status: 400, json: { error_details: { code: "AUTH_PASSWORD" } } });
    }
    return route.fallback();
  });
  await page.goto("/");
  await signIn(page, "a");
  await selectAccountAction(page, "Изменить пароль");
  await expect(page.getByRole("heading", { name: "Изменить пароль" })).toBeFocused();
  await expect(page.getByText(/активные сеансы завершатся/)).toBeVisible();
  await page.keyboard.press("Tab");
  const current = page.getByLabel("Текущий пароль", { exact: true });
  const replacement = page.getByLabel("Новый пароль", { exact: true });
  const confirmation = page.getByLabel("Повторите новый пароль", { exact: true });
  const save = page.getByRole("form", { name: "Смена локального пароля" }).getByRole("button", { name: "Изменить пароль" });
  await expect(current).toBeFocused();
  await expect(replacement).toHaveAttribute("autocomplete", "new-password");
  await current.fill("incorrect-password");
  await replacement.fill("replacement-password");
  await page.getByRole("button", { name: "Показать новый пароль", exact: true }).click();
  await expect(replacement).toHaveAttribute("type", "text");
  await page.getByRole("button", { name: "Скрыть новый пароль", exact: true }).click();
  await expect(replacement).toHaveAttribute("type", "password");
  await confirmation.fill("mismatched-password");
  await save.click();
  await expect(confirmation).toBeFocused();
  await expect(confirmation).toHaveAttribute("aria-invalid", "true");
  expect(server.passwordChanges()).toBe(0);
  await confirmation.fill("replacement-password");
  await save.click();
  await expect(current).toBeFocused();
  await expect(current).toHaveAccessibleDescription("Текущий пароль не подтверждён.");
  await expect(replacement).toHaveValue("replacement-password");
  await current.fill("synthetic-password");
  await save.click();
  await expect(page.getByText("Пароль изменён. Войдите снова.")).toBeVisible();
  expect(server.passwordChanges()).toBe(1);
  await expect(page.getByLabel("LogsQL запрос")).toHaveCount(0);
});

test("keeps an unsaved search while opening password and management screens", async ({ page, context }) => {
  await mockServer(context);
  await page.goto("/");
  await signIn(page, "a");
  await page.getByLabel("LogsQL запрос").fill("unsaved-draft");
  await selectAccountAction(page, "Изменить пароль");
  await page.getByRole("button", { name: "Отмена" }).click();
  await expect(accountTrigger(page)).toBeFocused();
  await expect(page.getByLabel("LogsQL запрос")).toHaveValue("unsaved-draft");
  await page.getByRole("button", { name: "Управление", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Управление приложением" })).toBeVisible();
  await page.getByRole("button", { name: "Поиск", exact: true }).click();
  await expect(page.getByLabel("LogsQL запрос")).toHaveValue("unsaved-draft");
});

test("shows a regular user their effective permissions and both role assignments", async ({ page, context }) => {
  await mockServer(context);
  let release!: () => void;
  const waiting = new Promise<void>((resolve) => { release = resolve; });
  await page.route("**/api/v1/auth/access", async (route) => {
    await waiting;
    await route.fallback().catch(() => {});
  });
  await page.goto("/");
  await signIn(page, "ordinary");
  await expect(page.getByRole("button", { name: "Управление", exact: true })).toHaveCount(0);
  await page.getByLabel("LogsQL запрос").fill("unsaved-draft");
  const account = accountTrigger(page);
  await account.focus();
  await account.press("Enter");
  await expect(page.getByRole("menuitem", { name: "Профиль" })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(account).toBeFocused();
  await account.press("ArrowDown");
  await page.keyboard.press("ArrowDown");
  await expect(page.getByRole("menuitem", { name: "Мои права" })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("heading", { name: "Мои права" })).toBeFocused();
  await expect(page.getByText("Загрузка прав…")).toBeAttached();
  release();
  const effective = page.getByRole("region", { name: "Итоговые права" });
  await expect(effective.getByText("Поиск и просмотр результатов")).toBeVisible();
  await expect(effective.getByText("Просмотр workspace")).toBeVisible();
  await expect(effective.getByText("future.audit")).toBeVisible();
  await expect(effective.getByText("Экспорт результатов", { exact: true }).locator("..")).toHaveText(/Нет права/);
  await expect(page.getByRole("region", { name: "Доступные источники" })).toContainText("Тестовый");
  const roles = page.getByRole("region", { name: "Основания прав" }).locator(".own-access-roles > li");
  await expect(roles).toHaveCount(1);
  await expect(roles.first()).toContainText("Читатель");
  await expect(roles.first()).toContainText("Назначена напрямую");
  await expect(roles.first()).toContainText("Через группу «Команда А»");
  await expect(page.getByText("Поиск и просмотр результатов", { exact: true })).toHaveCount(1);
  await effective.getByText("Поиск и просмотр результатов", { exact: true }).click();
  const origins = effective.locator("details[open]");
  await expect(origins.getByText("Напрямую — роль «Читатель»")).toBeVisible();
  await expect(origins.getByText("Группа «Команда А» — роль «Читатель»")).toBeVisible();
  await selectAccountAction(page, "Профиль");
  await expect(page.getByRole("heading", { name: "Профиль", exact: true })).toBeFocused();
  await expect(page.getByRole("region", { name: "Учётная запись" })).toContainText("ordinary");
  await page.getByRole("button", { name: "Изменить пароль" }).click();
  await page.getByRole("button", { name: "Отмена" }).click();
  await expect(page.getByRole("heading", { name: "Профиль", exact: true })).toBeFocused();
  await page.getByRole("button", { name: "Поиск", exact: true }).click();
  await expect(page.getByLabel("LogsQL запрос")).toHaveValue("unsaved-draft");
});

test("offers a retry and an empty access summary to a user without roles", async ({ page, context }) => {
  await mockServer(context);
  let failed = true;
  await page.route("**/api/v1/auth/access", async (route) => {
    if (failed) return route.fulfill({ status: 503, json: {} });
    return route.fulfill({ json: { permissions: [], roles: [] } });
  });
  await page.goto("/");
  await signIn(page, "empty");
  await selectAccountAction(page, "Мои права");
  await expect(page.getByRole("alert")).toContainText("Не удалось загрузить права");
  failed = false;
  await page.getByRole("button", { name: "Повторить загрузку" }).click();
  await expect(page.getByText("Нет действующих прав.")).toBeVisible();
  await expect(page.getByText("Нет назначенных ролей.")).toBeVisible();
  await expect(page.getByRole("region", { name: "Доступные источники" })).toContainText("требуется право на поиск");
});

test("rebuilds the UI when the server detects another user's session", async ({ page, context }) => {
  const server = await mockServer(context);
  await page.goto("/");
  await signIn(page, "a");
  await page.getByLabel("LogsQL запрос").fill("private-query-a");
  server.switchUser("b");
  await page.getByRole("button", { name: "Найти", exact: true }).click();
  await expect(accountTrigger(page)).toHaveAccessibleName("Меню аккаунта: b");
  await expect(page.getByLabel("LogsQL запрос")).not.toHaveValue("private-query-a");
  await expect(page.getByText("Событие пользователя A", { exact: true })).toHaveCount(0);
});

test("closes an event tab on logout and does not expose it to the next session", async ({ page, context }) => {
  await mockServer(context);
  await page.goto("/");
  await signIn(page, "a");
  const eventPage = await context.newPage();
  await eventPage.goto("/#event");
  await eventPage.evaluate(() => {
    sessionStorage.setItem("vui:event:fixture", JSON.stringify({ __vui_event_transfer: 1, session_id: "session-a", event: { _msg: "секрет события A" } }));
    location.replace("/#event=fixture");
  });
  await expect(eventPage.getByText("секрет события A")).toBeVisible();
  await selectAccountAction(page, "Выйти");
  await expect(eventPage.getByRole("heading", { name: "Вход в VUI" })).toBeVisible();
  await signIn(page, "b");
  await expect(eventPage.getByText("Событие недоступно.", { exact: false })).toBeVisible();
  await expect(eventPage.getByText("секрет события A")).toHaveCount(0);
});

test("checks an idle event tab when it regains focus", async ({ page, context }) => {
  const server = await mockServer(context);
  await page.goto("/");
  await signIn(page, "a");
  const eventPage = await context.newPage();
  await eventPage.goto("/#event");
  await eventPage.evaluate(() => {
    sessionStorage.setItem("vui:event:fixture", JSON.stringify({ __vui_event_transfer: 1, session_id: "session-a", event: { _msg: "событие отозванного сеанса" } }));
    location.replace("/#event=fixture");
  });
  await expect(eventPage.getByText("событие отозванного сеанса")).toBeVisible();
  server.revoke();
  await eventPage.bringToFront();
  await eventPage.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect(eventPage.getByRole("heading", { name: "Вход в VUI" })).toBeVisible();
  await expect(eventPage.getByText("событие отозванного сеанса")).toHaveCount(0);
});
