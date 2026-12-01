import { test as base, expect } from "@playwright/test";
import type { Page } from "@playwright/test";

type Workspace = Record<string, any>;
export const test = base.extend<{ workspaceStore: Workspace[] }>({
  workspaceStore: [async ({ page, context }, use) => {
    const records: Workspace[] = [];
    await page.route("**/api/v1/version", (route) => route.fulfill({
      json: { backend_version: "test-backend" },
    }));
    const handler: Parameters<typeof page.route>[1] = async (route) => {
      const request = route.request();
      const id = new URL(request.url()).pathname.split("/")[4];
      const record = records.find((item) => item.id === id);
      if (request.method() === "GET") {
        await route.fulfill({ status: id && !record ? 404 : 200, json: id ? record ?? {} : { workspaces: records.map(({ workspace, ...item }) => ({ ...item, title: workspace.title, source_id: workspace.sourceId })) } });
        return;
      }
      const body = request.method() === "DELETE" ? null : request.postDataJSON();
      if (id && (!record || record.revision !== (body?.revision ?? Number(new URL(request.url()).searchParams.get("revision"))))) {
        await route.fulfill({ status: record ? 409 : 404, json: { detail: { code: "workspace_conflict", message: "Workspace изменён другим клиентом" } } });
        return;
      }
      if (request.method() === "DELETE") {
        records.splice(records.indexOf(record!), 1);
        await route.fulfill({ status: 204 });
        return;
      }
      const normalizedTitle = String(body.workspace.title).trim().toLowerCase();
      const duplicate = records.find((item) => item.id !== id && String(item.workspace.title).trim().toLowerCase() === normalizedTitle);
      if (duplicate) {
        await route.fulfill({ status: 409, json: { error_code: 2004, error_message: "Workspace с таким именем уже существует" } });
        return;
      }
      const saved = { id: id ?? `saved-${records.length + 1}`, revision: (record?.revision ?? 0) + 1, created_at: record?.created_at ?? "2026-09-10T08:00:00Z", updated_at: "2026-09-10T08:00:00Z", workspace: body.workspace };
      if (record) records.splice(records.indexOf(record), 1, saved);
      else records.push(saved);
      await route.fulfill({ status: id ? 200 : 201, json: saved });
    };
    await page.route("**/api/v1/workspaces**", handler);
    await context.route("**/api/v1/workspaces**", handler);
    await use(records);
  }, { auto: true }],
});
export { expect };

export async function selectTimeRange(page: Page, value: "15m" | "1h" | "6h" | "24h" | "absolute") {
  await page.getByRole("button", { name: "Диапазон времени", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Диапазон времени" });
  if (value === "absolute") {
    await dialog.getByRole("tab", { name: "Absolute" }).click();
  } else {
    await dialog.getByRole("tab", { name: "Relative" }).click();
    const labels = { "15m": "15 минут", "1h": "1 час", "6h": "6 часов", "24h": "1 день" } as const;
    await dialog.getByRole("button", { name: labels[value], exact: true }).click();
  }
  await dialog.getByRole("button", { name: "Обновить диапазон" }).click();
}

export function timeRangeDialog(page: Page) {
  return page.getByRole("dialog", { name: "Диапазон времени" });
}
