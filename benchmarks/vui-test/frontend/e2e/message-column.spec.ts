import { expect, test } from "./workspace-api";
import { searchResponse } from "./search-api";

const range = { start: "2026-09-05T09:45:00Z", end: "2026-09-05T10:00:00Z" };
const event = { _time: "2026-09-05T09:59:58.123456Z", _msg: `message-column fixture ${"x".repeat(80)}`, service: "api" };

test("selects, restores and transfers the message column independently of its preview", async ({ page, context, workspaceStore }) => {
  await context.route("**/api/v1/version", (route) => route.fulfill({ json: { backend_version: "test-backend" } }));
  await context.route("**/api/v1/sources", (route) => route.fulfill({ json: { sources: [{ id: "victorialogs", name: "VictoriaLogs" }], default_source_id: "victorialogs" } }));
  await context.route("**/api/v1/streams*", (route) => route.fulfill({ json: { source_id: "victorialogs", revision: "fixture", streams: [] } }));
  await context.route("**/api/v1/search**", (route) => {
    const path = new URL(route.request().url()).pathname;
    const common = { request_id: "fixture", source_id: "victorialogs", resolved_time_range: range };
    const json = path.endsWith("/fields") ? { ...common, fields: ["_time", "_msg", "service"] }
      : path.endsWith("/aggregate") ? { ...common, results: [] }
      : { ...common, logs: [event], hits: { timestamps: [range.start], values: [1], total: 1 }, warnings: [], timings_ms: { total: 1, logs: 1, hits: 1 } };
    return route.fulfill({ json: searchResponse(path, json) });
  });

  await page.goto("/");
  await page.getByLabel("LogsQL запрос").fill("*");
  await page.getByRole("button", { name: "Найти", exact: true }).click();
  const table = page.getByRole("table", { name: "Логи" });
  await expect(table).toBeVisible();
  await page.getByRole("button", { name: "Редактировать Все сообщения" }).click();
  await page.getByLabel("Поиск поля колонки").fill("_msg");
  await page.getByRole("group", { name: "Результаты поиска колонок" }).getByRole("button", { name: "_msg", exact: true }).click();
  await page.getByRole("button", { name: "Отмена", exact: true }).click();
  await expect(table.getByRole("columnheader", { name: "_msg" })).toHaveCount(0);
  await page.getByRole("button", { name: "Редактировать Все сообщения" }).click();
  for (const field of ["service", "_msg"]) {
    await page.getByLabel("Поиск поля колонки").fill(field);
    await page.getByRole("group", { name: "Результаты поиска колонок" }).getByRole("button", { name: field, exact: true }).click();
  }
  await page.getByRole("button", { name: "Переместить _msg вверх" }).click();
  const previewSetting = page.getByRole("checkbox", { name: /Показывать сообщение отдельной строкой/ });
  await previewSetting.uncheck();
  await page.getByRole("button", { name: "Обновить предпросмотр" }).click();
  const preview = page.locator(".workspace-preview");
  await expect(preview.getByRole("columnheader")).toHaveText(["timestamp", "_msg", "service"]);
  await expect(preview.locator("tr.message-detail")).toHaveCount(0);
  await previewSetting.check();
  await expect(preview.locator("tr.message-detail")).toHaveCount(1);
  await expect(preview.locator("tr.message-values").getByRole("button", { name: event._msg })).toBeVisible();
  await previewSetting.uncheck();
  await page.getByRole("button", { name: "Применить", exact: true }).click();

  await expect(table.getByRole("columnheader")).toHaveText(["timestamp", "_msg", "service"]);
  const resizer = table.getByRole("separator", { name: "Изменить ширину колонки _msg" });
  await expect(resizer).toHaveAttribute("aria-valuemin", "160");
  for (let index = 0; index < 30; index++) await resizer.press("ArrowLeft");
  await expect(resizer).toHaveAttribute("aria-valuenow", "160");
  await table.getByRole("columnheader", { name: "_msg" }).dblclick();
  await expect.poll(async () => Number(await resizer.getAttribute("aria-valuenow"))).toBeGreaterThan(160);
  await page.getByRole("button", { name: "Действия Все сообщения", exact: true }).click();
  await page.getByRole("menuitem", { name: "Выровнять колонки по ширине" }).click();
  const aligned = await table.locator("col").evaluateAll((columns) => columns.map((column) => Number.parseFloat(column.style.width)));
  expect(new Set(aligned).size).toBe(1);
  expect(aligned[0]).toBeGreaterThanOrEqual(160);
  await resizer.press("ArrowRight");
  const width = await resizer.getAttribute("aria-valuenow");
  expect(Number(width)).toBeGreaterThan(160);

  await page.getByRole("button", { name: "Save", exact: true }).click();
  const save = page.getByRole("dialog", { name: "Save search" });
  await save.getByLabel("Enter title").fill("Message column");
  await save.getByRole("button", { name: "Save", exact: true }).click();
  await expect.poll(() => workspaceStore.length).toBe(1);
  const saved = workspaceStore[0].workspace.widgets.find((widget: { kind: string }) => widget.kind === "message_table");
  expect(saved).toMatchObject({ columns: ["_time", "_msg", "service"], messageColumnSelected: true, showMessageInNewRow: false, columnWidths: { _msg: Number(width) } });

  await page.reload();
  await page.getByRole("button", { name: "Load", exact: true }).click();
  await page.getByRole("dialog", { name: "Load search" }).getByRole("button", { name: "Message column", exact: true }).click();
  await page.getByRole("button", { name: "Найти", exact: true }).click();
  await expect(table.getByRole("columnheader")).toHaveText(["timestamp", "_msg", "service"]);
  await expect(resizer).toHaveAttribute("aria-valuenow", width!);
  await expect(table.locator("tr.message-detail")).toHaveCount(0);
  const message = table.locator("tr.message-values").getByRole("button", { name: event._msg });
  await message.focus();
  await page.keyboard.press("Enter");
  await expect(page.getByLabel("Поля события 1")).toBeVisible();

  const contextPage = context.waitForEvent("page");
  await page.getByRole("button", { name: "Контекст ±5 секунд в новой вкладке" }).click();
  const child = await contextPage;
  await expect(child.getByRole("table", { name: "Логи" }).getByRole("columnheader")).toHaveText(["timestamp", "_msg", "service"]);
  await expect(child.getByRole("separator", { name: "Изменить ширину колонки _msg" })).toHaveAttribute("aria-valuenow", width!);
  await expect(child.locator("tr.message-detail")).toHaveCount(0);

  const drilldownPage = context.waitForEvent("page");
  await page.getByRole("button", { name: "Искать только service в новой вкладке" }).click();
  const drilldown = await drilldownPage;
  await expect(drilldown.getByRole("table", { name: "Логи" }).getByRole("columnheader")).toHaveText(["timestamp", "_msg", "service"]);
  await expect(drilldown.getByRole("separator", { name: "Изменить ширину колонки _msg" })).toHaveAttribute("aria-valuenow", width!);
});
