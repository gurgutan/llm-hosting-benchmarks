import { expect, test } from "./workspace-api";
import { searchResponse } from "./search-api";

const range = { start: "2026-09-18T08:00:00Z", end: "2026-09-18T08:15:00Z" };

test("persists aligned message widths and keeps minimum widths in a narrow widget", async ({ page, workspaceStore }) => {
  const fields = ["_time", "_msg", "service", "level", "host"];
  await page.route("**/api/v1/sources", (route) => route.fulfill({ json: { sources: [{ id: "victorialogs", name: "VictoriaLogs" }], default_source_id: "victorialogs" } }));
  await page.route("**/api/v1/streams*", (route) => route.fulfill({ json: { source_id: "victorialogs", revision: "fixture", streams: [] } }));
  await page.route("**/api/v1/search**", (route) => {
    const path = new URL(route.request().url()).pathname;
    const common = { request_id: "fixture", source_id: "victorialogs", resolved_time_range: range };
    const json = path.endsWith("/fields") ? { ...common, fields }
      : path.endsWith("/aggregate") ? { ...common, results: [] }
      : { ...common, logs: [{ _time: range.start, _msg: "fixture", service: "api", level: "INFO", host: "host-a" }], hits: { timestamps: [range.start], values: [1], total: 1 }, warnings: [], timings_ms: { total: 1, logs: 1, hits: 1 } };
    return route.fulfill({ json: searchResponse(path, json) });
  });
  await page.goto("/");
  await page.getByLabel("LogsQL запрос").fill("*");
  await page.getByLabel("LogsQL запрос").press("Enter");
  const table = page.getByRole("table", { name: "Логи" });
  await expect(table).toBeVisible();
  await page.getByRole("button", { name: "Редактировать Все сообщения" }).click();
  for (const field of fields.slice(2)) {
    await page.getByLabel("Поиск поля колонки").fill(field);
    await page.getByRole("group", { name: "Результаты поиска колонок" }).getByRole("button", { name: field, exact: true }).click();
  }
  await page.getByRole("button", { name: "Применить", exact: true }).click();
  await expect(table.locator("th")).toHaveCount(4);
  await page.getByRole("button", { name: "Действия Все сообщения", exact: true }).click();
  await page.getByRole("menuitem", { name: "Выровнять колонки по ширине", exact: true }).click();
  const aligned = await table.locator("col").evaluateAll((columns) => columns.map((column) => Number.parseFloat(column.style.width)));
  expect(new Set(aligned).size).toBe(1);
  await page.getByRole("button", { name: "Save", exact: true }).click();
  const save = page.getByRole("dialog", { name: "Save search" });
  await save.getByLabel("Enter title").fill("Aligned widths");
  await save.getByRole("button", { name: "Save", exact: true }).click();
  await expect.poll(() => workspaceStore.length).toBe(1);
  const saved = workspaceStore[0].workspace.widgets.find((widget: { kind: string }) => widget.kind === "message_table");
  expect(Object.values(saved.columnWidths)).toEqual(aligned);
  expect(Object.values(saved.columnWidths).every(Number.isInteger)).toBe(true);

  await page.reload();
  await page.getByRole("button", { name: "Load", exact: true }).click();
  await page.getByRole("dialog", { name: "Load search" }).getByRole("button", { name: "Aligned widths", exact: true }).click();
  await page.getByRole("button", { name: "Найти", exact: true }).click();
  await expect(table).toBeVisible();
  expect(await table.locator("col").evaluateAll((columns) => columns.map((column) => Number.parseFloat(column.style.width)))).toEqual(aligned);
  expect(await table.evaluate((element) => element.style.minWidth)).toBe("");

  await page.setViewportSize({ width: 390, height: 1000 });
  await page.getByRole("button", { name: "Действия Все сообщения", exact: true }).click();
  await page.getByRole("menuitem", { name: "Выровнять колонки по ширине", exact: true }).click();
  expect(await table.locator("th").evaluateAll((headers) => headers.map((header) => header.getBoundingClientRect().width))).toEqual([145, 145, 145, 145]);
  expect(await table.evaluate((element) => element.parentElement!.scrollWidth > element.parentElement!.clientWidth)).toBe(true);
});
