import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

import { WorkspaceAccess } from "./WorkspaceAccess";
import { WorkspaceCatalogError, type WorkspaceCatalogApi } from "./catalogApi";

afterEach(() => { cleanup(); window.history.replaceState({}, "", "/"); });

it("allows an owner to grant a group access and keeps changes after a revision conflict", async () => {
  const initial = { owner_id: "owner", revision: 3, grants: [
    { type: "user" as const, id: "user-1", name: "Анна", provider: "local", level: "read" as const },
  ] };
  const updated = { owner_id: "owner", revision: 7, grants: [
    { type: "group" as const, id: "group-1", name: "Дежурные", provider: "local", level: "edit" as const },
  ] };
  const updateAccess = vi.fn().mockRejectedValueOnce(new WorkspaceCatalogError(409)).mockResolvedValueOnce(updated);
  const api: WorkspaceCatalogApi = {
    list: vi.fn(), get: vi.fn(), create: vi.fn(), update: vi.fn(), remove: vi.fn(),
    getAccess: vi.fn().mockResolvedValueOnce(initial).mockResolvedValueOnce({ ...initial, revision: 6 }), updateAccess,
    recipients: vi.fn().mockResolvedValue({ recipients: [{ type: "group", id: "group-1", name: "Дежурные", provider: "local" }] }),
  };
  const onRevision = vi.fn();
  window.history.replaceState({}, "", "/explorer?query=secret#old-data");
  render(<WorkspaceAccess api={api} workspaceId="server-uuid" canShare onRevision={onRevision} onClose={vi.fn()} />);

  expect((screen.getByLabelText("Ссылка на workspace") as HTMLInputElement).value).toBe("http://localhost:3000/explorer#workspace=server-uuid");
  await screen.findByText("Анна · Пользователь · local");
  fireEvent.click(screen.getByRole("button", { name: "Отозвать доступ Анна · Пользователь · local" }));
  fireEvent.change(screen.getByLabelText("Найти пользователя или группу"), { target: { value: "Дежур" } });
  fireEvent.click(screen.getByRole("button", { name: "Найти" }));
  await screen.findByText("Дежурные · Группа · local");
  fireEvent.click(screen.getByRole("button", { name: "Добавить" }));
  fireEvent.change(screen.getByLabelText("Уровень доступа Дежурные · Группа · local"), { target: { value: "edit" } });
  fireEvent.click(screen.getByRole("button", { name: "Сохранить доступ" }));
  expect((await screen.findByRole("alert")).textContent).toContain("изменились на сервере");
  expect((screen.getByLabelText("Уровень доступа Дежурные · Группа · local") as HTMLSelectElement).value).toBe("edit");
  expect(onRevision).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Загрузить серверную версию" }));
  await screen.findByText("Текущие назначения на сервере");
  fireEvent.click(screen.getByRole("button", { name: "Оставить мои назначения" }));
  fireEvent.click(screen.getByRole("button", { name: "Сохранить доступ" }));
  await waitFor(() => expect(onRevision).toHaveBeenCalledWith("server-uuid", 6, 7));
  expect(updateAccess).toHaveBeenLastCalledWith("server-uuid", 6, [{ type: "group", id: "group-1", level: "edit" }]);
});

it("shows a link without exposing assignment management to a read-only recipient", () => {
  const getAccess = vi.fn();
  const api = { getAccess } as unknown as WorkspaceCatalogApi;
  render(<WorkspaceAccess api={api} workspaceId="server-uuid" canShare={false} onRevision={vi.fn()} onClose={vi.fn()} />);
  expect(screen.getByLabelText("Ссылка на workspace")).toBeTruthy();
  expect(screen.queryByText("Получатели доступа")).toBeNull();
  expect(screen.queryByRole("button", { name: "Сохранить доступ" })).toBeNull();
  expect(getAccess).not.toHaveBeenCalled();
});
