import { mockHits, pageFixture } from "./search-api";
import { expect, test, type Page, type Route } from "@playwright/test";

test.beforeEach(async ({ page }) => {
  await page.route("**/api/v1/sources", (route) => route.fulfill({ json: { default_source_id: "victorialogs", sources: [{ id: "victorialogs", name: "VictoriaLogs" }] } }));
  await page.route("**/api/v1/streams**", (route) => route.fulfill({ json: { source_id: "victorialogs", revision: "fixture-v1", streams: [] } }));
});

const longMessage = `request-${"0123456789abcdef".repeat(20)}`;
const longTrace = `trace-${"fedcba9876543210".repeat(24)}`;
const snapshot = {
  request_id: "message-wrapping",
  source_id: "victorialogs",
  resolved_time_range: { start: "2026-09-03T09:45:00Z", end: "2026-09-03T10:00:00Z" },
  logs: [{
    _time: "2026-09-03T09:59:58Z",
    _msg: longMessage,
    level: "INFO",
    trace_id: longTrace,
  }],
  hits: { timestamps: ["2026-09-03T09:45:00Z"], values: [1], total: 1 },
  warnings: [],
  timings_ms: { total: 12, logs: 10, hits: 8 },
};

test.beforeEach(async ({ page }) => {
  await mockHits(page, snapshot);
  await page.route("**/api/v1/search/page", (route) => fulfill(route, snapshot));
  await page.route("**/api/v1/search/fields", (route) => fulfill(route, {
    request_id: "fields-1", source_id: "victorialogs", resolved_time_range: snapshot.resolved_time_range,
    fields: ["_time", "_msg", "level", "trace_id"],
  }));
  await page.route("**/api/v1/search/aggregate", (route) => fulfill(route, { ...snapshot, results: [] }));
  await page.goto("/");
  await search(page);
  await clearCanvas(page);
  await addMessageTable(page);
});

test("wraps long message values in a separate message row and expanded fields", async ({ page }) => {
  const table = page.getByRole("table", { name: "Логи" });
  const message = table.getByRole("button", { name: longMessage, exact: true });
  await expect(message).toBeVisible();
  await expect(message).toHaveAttribute("title", `Раскрыть сообщение`);
  await expect(message).toHaveCSS("white-space", "normal");
  await expect(message).toHaveCSS("overflow-wrap", "anywhere");
  const messageBox = await message.boundingBox();
  if (!messageBox) throw new Error("Message row is not visible");
  expect(messageBox.height).toBeGreaterThan(28);

  await message.click();
  const expanded = page.locator(".event-details");
  const trace = expanded.locator(".event-field").filter({ hasText: "trace_id" }).locator("dd");
  await expect(trace).toContainText(longTrace);
  expect(await trace.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
  expect(await trace.evaluate((element) => element.clientHeight)).toBeGreaterThan(16);
});

test("shows all expanded event fields without an inner vertical scrollbar", async ({ page }) => {
  const attributes = Object.fromEntries(Array.from({ length: 24 }, (_, index) => [`attribute_${String(index).padStart(2, "0")}`, `value-${index}`]));
  await page.unroute("**/api/v1/search/page");
  await page.route("**/api/v1/search/page", (route) => fulfill(route, { ...snapshot, logs: [{ ...snapshot.logs[0], ...attributes }] }));
  await search(page);

  await page.getByRole("table", { name: "Логи" }).getByRole("button", { name: longMessage, exact: true }).click();
  const fields = page.getByLabel("Поля события 1", { exact: true });
  await expect(fields.locator(".event-field")).toHaveCount(28);
  const lastField = fields.locator(".event-field").filter({ hasText: "attribute_23" });
  await expect(lastField.locator(".event-field-name")).toHaveText("attribute_23");
  await expect(lastField).toBeVisible();
  await expect(fields).toHaveCSS("max-height", "none");
  await expect(fields).toHaveCSS("overflow-y", "visible");
  expect(await fields.evaluate((element) => element.scrollHeight)).toBe(await fields.evaluate((element) => element.clientHeight));
});

test("hides message preview and time, reorders columns and expands cells by keyboard", async ({ page }) => {
  const widget = page.getByRole("heading", { name: "Все сообщения" }).locator("xpath=ancestor::article");
  await widget.getByRole("button", { name: "Редактировать Все сообщения" }).click();
  await page.getByLabel("Поиск поля колонки").fill("level");
  await page.getByRole("group", { name: "Результаты поиска колонок" }).getByRole("button", { name: "level", exact: true }).click();
  await page.getByLabel("Поиск поля колонки").fill("trace_id");
  await page.getByRole("group", { name: "Результаты поиска колонок" }).getByRole("button", { name: "trace_id", exact: true }).click();
  await page.getByRole("button", { name: "Переместить trace_id вверх" }).click();
  await page.getByRole("button", { name: "Удалить _time", exact: true }).click();
  await page.getByRole("checkbox", { name: /Показывать сообщение отдельной строкой/ }).uncheck();
  await page.getByLabel("Дополнительный фильтр").fill("level:INFO");
  const previewRequest = page.waitForRequest((request) => request.url().endsWith("/search/page") && request.postDataJSON().filter_clause === "level:INFO");
  await page.getByRole("button", { name: "Обновить предпросмотр" }).click();
  await previewRequest;
  const preview = page.locator(".workspace-preview");
  await expect(preview.getByRole("button", { name: "INFO", exact: true })).toBeVisible();
  await expect(preview.getByRole("button", { name: longMessage, exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: "Применить" }).click();
  const table = page.getByRole("table", { name: "Логи" });
  await expect(table.getByRole("columnheader")).toHaveText(["trace_id", "level"]);
  const cell = table.getByRole("button", { name: "INFO", exact: true });
  await cell.focus();
  await page.keyboard.press("Enter");
  await expect(page.getByLabel("Поля события 1")).toBeVisible();
  await page.keyboard.press("Space");
  await expect(page.getByLabel("Поля события 1")).toHaveCount(0);
});

async function search(page: Page) {
  const input = page.getByLabel("LogsQL запрос");
  await input.fill("container_service: api");
  await input.press("Enter");
  await expect(page.getByRole("region", { name: "Результат поиска" })).toBeVisible();
}

async function clearCanvas(page: Page) {
  const canvas = page.getByLabel("Canvas виджетов");
  while (await canvas.locator(".widget-card").count()) {
    await canvas.locator(".widget-card").first().getByRole("button", { name: /^Действия/ }).click();
    await page.getByRole("menuitem", { name: "Удалить" }).click();
  }
}

async function addMessageTable(page: Page) {
  await page.getByRole("button", { name: "Добавить виджет", exact: true }).click();
  await page.getByRole("button", { name: "Таблица сообщений", exact: true }).click();
  await page.getByRole("button", { name: "Применить", exact: true }).click();
}

async function fulfill(route: Route, json: object) {
  const response = route.request().url().endsWith("/search/page") && "logs" in json
    ? pageFixture(json as Parameters<typeof pageFixture>[0]) : json;
  await route.fulfill({ status: 200, contentType: "application/json", json: response });
}

test("searches, replaces and drags selected columns", async ({ page }) => {
  await page.getByRole("button", { name: "Редактировать Все сообщения", exact: true }).click();
  const selected = page.getByRole("list", { name: "Выбранные колонки" });
  const results = page.getByRole("group", { name: "Результаты поиска колонок" });
  await expect(selected.getByRole("listitem")).toHaveCount(1);
  await expect(results).toHaveCount(0);
  for (const field of ["level", "trace_id"]) {
    await page.getByLabel("Поиск поля колонки").fill(field);
    await results.getByRole("button", { name: field, exact: true }).click();
  }
  await page.getByRole("button", { name: "Удалить level", exact: true }).click();
  await page.getByRole("button", { name: "Заменить trace_id", exact: true }).click();
  await expect(page.getByLabel("Поиск поля колонки")).toBeFocused();
  await page.getByLabel("Поиск поля колонки").fill("level");
  await results.getByRole("button", { name: "level", exact: true }).click();
  const handle = page.getByLabel("Перетащить level", { exact: true });
  await selected.scrollIntoViewIfNeeded();
  await handle.hover();
  const source = await handle.boundingBox();
  const target = await selected.getByRole("listitem").first().boundingBox();
  if (!source || !target) throw new Error("Column drag bounds missing");
  await page.mouse.down();
  await page.mouse.move(source.x + source.width / 2 + 10, source.y + source.height / 2, { steps: 4 });
  await page.mouse.move(target.x + target.width / 2, target.y + target.height / 2, { steps: 8 });
  await page.mouse.up();
  await expect(selected.locator(".selected-column-name")).toHaveText(["level", "_time"]);
  await page.screenshot({ path: "/tmp/vui-feedback-columns.png", fullPage: true });
  await page.getByRole("button", { name: "Применить", exact: true }).click();
  await expect(page.getByRole("table", { name: "Логи" }).getByRole("columnheader")).toHaveText(["level", "timestamp"]);
});

test("decodes JSON newlines only in expanded messages and preserves the source", async ({ page }) => {
  const source = JSON.stringify({ message: "first\nsecond", path: "C:\\new\\trace", markup: "<script>alert(1)</script>" }, null, 2);
  const compactSource = JSON.stringify(JSON.parse(source));
  await page.route("**/api/v1/search/page", (route) => fulfill(route, { ...snapshot, logs: [{ ...snapshot.logs[0], _msg: source }] }));
  await search(page);
  const preview = page.getByRole("table", { name: "Логи" }).getByRole("button", { name: source, exact: true });
  await expect(preview).toHaveCSS("white-space", "normal");
  await preview.click();
  const compact = page.getByLabel("Компактное значение _msg", { exact: true });
  await expect(compact).toHaveText(compactSource);
  await page.getByRole("button", { name: "Развернуть JSON", exact: true }).click();
  const readable = page.getByLabel("Читаемое значение _msg", { exact: true });
  await expect(readable).toContainText("first\nsecond");
  await expect(readable).toContainText("C:\\new\\trace");
  await expect(readable).toHaveCSS("white-space", "pre-wrap");
  await expect(readable.locator("script")).toHaveCount(0);
  await page.getByRole("button", { name: "Исходное сообщение", exact: true }).click();
  await expect(page.getByLabel("Исходное значение _msg", { exact: true })).toHaveText(source);
});
