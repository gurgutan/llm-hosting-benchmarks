import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { SettingsSurface } from "./SettingsSurface";

function SearchAdmin({ permissions }: { permissions: string[] }) {
  return <SettingsSurface snapshot={{ enabled: true, session_id: null, user: null, permissions }} />;
}
import { authFetch } from "./sessionApi";
import type { SearchAdminSnapshot, SearchLimits } from "./searchAdminApi";

vi.mock("./sessionApi", () => ({ authFetch: vi.fn() }));
const fetchMock = vi.mocked(authFetch);
const limits: SearchLimits = {
  timeout_seconds: 10, max_query_range_seconds: 3600, max_page_offset: 0,
  search_deadline_seconds: 3.5, count_deadline_seconds: 2, aggregate_deadline_seconds: 4,
  max_aggregation_buckets: 100, max_response_bytes: 10000, max_concurrent: 4,
  max_queued: 8, max_concurrent_aggregates: null, aggregate_max_series: 100,
  aggregate_max_groups: 200, heavy_aggregate_max_range_seconds: 600,
  heavy_aggregate_max_concurrent: 1, heavy_aggregate_max_queued: 4,
};
const snapshot: SearchAdminSnapshot = {
  sources: [{ id: "logs", revision: 2, name: "Logs", base_url: "https://logs.example", auth_kind: "basic",
    account_id: "42", project_id: null, has_login: true, has_password: true, user_ids: ["u1"], group_ids: [] }],
  settings: { revision: 5, values: limits, apply: "immediate" },
  recipients: { users: [{ id: "u1", display_name: "Анна", provider: "local" }, { id: "u2", display_name: "Борис", provider: "local" }],
    groups: [{ id: "g1", name: "Операторы", provider: "local" }] },
};
const ok = (body: unknown = snapshot) => Response.json(body);
const saved = () => ok({ entity: "source", id: "logs", revision: 3 });
function postPayload() {
  const call = fetchMock.mock.calls.find(([, init]) => init?.method === "POST");
  if (!call) throw new Error("POST not sent");
  return JSON.parse(String(call[1]?.body)) as Record<string, unknown>;
}

beforeEach(() => fetchMock.mockReset());
afterEach(cleanup);

it("shows each permitted section independently and does not fetch without permission", async () => {
  const view = render(<SearchAdmin permissions={[]} />);
  expect(fetchMock).not.toHaveBeenCalled();
  fetchMock.mockResolvedValueOnce(ok({ sources: [], settings: { revision: 5, values: limits, apply: "immediate" }, recipients: null }));
  view.rerender(<SearchAdmin permissions={["settings.manage"]} />);
  expect(await screen.findByRole("heading", { name: "Параметры поиска и лимиты" })).toBeTruthy();
  expect(screen.queryByRole("tab", { name: "Источники" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Доступ к источникам" })).toBeNull();
});

it("assigns source access with a revision even without source management permission", async () => {
  fetchMock.mockResolvedValueOnce(ok({ ...snapshot, sources: [{ id: "logs", revision: 2, name: "Logs", user_ids: ["u1"], group_ids: [] }], settings: null }))
    .mockResolvedValueOnce(saved()).mockResolvedValueOnce(ok(snapshot));
  render(<SearchAdmin permissions={["source.grant"]} />);
  fireEvent.click(await screen.findByRole("button", { name: /^Logs / }));
  expect(screen.queryByRole("button", { name: "Подключение" })).toBeNull();
  expect(screen.queryByText("https://logs.example")).toBeNull();
  fireEvent.change(screen.getByRole("searchbox", { name: "Поиск получателей" }), { target: { value: "Борис" } });
  expect(screen.queryByRole("checkbox", { name: /^Анна/ })).toBeNull();
  fireEvent.click(screen.getByRole("checkbox", { name: /^Борис/ }));
  fireEvent.click(screen.getByRole("checkbox", { name: /^Операторы/ }));
  fireEvent.click(screen.getByRole("button", { name: "Сохранить доступ" }));
  await waitFor(() => expect(postPayload()).toEqual({ entity: "source", operation: "set_grants", id: "logs", revision: 2,
    payload: { user_ids: ["u1", "u2"], group_ids: ["g1"] } }));
  expect(fetchMock).toHaveBeenCalledWith("/api/v1/admin/search", expect.objectContaining({ cache: "no-store" }));
  expect(fetchMock).toHaveBeenCalledWith("/api/v1/admin/search", expect.objectContaining({
    method: "POST", headers: { "Content-Type": "application/json" },
  }));
  expect(screen.queryByRole("button", { name: "Добавить источник" })).toBeNull();
});

it("keeps credentials write-only, omits unchanged secrets and clears them on close", async () => {
  fetchMock.mockResolvedValueOnce(ok(snapshot)).mockResolvedValueOnce(saved()).mockResolvedValueOnce(ok(snapshot));
  render(<SearchAdmin permissions={["source.manage"]} />);
  fireEvent.click(await screen.findByRole("button", { name: /^Logs / }));
  const login = screen.getByLabelText(/Логин/) as HTMLInputElement;
  const password = screen.getByLabelText(/Пароль/) as HTMLInputElement;
  expect(login.type).toBe("password");
  expect(password.type).toBe("password");
  expect(login.value).toBe("");
  expect(password.value).toBe("");
  expect(screen.getByText(/Адрес и tenant изменить нельзя/)).toBeTruthy();
  fireEvent.change(login, { target: { value: "new-secret-login" } });
  fireEvent.click(screen.getByRole("button", { name: "Отмена" }));
  fireEvent.click(screen.getByRole("button", { name: /^Logs / }));
  expect((screen.getByLabelText(/Логин/) as HTMLInputElement).value).toBe("");
  fireEvent.change(screen.getByLabelText("Название"), { target: { value: "Logs 2" } });
  fireEvent.click(screen.getByRole("button", { name: "Сохранить" }));
  await waitFor(() => expect(postPayload()).toEqual({ entity: "source", operation: "update", id: "logs", revision: 2,
    payload: { name: "Logs 2", auth_kind: "basic" } }));
  await waitFor(() => expect(screen.queryByLabelText(/Пароль/)).toBeNull());
});

it("creates a source with Basic credentials and a new connection identity", async () => {
  fetchMock.mockResolvedValueOnce(ok({ ...snapshot, sources: [] })).mockResolvedValueOnce(saved()).mockResolvedValueOnce(ok(snapshot));
  render(<SearchAdmin permissions={["source.manage"]} />);
  fireEvent.click(await screen.findByRole("button", { name: "Добавить источник" }));
  fireEvent.change(screen.getByLabelText("Название"), { target: { value: "  Primary  " } });
  fireEvent.change(screen.getByLabelText("Адрес VictoriaLogs"), { target: { value: "https://new.example" } });
  fireEvent.change(screen.getByLabelText(/Account ID/), { target: { value: "tenant" } });
  fireEvent.change(screen.getByLabelText("Аутентификация"), { target: { value: "basic" } });
  fireEvent.change(screen.getByLabelText(/Логин/), { target: { value: "alice" } });
  fireEvent.change(screen.getByLabelText(/Пароль/), { target: { value: "secret" } });
  fireEvent.click(screen.getByRole("button", { name: "Сохранить" }));
  await waitFor(() => expect(postPayload()).toEqual({ entity: "source", operation: "create", payload: {
    name: "Primary", base_url: "https://new.example", auth_kind: "basic", account_id: "tenant", login: "alice", password: "secret",
  } }));
});

it("retains a conflicting draft until the user explicitly reloads", async () => {
  fetchMock.mockResolvedValueOnce(ok(snapshot)).mockResolvedValueOnce(Response.json({ error_details: { code: "SOURCE_REVISION" } }, { status: 409 }))
    .mockResolvedValueOnce(ok({ ...snapshot, sources: [{ ...snapshot.sources[0], revision: 3, name: "Updated" }] }));
  render(<SearchAdmin permissions={["source.manage"]} />);
  fireEvent.click(await screen.findByRole("button", { name: /^Logs / }));
  fireEvent.change(screen.getByLabelText("Название"), { target: { value: "Draft" } });
  fireEvent.click(screen.getByRole("button", { name: "Сохранить" }));
  expect((await screen.findByRole("alert")).textContent).toContain("Черновик остался в форме");
  expect((screen.getByLabelText("Название") as HTMLInputElement).value).toBe("Draft");
  fireEvent.click(screen.getByRole("button", { name: "Отменить черновик и обновить" }));
  expect(await screen.findByText("Updated")).toBeTruthy();
  expect(screen.queryByLabelText("Название")).toBeNull();
});

it("validates coupled queue limits and sends a complete settings object with revision", async () => {
  fetchMock.mockResolvedValueOnce(ok(snapshot)).mockResolvedValueOnce(ok({ entity: "settings", id: null, revision: 6 })).mockResolvedValueOnce(ok(snapshot));
  render(<SearchAdmin permissions={["settings.manage"]} />);
  const queue = await screen.findByLabelText(/Запросов в очереди источника/);
  fireEvent.change(queue, { target: { value: "" } });
  fireEvent.click(screen.getByRole("button", { name: "Сохранить параметры" }));
  expect(screen.getByRole("alert").textContent).toContain("задаются вместе");
  fireEvent.change(screen.getByLabelText(/Одновременных запросов к источнику/), { target: { value: "" } });
  fireEvent.click(screen.getByRole("button", { name: "Сохранить параметры" }));
  await waitFor(() => expect(postPayload()).toEqual({ entity: "settings", operation: "update", revision: 5,
    payload: { ...limits, max_concurrent: null, max_queued: null } }));
});

it("prevents further writes after a successful save if refreshing fails", async () => {
  fetchMock.mockResolvedValueOnce(ok(snapshot)).mockResolvedValueOnce(saved()).mockRejectedValueOnce(new Error("network"));
  render(<SearchAdmin permissions={["source.manage", "source.grant"]} />);
  fireEvent.click(await screen.findByRole("button", { name: /^Logs / }));
  fireEvent.click(screen.getByRole("button", { name: "Сохранить" }));
  expect((await screen.findByRole("alert")).textContent).toContain("Изменения сохранены, но обновить данные не удалось");
  expect((screen.getByRole("button", { name: "Добавить источник" }) as HTMLButtonElement).disabled).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: /^Logs / }));
  fireEvent.click(screen.getByRole("button", { name: "Доступ" }));
  expect(within(screen.getByRole("alert")).getByRole("button", { name: "Отменить черновик и обновить" })).toBeTruthy();
  expect((screen.getByRole("button", { name: "Сохранить доступ" }) as HTMLButtonElement).disabled).toBe(true);
});

it("does not show an untrusted server response in an error", async () => {
  fetchMock.mockResolvedValueOnce(new Response("secret upstream text", { status: 503 }));
  render(<SearchAdmin permissions={["source.manage"]} />);
  const alert = await screen.findByRole("alert");
  expect(alert.textContent).not.toContain("secret upstream text");
  expect(within(alert).getByRole("button", { name: "Повторить загрузку" })).toBeTruthy();
});

it("confirms deletion with the selected revision and explains a source in use", async () => {
  fetchMock.mockResolvedValueOnce(ok(snapshot)).mockResolvedValueOnce(Response.json({ error_details: { code: "SOURCE_IN_USE" } }, { status: 409 }));
  render(<SearchAdmin permissions={["source.manage"]} />);
  fireEvent.click(await screen.findByRole("button", { name: /^Logs / }));
  fireEvent.click(screen.getByText("Действия"));
  fireEvent.click(screen.getByRole("button", { name: "Удалить источник" }));
  expect(fetchMock).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByRole("button", { name: "Подтвердить удаление" }));
  expect((await screen.findByRole("alert")).textContent).toContain("используется в сохранённых workspace");
  expect(postPayload()).toEqual({ entity: "source", operation: "delete", id: "logs", revision: 2, payload: {} });
});

it("locks the form during a pending write and replaces it with the newly loaded settings", async () => {
  let resolveWrite!: (response: Response) => void;
  fetchMock.mockResolvedValueOnce(ok(snapshot)).mockImplementationOnce(() => new Promise((resolve) => { resolveWrite = resolve; }))
    .mockResolvedValueOnce(ok({ ...snapshot, settings: { revision: 6, values: { ...limits, timeout_seconds: 20 }, apply: "immediate" } }));
  render(<SearchAdmin permissions={["settings.manage"]} />);
  const timeout = await screen.findByLabelText("Тайм-аут источника, с") as HTMLInputElement;
  fireEvent.click(screen.getByRole("button", { name: "Сохранить параметры" }));
  await waitFor(() => expect(timeout.matches(":disabled")).toBe(true));
  resolveWrite(ok({ entity: "settings", id: null, revision: 6 }));
  await waitFor(() => expect((screen.getByLabelText("Тайм-аут источника, с") as HTMLInputElement).value).toBe("20"));
  expect(screen.getByText(/Версия настроек: 6/)).toBeTruthy();
});

it("requires refresh when a network failure leaves the write outcome unknown", async () => {
  fetchMock.mockResolvedValueOnce(ok(snapshot)).mockRejectedValueOnce(new Error("network"));
  render(<SearchAdmin permissions={["source.manage"]} />);
  fireEvent.click(await screen.findByRole("button", { name: /^Logs / }));
  fireEvent.click(screen.getByRole("button", { name: "Сохранить" }));
  const alert = await screen.findByRole("alert");
  expect(alert.textContent).toContain("Не удалось подтвердить сохранение");
  expect(screen.getByRole("button", { name: "Сохранить" }).matches(":disabled")).toBe(true);
  expect(within(alert).getByRole("button", { name: "Отменить черновик и обновить" })).toBeTruthy();
});

it("sanitizes an invalid successful response instead of displaying its contents", async () => {
  fetchMock.mockResolvedValueOnce(new Response("private data", { status: 200 }));
  render(<SearchAdmin permissions={["source.manage"]} />);
  const alert = await screen.findByRole("alert");
  expect(alert.textContent).not.toContain("private data");
  expect(within(alert).getByRole("button", { name: "Повторить загрузку" })).toBeTruthy();
});

it("preserves the settings draft, reviews a version conflict and saves only after rebasing", async () => {
  const latest = { ...snapshot, settings: { revision: 6, values: {
    ...limits, timeout_seconds: 30, max_query_range_seconds: 7200,
  }, apply: "immediate" as const } };
  fetchMock.mockResolvedValueOnce(ok(snapshot))
    .mockResolvedValueOnce(Response.json({ error_details: { code: "SOURCE_REVISION" } }, { status: 409 }))
    .mockResolvedValueOnce(ok(latest))
    .mockResolvedValueOnce(ok({ entity: "settings", revision: 7 }))
    .mockResolvedValueOnce(ok(latest));
  render(<SearchAdmin permissions={["settings.manage"]} />);
  const timeout = await screen.findByLabelText("Тайм-аут источника, с") as HTMLInputElement;
  fireEvent.change(timeout, { target: { value: "20" } });
  fireEvent.click(screen.getByRole("button", { name: "Сохранить параметры" }));
  await screen.findByText("Параметры изменились в другом сеансе. Черновик сохранён.");
  expect(timeout.value).toBe("20");
  expect(screen.getByRole("button", { name: "Сохранить параметры" }).matches(":disabled")).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: "Загрузить актуальные параметры" }));
  expect(await screen.findByText("Изменено в обеих версиях")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Перенести правки на актуальную версию" }));
  expect(timeout.value).toBe("20");
  expect((screen.getByLabelText("Максимальный диапазон запроса, с") as HTMLInputElement).value).toBe("7200");
  const posts = () => fetchMock.mock.calls.filter(([, init]) => init?.method === "POST");
  expect(posts()).toHaveLength(1);
  fireEvent.click(screen.getByRole("button", { name: "Сохранить параметры" }));
  await waitFor(() => expect(posts()).toHaveLength(2));
  expect(JSON.parse(String(posts()[1][1]?.body))).toEqual({
    entity: "settings", operation: "update", revision: 6,
    payload: { ...limits, timeout_seconds: 20, max_query_range_seconds: 7200 },
  });
});
