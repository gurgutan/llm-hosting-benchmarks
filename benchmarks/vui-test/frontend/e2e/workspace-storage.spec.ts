import type { Page } from "@playwright/test";
import { expect, test } from "./workspace-api";

async function save(page: Page, title: string) {
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await page.getByLabel("Enter title").fill(title);
  await page.getByRole("dialog").getByRole("button", { name: "Save", exact: true }).click();
}

test.beforeEach(async ({ context }) => {
  await context.route("**/api/v1/sources", (route) => route.fulfill({ json: { sources: [{ id: "victorialogs", name: "VictoriaLogs" }], default_source_id: "victorialogs" } }));
  await context.route("**/api/v1/streams*", (route) => route.fulfill({ json: { source_id: "victorialogs", revision: "fixture", streams: [] } }));
});

test("shares catalog between clients and preserves stale drafts on conflicts", async ({ page, context, workspaceStore }) => {
  await page.goto("/");
  await page.getByLabel("LogsQL запрос").fill("level:error");
  await save(page, "Shared workspace");
  await expect(page.getByText("Workspace сохранён на сервере", { exact: true })).toBeVisible();
  const second = await context.newPage();
  await second.goto("/");
  await second.getByRole("button", { name: "Load", exact: true }).click();
  await second.getByRole("button", { name: "Shared workspace", exact: true }).click();
  await expect(second.getByLabel("LogsQL запрос")).toHaveValue("level:error");
  await page.getByLabel("LogsQL запрос").fill("level:warn");
  await save(page, "Shared workspace");
  await expect.poll(() => workspaceStore[0].revision).toBe(2);
  await second.getByLabel("LogsQL запрос").fill("level:debug");
  await save(second, "Stale draft");
  await expect(second.getByText(/Workspace изменён другим пользователем/)).toBeVisible();
  await expect(second.getByLabel("LogsQL запрос")).toHaveValue("level:debug");
  expect(workspaceStore[0].workspace.query).toBe("level:warn");
  await second.getByRole("button", { name: "Сохранить копию", exact: true }).click();
  await expect.poll(() => workspaceStore.length).toBe(2);
  expect(workspaceStore[1].workspace.query).toBe("level:debug");
  for (const client of [page, second]) expect(await client.evaluate(() => localStorage.getItem("vui.search-workspaces"))).toBeNull();
  await second.getByRole("button", { name: "Load", exact: true }).click();
  const selectWorkspace = second.getByRole("button", { name: "Shared workspace", exact: true });
  const deleteWorkspace = second.getByRole("button", { name: "Удалить Shared workspace", exact: true });
  await expect(deleteWorkspace.locator("svg")).toHaveCount(1);
  const rowGeometry = await selectWorkspace.locator("..").evaluate((row) => {
    const select = row.querySelector<HTMLButtonElement>(".workspace-catalog-select")!.getBoundingClientRect();
    const remove = row.querySelector<HTMLButtonElement>(".workspace-catalog-delete")!.getBoundingClientRect();
    const bounds = row.getBoundingClientRect();
    const selectCenter = select.y + select.height / 2;
    const removeCenter = remove.y + remove.height / 2;
    return { sameRow: Math.abs(selectCenter - removeCenter) < 1, deleteAtRight: Math.abs(remove.right - bounds.right) < 1 };
  });
  expect(rowGeometry).toEqual({ sameRow: true, deleteAtRight: true });
  await deleteWorkspace.click();
  expect(workspaceStore).toHaveLength(2);
  await second.getByRole("button", { name: "Подтвердить удаление", exact: true }).click();
  await expect.poll(() => workspaceStore.length).toBe(1);
  await page.getByRole("button", { name: "Load", exact: true }).click();
  await expect(page.getByRole("button", { name: "Shared workspace", exact: true })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Stale draft", exact: true })).toBeVisible();
});

test("keeps draft and save dialog available after server failure", async ({ page, workspaceStore }) => {
  await page.goto("/");
  await page.route("**/api/v1/workspaces", (route) => route.fulfill({ status: 503, json: {} }));
  await page.getByLabel("LogsQL запрос").fill("service:api");
  await save(page, "Unsaved draft");
  await expect(page.getByText(/Не удалось обратиться к каталогу workspace/)).toBeVisible();
  await expect(page.getByRole("dialog", { name: "Save search" })).toBeVisible();
  await expect(page.getByLabel("LogsQL запрос")).toHaveValue("service:api");
  expect(workspaceStore).toHaveLength(0);
  expect(await page.evaluate(() => localStorage.getItem("vui.search-workspaces"))).toBeNull();
});

test("filters saved workspaces by a case-insensitive substring", async ({ page }) => {
  await page.goto("/");
  await save(page, "Production logs");
  await page.getByRole("button", { name: "Load", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Load search" });
  const search = dialog.getByLabel("Search saved workspaces");
  await search.fill("DUCT");
  await expect(dialog.getByRole("button", { name: "Production logs", exact: true })).toBeVisible();
  await search.fill("missing");
  await expect(dialog.getByText("Ничего не найдено.", { exact: true })).toBeVisible();
});

test("keeps a workspace name unique ignoring case and edge whitespace", async ({ page }) => {
  await page.goto("/");
  await save(page, "Production logs");
  await expect(page.getByText("Workspace сохранён на сервере", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Save", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Save search" });
  await dialog.getByLabel("Enter title").fill("  production LOGS  ");
  await dialog.getByRole("button", { name: "Сохранить копию", exact: true }).click();
  await expect(page.getByText("Workspace с таким именем уже существует. Выберите другое имя.", { exact: true })).toBeVisible();
  await expect(page.getByRole("dialog", { name: "Save search" })).toBeVisible();
  await expect(dialog.getByRole("alert")).toHaveText("Workspace с таким именем уже существует. Выберите другое имя.");
  await expect(dialog.getByLabel("Enter title")).toHaveAttribute("aria-invalid", "true");
  await dialog.getByLabel("Enter title").fill("Production logs copy");
  await expect(dialog.getByRole("alert")).toHaveCount(0);
  await dialog.getByRole("button", { name: "Сохранить копию", exact: true }).click();
  await expect(dialog).toBeHidden();
});
