import { expect, selectTimeRange, test } from "./workspace-api";
import { type BrowserContext } from "@playwright/test";
import { pageFixture, searchResponse } from "./search-api";

const range = { start: "2026-09-05T09:45:00Z", end: "2026-09-05T10:00:00Z" };
const event = { _time: "2026-09-05T09:59:58.123456Z", _msg: "context fixture", xray: "trace-42" };

test("opens only the source table with widths and executed filters in another tab", async ({ page, context }) => {
  const requests: Array<{ url: string; body: Record<string, unknown> }> = [];
  await mockSearch(context, requests);
  await page.goto("/");
  await page.getByLabel("LogsQL запрос").fill("level:error AND service:api");
  await page.getByRole("button", { name: "Найти", exact: true }).click();
  await expect(page.getByRole("button", { name: event._msg, exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Редактировать Все сообщения" }).click();
  await page.getByLabel("Название", { exact: true }).fill("Source table");
  await page.getByLabel("Поиск поля колонки").fill("xray");
  await page.getByRole("group", { name: "Результаты поиска колонок" }).getByRole("button", { name: "xray", exact: true }).click();
  await page.getByRole("checkbox", { name: /Показывать сообщение отдельной строкой/ }).uncheck();
  await page.getByLabel("Поле сортировки").selectOption("xray");
  await page.getByRole("combobox", { name: /^Направление/ }).selectOption("ascending");
  await page.getByRole("button", { name: "Применить", exact: true }).click();
  await page.getByRole("button", { name: "Добавить виджет", exact: true }).click();
  await page.getByRole("button", { name: "Таблица сообщений", exact: true }).click();
  await page.getByRole("button", { name: "Применить", exact: true }).click();

  const source = page.locator('.widget-card').filter({ has: page.getByRole("heading", { name: "Source table", exact: true }) });
  const resizer = source.getByRole("separator", { name: "Изменить ширину колонки xray", exact: true });
  await resizer.press("ArrowRight");
  await resizer.press("ArrowRight");
  const widths = await source.locator("col").evaluateAll((cols) => cols.map((col) => col.getAttribute("style")));
  await page.getByLabel("LogsQL запрос").fill("draft:do-not-use");
  await selectTimeRange(page, "24h");
  const originalUrl = page.url();
  await source.getByRole("button", { name: event.xray, exact: true }).click();
  const nextPage = context.waitForEvent("page");
  await source.getByRole("button", { name: "Контекст ±5 секунд в новой вкладке", exact: true }).click();
  const child = await nextPage;
  await expect(child.getByRole("table", { name: "Логи" })).toBeVisible();
  await expect(child.locator(".widget-card")).toHaveCount(1);
  await expect(child.getByLabel("LogsQL запрос")).toHaveValue("level:error AND service:api");
  expect(await child.locator("col").evaluateAll((cols) => cols.map((col) => col.getAttribute("style")))).toEqual(widths);
  await expect(child.getByLabel("Обновление")).toHaveValue("0");
  expect(await child.evaluate(() => window.opener === null)).toBe(true);
  const childRequests = requests.filter(({ url }) => url.includes("v=2"));
  expect(childRequests).toHaveLength(2);
  const scope = { query: "level:error AND service:api", source_id: "victorialogs", limit: 100, time_range: {
    type: "absolute", start: "2026-09-05T09:59:53.123456Z", end: "2026-09-05T10:00:03.123456Z",
  } };
  const primary = childRequests.filter(({ body }) => body.sort_field === "_time");
  const pages = childRequests.filter(({ body }) => body.sort_field !== "_time");
  expect(primary).toHaveLength(1);
  expect(pages).toHaveLength(1);
  expect(primary[0].body).toMatchObject(scope);
  expect(pages[0].body).toMatchObject({ ...scope, offset: 0, filter_clause: "", sort_field: "xray", sort_direction: "ascending" });
  await child.getByRole("button", { name: "Редактировать Source table" }).click();
  await expect(child.getByLabel("Поле сортировки")).toHaveValue("xray");
  await expect(child.getByRole("combobox", { name: /^Направление/ })).toHaveValue("ascending");
  await expect(child.getByRole("checkbox", { name: /Показывать сообщение отдельной строкой/ })).not.toBeChecked();
  expect(page.url()).toBe(originalUrl);
  await expect(page.getByLabel("LogsQL запрос")).toHaveValue("draft:do-not-use");
  await expect(page.locator(".widget-card")).toHaveCount(3);
});

test("drilldown replaces all criteria and keeps the resolved range and table widths", async ({ page, context }) => {
  const requests: Array<{ url: string; body: Record<string, unknown> }> = [];
  await mockSearch(context, requests);
  await page.goto("/");
  await page.getByLabel("LogsQL запрос").fill("level:error AND service:api");
  await page.getByRole("button", { name: "Найти", exact: true }).click();
  await expect(page.getByRole("button", { name: event._msg, exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Редактировать Все сообщения" }).click();
  await page.getByLabel("Дополнительный фильтр").fill("level:WARN");
  await page.getByRole("button", { name: "Применить", exact: true }).click();
  const resizer = page.getByRole("separator", { name: "Изменить ширину колонки timestamp", exact: true });
  await resizer.press("ArrowRight");
  const width = await resizer.getAttribute("aria-valuenow");
  await page.getByLabel("LogsQL запрос").fill("draft:ignored");
  await selectTimeRange(page, "24h");
  await page.getByRole("button", { name: event._msg, exact: true }).click();
  const nextPage = context.waitForEvent("page");
  await page.getByRole("button", { name: "Искать только xray в новой вкладке", exact: true }).click();
  const child = await nextPage;
  await expect(child.getByRole("table", { name: "Логи" })).toBeVisible();
  await expect(child.locator(".widget-card")).toHaveCount(1);
  await expect(child.getByLabel("LogsQL запрос")).toHaveValue('"xray":="trace-42"');
  await expect(child.getByRole("separator", { name: "Изменить ширину колонки timestamp", exact: true })).toHaveAttribute("aria-valuenow", width!);
  const childRequests = requests.filter(({ url }) => url.includes("v=2"));
  expect(childRequests).toHaveLength(1);
  const scope = { query: '"xray":="trace-42"', source_id: "victorialogs", limit: 100, time_range: { type: "absolute", ...range } };
  const primary = childRequests.filter(({ body }) => body.sort_field === "_time");
  const pages = childRequests.filter(({ body }) => body.sort_field !== "_time");
  expect(primary).toHaveLength(1);
  expect(pages).toHaveLength(0);
  expect(primary[0].body).toMatchObject(scope);
  for (const request of childRequests) expect(request.body.stream_ids ?? []).toEqual([]);
  await expect(child.getByRole("button", { name: "Удалить стрим API", exact: true })).toHaveCount(0);
  await child.getByRole("button", { name: "Редактировать Все сообщения" }).click();
  await expect(child.getByLabel("Дополнительный фильтр")).toHaveValue("");
  await expect(page.getByLabel("LogsQL запрос")).toHaveValue("draft:ignored");
});

test("loads existing table links with sparse profile orders and newly discovered fields", async ({ page, context, workspaceStore }) => {
  const requests: Array<{ url: string; body: Record<string, unknown> }> = [];
  await mockSearch(context, requests);
  await context.route("**/api/v1/search/page", (route) => route.fulfill({ json: pageFixture({
    request_id: "sparse-order", source_id: "victorialogs", resolved_time_range: range,
    logs: [{ ...event, level: "INFO", elapsed_ms: "12" }],
    hits: { timestamps: [range.start], values: [1], total: 1 }, warnings: [], timings_ms: { total: 1, hits: 1, logs: 1 },
  }) }));
  const names = ["_time", "_msg", "field_a", "field_b", "field_c", "field_d"];
  const orders = [0, 1, 7, 8, 11, 13];
  const transfer = { limit: 200, workspace: {
    schemaVersion: 1, workspaceId: "sparse-order", title: "Sparse table", sourceId: "victorialogs",
    query: '"_time":="2026-09-05T09:59:58.123456Z"',
    timeRange: { preset: null, startIso: range.start, endIso: range.end }, refreshPolicy: "manual",
    fieldProfiles: names.map((fieldName, index) => ({
      fieldName, displayName: fieldName, observedKind: "string", usageKind: "string", formatterHint: null,
      unit: null, visible: true, order: orders[index], allowedAggregators: ["count", "cardinality"],
    })),
    widgets: [{ id: "source", kind: "message_table", title: "Sparse table", layout: { x: 0, y: 0, w: 12, h: 6 },
      query: { filterClause: "", limit: 200 }, columns: names, showMessageInNewRow: true,
      sortField: "_time", sortDirection: "descending" }],
  } };
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto(`/#${new URLSearchParams({ v: "2", table: JSON.stringify(transfer) })}`);
  await expect.poll(async () => ({ errors, visible: await page.getByRole("table", { name: "Логи" }).isVisible() })).toEqual({ errors: [], visible: true });
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await page.getByRole("dialog", { name: "Save search" }).getByRole("button", { name: "Save", exact: true }).click();
  await expect.poll(() => workspaceStore.length).toBe(1);
  const saved = workspaceStore[0].workspace;
  expect(saved.fieldProfiles.map((field: { order: number }) => field.order)).toEqual([0, 1, 7, 8, 11, 13, 14, 15, 16]);
  expect(saved.widgets[0].columns).toEqual(names.filter((name) => name !== "_msg"));
  await page.reload();
  await expect(page.getByRole("table", { name: "Логи" })).toBeVisible();
  expect(errors).toEqual([]);
});

test("rejects malformed transfer without starting a search", async ({ page, context }) => {
  const requests: Array<{ url: string; body: Record<string, unknown> }> = [];
  await mockSearch(context, requests);
  await page.goto("/#v=2&table=%7B%7D");
  await expect(page.getByRole("alert")).toContainText("ссылка повреждена");
  expect(requests).toHaveLength(0);
});

async function mockSearch(context: BrowserContext, requests: Array<{ url: string; body: Record<string, unknown> }>) {
  await context.route("**/api/v1/**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/api/v1/version") {
      await route.fulfill({ json: { backend_version: "test-backend" } });
      return;
    }
    if (path === "/api/v1/streams") {
      await route.fulfill({ json: { source_id: "victorialogs", revision: "fixture-v1", streams: [{ id: "a", name: "API" }] } });
      return;
    }
    if (path === "/api/v1/sources") {
      await route.fulfill({ json: { default_source_id: "victorialogs", sources: [{ id: "victorialogs", name: "VictoriaLogs" }] } });
      return;
    }
    if (route.request().method() !== "POST") {
      await route.fallback();
      return;
    }
    const body = route.request().postDataJSON();
    if (path === "/api/v1/search/page") requests.push({ url: route.request().frame().url(), body });
    const snapshot = { request_id: "fixture", source_id: "victorialogs", resolved_time_range: body.time_range?.type === "absolute" ? body.time_range : range,
      logs: [event], hits: { timestamps: [range.start], values: [1], total: 1 }, warnings: [], timings_ms: { total: 1, hits: 1, logs: 1 } };
    const json = path.endsWith("/aggregate") ? { ...snapshot, results: body.widgets.map((widget: { widget_id: string }) => ({ status: "ready", widget_id: widget.widget_id, rows: [], truncated: false })) }
      : path.endsWith("/fields") ? { ...snapshot, fields: ["_time", "_msg", "xray"] }
      : path.endsWith("/field-values") ? { ...snapshot, values: [], truncated: false } : snapshot;
    await route.fulfill({ json: searchResponse(path, json) });
  });
}
