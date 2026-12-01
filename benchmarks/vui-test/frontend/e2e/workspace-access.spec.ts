import { expect, test, type Page } from "@playwright/test";

import { createPreset } from "../src/features/workspace/presets";

const workspaceId = "11111111-1111-4111-8111-111111111111";
const ownerId = "22222222-2222-4222-8222-222222222222";
const groupId = "33333333-3333-4333-8333-333333333333";
const workspace = {
  schemaVersion: 1, workspaceId: "embedded-id", title: "Синтетический workspace", sourceId: "restricted", query: "service:synthetic",
  timeZone: "browser", timeRange: { preset: "15m", startIso: null, endIso: null }, refreshPolicy: "manual", fieldProfiles: [],
  widgets: [createPreset("message_count", { id: "count", fields: [] })],
};
const group = { type: "group" as const, id: groupId, name: "Дежурные", provider: "local" };

test("owner grants a group access and a read-only recipient opens the server link", async ({ page, browser }) => {
  let revision = 1;
  let grants: { type: "group"; id: string; name: string; provider: string; level: "read" | "edit" }[] = [];
  let viewerSearches = 0;
  const requestBodies: unknown[] = [];

  async function mockApi(target: Page, owner: boolean) {
    await target.route("**/api/v1/**", async (route) => {
      const request = route.request();
      const path = new URL(request.url()).pathname;
      const permissions = owner ? { read: true, edit: true, share: true, delete: true } : { read: true, edit: false, share: false, delete: false };
      const record = { id: workspaceId, owner_id: ownerId, owner_name: "Алиса", revision, created_at: "2026-01-01T00:00:00Z", updated_at: "2026-01-01T00:00:00Z", access: permissions, workspace };
      if (path === "/api/v1/auth/session") return route.fulfill({ json: { enabled: true,
        user: { id: owner ? ownerId : "viewer", login: owner ? "alice" : "viewer", display_name: owner ? "Алиса" : "Наблюдатель", provider: "local" },
        session_id: owner ? "owner-session" : "viewer-session", permissions: ["search.read", "workspace.read", "workspace.create", "workspace.update", "workspace.share", "workspace.delete"] } });
      if (path === "/api/v1/version") return route.fulfill({ json: { backend_version: "test" } });
      if (path === "/api/v1/sources") return route.fulfill({ json: owner
        ? { sources: [{ id: "restricted", name: "Синтетический" }], default_source_id: "restricted" }
        : { sources: [{ id: "other", name: "Другой" }], default_source_id: "other" } });
      if (path === "/api/v1/streams") return route.fulfill({ json: { source_id: "restricted", revision: "1", streams: [] } });
      if (path === "/api/v1/workspaces") return route.fulfill({ json: { workspaces: [{ ...record, workspace: undefined, title: workspace.title, source_id: workspace.sourceId }] } });
      if (path === `/api/v1/workspaces/${workspaceId}`) return !owner && !grants.length
        ? route.fulfill({ status: 404, json: {} }) : route.fulfill({ json: record });
      if (path === `/api/v1/workspaces/${workspaceId}/access`) {
        if (!owner) return route.fulfill({ status: 404, json: {} });
        if (request.method() === "PUT") {
          expect(request.headers()["x-vui-request"]).toBe("1");
          const body = request.postDataJSON() as { revision: number; grants: { type: "group"; id: string; level: "read" | "edit" }[] };
          requestBodies.push(body);
          if (body.revision !== revision) return route.fulfill({ status: 409, json: {} });
          grants = body.grants.map((item) => ({ ...group, ...item }));
          revision += 1;
        }
        return route.fulfill({ json: { owner_id: ownerId, revision, grants } });
      }
      if (path === `/api/v1/workspaces/${workspaceId}/recipients`) return route.fulfill({ json: { recipients: [group] } });
      if (path.startsWith("/api/v1/search")) {
        if (!owner) viewerSearches += 1;
        return route.fulfill({ status: 403, json: {} });
      }
      return route.fulfill({ json: {} });
    });
  }

  await mockApi(page, true);
  await page.goto("/");
  await page.getByRole("button", { name: "Load", exact: true }).click();
  await page.getByRole("button", { name: /Синтетический workspace.*Алиса/ }).click();
  await expect(page.getByText("Владелец: Алиса")).toBeVisible();
  await page.getByRole("button", { name: "Доступ", exact: true }).click();
  const access = page.getByRole("dialog", { name: "Доступ к workspace" });
  const link = await access.getByLabel("Ссылка на workspace").inputValue();
  expect(new URL(link).hash).toBe(`#workspace=${workspaceId}`);
  await access.getByLabel("Найти пользователя или группу").fill("Дежурные");
  await access.getByRole("button", { name: "Найти", exact: true }).click();
  await access.getByRole("button", { name: "Добавить", exact: true }).click();
  await access.getByRole("button", { name: "Сохранить доступ" }).click();
  await expect(access.getByText("Доступ сохранён.")).toBeVisible();
  expect(requestBodies).toEqual([{ revision: 1, grants: [{ type: "group", id: groupId, level: "read" }] }]);

  const viewer = await browser.newPage();
  try {
    await mockApi(viewer, false);
    await viewer.addInitScript((legacy) => localStorage.setItem("vui.search-workspaces", JSON.stringify({ schemaVersion: 1, workspaces: [legacy] })),
      { ...workspace, workspaceId: "legacy", title: "Локальное сохранение другой учётной записи" });
    await viewer.goto(link);
    await expect(viewer.getByText("Владелец: Алиса")).toBeVisible();
    await expect(viewer.getByText("Источник «restricted» недоступен.")).toBeVisible();
    await expect(viewer.getByLabel("LogsQL запрос")).not.toBeEditable();
    await expect(viewer.getByRole("button", { name: "Найти", exact: true })).toBeDisabled();
    await expect(viewer.getByRole("button", { name: "Добавить виджет" })).toBeDisabled();
    await expect(viewer.getByRole("button", { name: /Редактировать/ })).toHaveCount(0);
    await expect(viewer.getByRole("button", { name: "Доступ", exact: true })).toHaveCount(0);
    await expect(viewer.getByRole("button", { name: "Ссылка", exact: true })).toBeVisible();
    await viewer.getByRole("button", { name: "Save", exact: true }).click();
    const save = viewer.getByRole("dialog", { name: "Save search" });
    await expect(save.getByRole("button", { name: "Save", exact: true })).toBeDisabled();
    await expect(save.getByRole("button", { name: "Сохранить копию" })).toBeEnabled();
    await save.getByRole("button", { name: "Cancel" }).click();
    await viewer.getByRole("button", { name: "Load", exact: true }).click();
    await expect(viewer.getByText("Локальное сохранение другой учётной записи")).toHaveCount(0);
    expect(viewerSearches).toBe(0);
  } finally { await viewer.close(); }
});
