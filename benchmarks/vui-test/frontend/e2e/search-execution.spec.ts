import { mockHits, pageFixture } from "./search-api";
import { expect, selectTimeRange, test } from "./workspace-api";
import { type Page, type Route } from "@playwright/test";

test.beforeEach(async ({ page }) => {
  await page.route("**/api/v1/sources", (route) => route.fulfill({ json: { sources: [{ id: "victorialogs", name: "VictoriaLogs" }], default_source_id: "victorialogs" } }));
  await page.route("**/api/v1/streams*", (route) => route.fulfill({ json: { source_id: "victorialogs", revision: "fixture-v1", streams: [] } }));
});

const range = { start: "2026-09-05T09:45:00Z", end: "2026-09-05T10:00:00Z" };
const snapshot = {
  request_id: "search-1", source_id: "victorialogs", resolved_time_range: range,
  logs: [{ _time: "2026-09-05T09:59:58Z", _msg: "request complete", elapsed_time: 215 }],
  hits: { timestamps: [range.start], values: [1], total: 1 }, warnings: [], timings_ms: { total: 12, logs: 10, hits: 8 },
};

test("keeps one submitted context across presets, refresh, and preview", async ({ page }) => {
  const searches: Array<Record<string, unknown>> = [];
  const aggregates: Array<Record<string, unknown>> = [];
  await mockApi(page, searches, aggregates);
  await page.goto("/");
  const query = page.getByLabel("LogsQL запрос");

  await query.fill("service:api");
  await selectTimeRange(page, "1h");
  await expect(page.getByLabel("Лимит событий")).toHaveCount(0);
  await expect.poll(() => searches.length).toBe(0);
  await expect.poll(() => aggregates.length).toBe(0);

  await query.press("Enter");
  await expect(page.getByRole("region", { name: "Результат поиска" })).toBeVisible();
  await expect.poll(() => searches.length).toBe(1);
  await expect(page.locator("output[aria-label='Количество сообщений']")).toHaveText("1");
  expect(aggregates).toHaveLength(0);
  expect(searches[0]).toMatchObject({ query: "service:api", time_range: { type: "relative", from: "1h", until: "now" }, limit: 100 });

  const aggregateCount = aggregates.length;
  for (const label of ["Одна метрика", "Группированная таблица", "Временной график"]) {
    await page.getByRole("button", { name: "Добавить виджет", exact: true }).click();
    await page.getByRole("dialog").getByRole("button", { name: label, exact: true }).click();
    if (label === "Временной график") await page.getByLabel("Поле метрики 1").selectOption("elapsed_time");
    await page.getByRole("button", { name: "Применить", exact: true }).click();
  }
  await expect.poll(() => aggregates.length).toBeGreaterThan(aggregateCount);
  for (const request of aggregates) expect(request).toMatchObject({ query: "service:api", time_range: { type: "absolute", ...range } });

  await query.fill("draft:ignored");
  await selectTimeRange(page, "24h");

  await page.getByLabel("Обновление").evaluate((select) => select.append(new Option("50 ms", "0.05")));
  await page.getByLabel("Обновление").selectOption("0.05");
  await page.waitForTimeout(350);
  await expect.poll(() => searches.length).toBeGreaterThanOrEqual(2);
  expect(searches[searches.length - 1]).toMatchObject({ query: "service:api", time_range: { type: "relative", from: "1h", until: "now" }, limit: 100 });

  await page.getByLabel("Обновление").selectOption("0");
  const beforePreview = aggregates.length;
  await page.getByRole("button", { name: "Редактировать Количество сообщений", exact: true }).click();
  await page.getByLabel("Дополнительный фильтр").fill("level:INFO");
  await page.getByRole("button", { name: "Обновить предпросмотр" }).click();
  await expect.poll(() => aggregates.length).toBeGreaterThanOrEqual(beforePreview + 1);
  expect(aggregates.at(-1)).toMatchObject({ query: "service:api", time_range: { type: "absolute", ...range } });
});

async function mockApi(page: Page, searches: Array<Record<string, unknown>>, aggregates: Array<Record<string, unknown>>) {
  await mockHits(page, snapshot);
  await page.route("**/api/v1/search/page", async (route) => {
    const request = route.request().postDataJSON() as Record<string, unknown>;
    if (request.offset === 0) searches.push(request);
    await fulfill(route, snapshot);
  });
  await page.route("**/api/v1/search/aggregate", async (route) => {
    const body = route.request().postDataJSON() as Record<string, unknown>;
    aggregates.push(body);
    const widgets = body.widgets as Array<{ widget_id: string }>;
    await fulfill(route, { request_id: "aggregate-1", source_id: "victorialogs", resolved_time_range: range, results: widgets.map(({ widget_id }) => ({ status: "ready", widget_id, rows: [{ values: { count: 1 } }], truncated: false })) });
  });
  await page.route("**/api/v1/search/fields", (route) => fulfill(route, { request_id: "fields-1", source_id: "victorialogs", resolved_time_range: range, fields: ["_time", "_msg", "service", "elapsed_time"] }));
  await page.route("**/api/v1/search/field-values", (route) => fulfill(route, { request_id: "values-1", source_id: "victorialogs", resolved_time_range: range, values: [], truncated: false }));
}

async function fulfill(route: Route, json: object) {
  const response = route.request().url().endsWith("/search/page") && "logs" in json
    ? pageFixture(json as Parameters<typeof pageFixture>[0]) : json;
  await route.fulfill({ status: 200, contentType: "application/json", json: response });
}
