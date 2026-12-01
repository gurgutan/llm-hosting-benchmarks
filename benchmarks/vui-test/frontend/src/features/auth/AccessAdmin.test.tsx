import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { SettingsSurface } from "./SettingsSurface";
import type { AccessCatalog } from "./accessAdminApi";
import { authFetch } from "./sessionApi";

vi.mock("./sessionApi", () => ({ authFetch: vi.fn() }));

function AccessAdmin({ permissions }: { permissions: string[] }) {
  return <SettingsSurface snapshot={{ enabled: true, session_id: null, user: null, permissions }} />;
}

function openUser() {
  fireEvent.click(screen.getByRole("button", { name: /^Иван / }));
}

function openReset() {
  openUser();
  fireEvent.click(screen.getByText("Действия"));
  fireEvent.click(screen.getByRole("button", { name: "Сбросить пароль" }));
}

const all = ["user.manage", "group.manage", "role.manage", "assignment.manage"];
const catalog: AccessCatalog = {
  users: [{ id: "u1", login: "ivan", display_name: "Иван", provider: "local", is_active: true, revision: 2, group_ids: ["g1"], direct_role_ids: ["r1"], effective_permissions: [
    { permission: "search.read", sources: [{ role_id: "r1", group_id: null }, { role_id: "r1", group_id: "g1" }] },
  ] }],
  groups: [{ id: "g1", name: "Команда", provider: "local", revision: 3, member_ids: ["u1"], role_ids: ["r1"] }],
  roles: [
    { id: "r1", name: "Читатель", description: "Поиск", builtin: null, revision: 4, permissions: ["search.read"] },
    { id: "r2", name: "Администратор", description: "", builtin: "administrator", revision: 1, permissions: ["search.read", "role.manage"] },
  ],
  permissions: ["search.read", "search.export", "role.manage"],
};
const response = (data: unknown = catalog) => Response.json(data);
const post = (index: number) => {
  const call = vi.mocked(authFetch).mock.calls.filter(([, init]) => init?.method === "POST")[index];
  return JSON.parse(String(call[1]?.body)) as Record<string, unknown>;
};

beforeEach(() => {
  vi.mocked(authFetch).mockReset().mockImplementation(async () => response());
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

it("offers only authorized categories and keeps built-in roles read-only", async () => {
  render(<AccessAdmin permissions={["role.manage"]} />);
  await screen.findByText("Читатель");
  expect(screen.queryByRole("tab", { name: "Пользователи" })).toBeNull();
  expect(screen.queryByRole("tab", { name: "Группы" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Удалить роль Администратор" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: /^Администратор / }));
  expect(screen.getByText("Встроенная роль с фиксированным составом прав.")).toBeTruthy();
  expect(screen.getByText("Управление ролями — Разрешено")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Участники" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Сохранить" })).toBeNull();
});

it("creates a user with a write-only password and clears it when the form closes or saves", async () => {
  render(<AccessAdmin permissions={["user.manage"]} />);
  await screen.findByText("Иван");
  fireEvent.click(screen.getByRole("button", { name: "Создать пользователя" }));
  fireEvent.change(screen.getByLabelText("Логин"), { target: { value: "test-user" } });
  fireEvent.change(screen.getByLabelText("Имя"), { target: { value: "Тест" } });
  const password = screen.getByLabelText(/Начальный пароль/) as HTMLInputElement;
  expect(password.autocomplete).toBe("new-password");
  fireEvent.change(password, { target: { value: "synthetic-pass-1" } });
  fireEvent.click(screen.getByRole("button", { name: "Сохранить" }));
  await waitFor(() => expect(post(0)).toEqual({ entity: "user", operation: "create", payload: { login: "test-user", display_name: "Тест", password: "synthetic-pass-1" } }));
  await screen.findByRole("status");
  expect(screen.queryByLabelText(/Начальный пароль/)).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Создать пользователя" }));
  expect((screen.getByLabelText(/Начальный пароль/) as HTMLInputElement).value).toBe("");
  fireEvent.change(screen.getByLabelText(/Начальный пароль/), { target: { value: "another-password" } });
  fireEvent.click(screen.getByRole("button", { name: "Отмена" }));
  fireEvent.click(screen.getByRole("button", { name: "Создать пользователя" }));
  expect((screen.getByLabelText(/Начальный пароль/) as HTMLInputElement).value).toBe("");
});

it("retains a conflicting draft, reloads the revision and retries only on explicit save", async () => {
  vi.mocked(authFetch)
    .mockResolvedValueOnce(response())
    .mockResolvedValueOnce(Response.json({ error_details: { code: "ACCESS_REVISION" } }, { status: 409 }))
    .mockResolvedValueOnce(response({ ...catalog, users: [{ ...catalog.users[0], revision: 5, display_name: "Новое имя на сервере" }] }))
    .mockResolvedValueOnce(response({ id: "u1", revision: 6 }))
    .mockResolvedValueOnce(response());
  render(<AccessAdmin permissions={all} />);
  await screen.findByText("Иван");
  openUser();
  fireEvent.change(screen.getByLabelText("Имя"), { target: { value: "Мой черновик" } });
  fireEvent.click(screen.getByRole("button", { name: "Сохранить" }));
  await screen.findByText(/Запись была изменена/);
  expect((screen.getByLabelText("Имя") as HTMLInputElement).value).toBe("Мой черновик");
  fireEvent.click(screen.getByRole("button", { name: "Обновить данные" }));
  await screen.findByText("Новое имя на сервере");
  expect((screen.getByLabelText("Имя") as HTMLInputElement).value).toBe("Мой черновик");
  expect(vi.mocked(authFetch).mock.calls.filter(([, init]) => init?.method === "POST")).toHaveLength(1);
  fireEvent.click(screen.getByRole("button", { name: "Сохранить" }));
  await waitFor(() => expect(post(1)).toEqual({ entity: "user", operation: "update", id: "u1", revision: 5, payload: { display_name: "Мой черновик", is_active: true } }));
});

it("edits group membership and direct assignments while displaying all effective sources", async () => {
  render(<AccessAdmin permissions={all} />);
  await screen.findByText("Иван");
  openUser();
  fireEvent.click(screen.getByRole("button", { name: "Итоговые права" }));
  const effective = screen.getByRole("region", { name: "Итоговые права" });
  fireEvent.click(within(effective).getByText("Поиск и просмотр результатов", { exact: true }));
  expect(within(effective).getByText("Напрямую — роль «Читатель»")).toBeTruthy();
  expect(within(effective).getByText("Группа «Команда» — роль «Читатель»")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: /^Роли$/ }));
  fireEvent.click(screen.getByRole("checkbox", { name: /Читатель/ }));
  expect(screen.getByRole("region", { name: "Изменения назначений" }).textContent).toContain("Снять Читатель");
  fireEvent.click(screen.getByRole("button", { name: "Сохранить" }));
  await waitFor(() => expect(post(0)).toEqual({ entity: "user", operation: "set_roles", id: "u1", revision: 2, payload: { role_ids: [] } }));
  await screen.findByRole("status");
  fireEvent.click(screen.getByRole("tab", { name: "Группы" }));
  fireEvent.click(await screen.findByRole("button", { name: /^Команда / }));
  fireEvent.click(screen.getByRole("button", { name: "Участники" }));
  fireEvent.click(screen.getByRole("checkbox", { name: /Иван/ }));
  fireEvent.click(screen.getByRole("button", { name: "Сохранить" }));
  await waitFor(() => expect(post(1)).toEqual({ entity: "group", operation: "set_members", id: "g1", revision: 3, payload: { user_ids: [] } }));
});

it("assigns a role to a group without granting group management", async () => {
  render(<AccessAdmin permissions={["assignment.manage"]} />);
  await screen.findByText("Иван");
  fireEvent.click(screen.getByRole("tab", { name: "Группы" }));
  expect(screen.queryByRole("button", { name: "Создать группу" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Участники" })).toBeNull();
  fireEvent.click(await screen.findByRole("button", { name: /^Команда / }));
  fireEvent.click(screen.getByRole("checkbox", { name: /Администратор/ }));
  fireEvent.click(screen.getByRole("button", { name: "Сохранить" }));
  await waitFor(() => expect(post(0)).toEqual({ entity: "group", operation: "set_roles", id: "g1", revision: 3, payload: { role_ids: ["r1", "r2"] } }));
});

it("confirms removal of a direct administrator assignment before writing", async () => {
  vi.mocked(authFetch).mockResolvedValue(response({
    ...catalog, users: [{ ...catalog.users[0], direct_role_ids: ["r1", "r2"] }],
  }));
  render(<AccessAdmin permissions={all} />);
  await screen.findByText("Иван");
  openUser();
  fireEvent.click(screen.getByRole("button", { name: /^Роли$/ }));
  fireEvent.click(screen.getByRole("button", { name: "Снять роль «Администратор»" }));
  fireEvent.click(screen.getByRole("button", { name: "Сохранить" }));
  const dialog = screen.getByRole("dialog", { name: "Снять роль «Администратор» у «Иван»?" });
  expect(within(dialog).getByText(/другие назначения/)).toBeTruthy();
  fireEvent.click(within(dialog).getByRole("button", { name: "Отмена" }));
  expect(vi.mocked(authFetch).mock.calls.filter(([, init]) => init?.method === "POST")).toHaveLength(0);
  fireEvent.click(screen.getByRole("button", { name: "Сохранить" }));
  fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Снять роль" }));
  await waitFor(() => expect(post(0)).toEqual({
    entity: "user", operation: "set_roles", id: "u1", revision: 2, payload: { role_ids: ["r1"] },
  }));
});

it("creates a custom role using only selected catalog permissions", async () => {
  render(<AccessAdmin permissions={["role.manage"]} />);
  await screen.findByText("Читатель");
  fireEvent.click(screen.getByRole("button", { name: "Создать роль" }));
  fireEvent.change(screen.getByLabelText("Название"), { target: { value: "Экспортёр" } });
  fireEvent.change(screen.getByLabelText("Описание"), { target: { value: "Выгрузка" } });
  fireEvent.click(screen.getByRole("checkbox", { name: /Экспорт результатов/ }));
  fireEvent.click(screen.getByRole("button", { name: "Сохранить" }));
  await waitFor(() => expect(post(0)).toEqual({ entity: "role", operation: "create", payload: { name: "Экспортёр", description: "Выгрузка", permissions: ["search.export"] } }));
});

it("shows the last-administrator rejection without discarding the pending change", async () => {
  vi.mocked(authFetch).mockResolvedValueOnce(response()).mockResolvedValueOnce(Response.json({
    error_message: "private server detail", error_details: { code: "ACCESS_LAST_ADMIN" },
  }, { status: 409 }));
  render(<AccessAdmin permissions={["user.manage"]} />);
  await screen.findByText("Иван");
  openUser();
  const active = screen.getByRole("checkbox", { name: "Учётная запись активна" }) as HTMLInputElement;
  fireEvent.click(active);
  fireEvent.click(screen.getByRole("button", { name: "Сохранить" }));
  const dialog = screen.getByRole("dialog", { name: "Заблокировать «Иван»?" });
  expect(within(dialog).getByText(/активные сеансы завершатся/)).toBeTruthy();
  expect(vi.mocked(authFetch).mock.calls.filter(([, init]) => init?.method === "POST")).toHaveLength(0);
  fireEvent.click(within(dialog).getByRole("button", { name: "Заблокировать" }));
  await screen.findByText(/Нельзя лишить систему последнего активного локального администратора/);
  expect(active.checked).toBe(false);
  expect(screen.queryByText("private server detail")).toBeNull();
});

it("resets an existing user's password without retaining it when the form is reopened", async () => {
  render(<AccessAdmin permissions={["user.manage"]} />);
  await screen.findByText("Иван");
  openReset();
  const input = screen.getByLabelText(/Новый пароль/) as HTMLInputElement;
  expect(input.autocomplete).toBe("new-password");
  fireEvent.change(input, { target: { value: "another-synthetic-password" } });
  fireEvent.click(screen.getByRole("button", { name: /^Сбросить пароль$/ }));
  await waitFor(() => expect(post(0)).toEqual({ entity: "user", operation: "reset_password", id: "u1", revision: 2, payload: { password: "another-synthetic-password" } }));
  await screen.findByRole("status");
  openReset();
  expect((screen.getByLabelText(/Новый пароль/) as HTMLInputElement).value).toBe("");
});

it("closes a draft and reloads the filtered catalog when administrative permissions change", async () => {
  const { rerender } = render(<AccessAdmin permissions={["user.manage"]} />);
  await screen.findByText("Иван");
  openReset();
  fireEvent.change(screen.getByLabelText(/Новый пароль/), { target: { value: "synthetic-password" } });
  rerender(<AccessAdmin permissions={["group.manage"]} />);
  await screen.findByText("Команда");
  expect(screen.queryByLabelText(/Новый пароль/)).toBeNull();
  expect(screen.queryByRole("tab", { name: "Пользователи" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: /^Команда / }));
  expect(screen.getByRole("button", { name: "Участники" })).toBeTruthy();
  expect(vi.mocked(authFetch).mock.calls.filter(([, init]) => !init?.method)).toHaveLength(2);
});

it("reports that an assigned role cannot be deleted", async () => {
  vi.mocked(authFetch).mockResolvedValueOnce(response()).mockResolvedValueOnce(Response.json({ error_details: { code: "ACCESS_ASSIGNED" } }, { status: 409 }));
  render(<AccessAdmin permissions={["role.manage"]} />);
  await screen.findByText("Читатель");
  fireEvent.click(screen.getByRole("button", { name: /^Читатель$/ }));
  fireEvent.click(screen.getByText("Действия"));
  fireEvent.click(screen.getByRole("button", { name: "Удалить роль" }));
  fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Подтвердить удаление" }));
  await screen.findByText(/Роль назначена пользователю или группе/);
  expect(post(0)).toEqual({ entity: "role", operation: "delete", id: "r1", revision: 4, payload: {} });
});
