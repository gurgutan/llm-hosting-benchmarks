import { mockHits, pageFixture } from "./search-api";
import { expect, selectTimeRange, test } from "./workspace-api";
import { type Page, type Route } from "@playwright/test";

const range = { start: "2026-09-18T09:45:00Z", end: "2026-09-18T10:00:00Z" };
const snapshot = {
  request_id: "range-search", source_id: "victorialogs", resolved_time_range: range,
  logs: [{ _time: "2026-09-18T09:59:58Z", _msg: "synthetic result", service: "api" }],
  hits: { timestamps: [range.start], values: [1], total: 1 }, warnings: [], timings_ms: { total: 12, logs: 10, hits: 8 },
};

test("uses the custom backend maximum before starting a search", async ({ page }) => {
  await installSources(page, 3600);
  const searches: object[] = [];
  await page.route("**/api/v1/search/page", async (route) => {
    const request = route.request().postDataJSON() as { offset?: number };
    if (request.offset === 0) searches.push(request);
    await fulfill(route, snapshot);
  });
  await page.goto("/");
  await selectTimeRange(page, "6h");
  await expect(page.getByRole("alert")).toContainText("1 ч");
  await expect(page.getByRole("button", { name: "Найти" })).toBeDisabled();
  expect(searches).toHaveLength(0);
  await selectTimeRange(page, "1h");
  await page.getByRole("button", { name: "Найти" }).click();
  await expect(page.getByText("synthetic result")).toBeVisible();
  expect(searches).toHaveLength(1);
});

test("marks the old result stale and stops refresh after a range rejection", async ({ page }) => {
  await installSources(page);
  let searches = 0;
  await page.route("**/api/v1/search/page", async (route) => {
    const request = route.request().postDataJSON() as { offset?: number };
    if (request.offset === 0) searches += 1;
    if (request.offset === 0 && searches === 2) {
      await route.fulfill({ status: 400, contentType: "application/json", json: {
        error_code: 1101, error_message: "Диапазон слишком велик", error_details: { code: "QUERY_RANGE_EXCEEDED", retryable: false },
      } });
      return;
    }
    await fulfill(route, snapshot);
  });
  await page.goto("/");
  await page.getByRole("button", { name: "Найти" }).click();
  await expect(page.getByText("synthetic result")).toBeVisible();
  const refresh = page.getByLabel("Обновление");
  await refresh.evaluate((select) => select.append(new Option("50 ms", "0.05")));
  await refresh.selectOption("0.05");
  await expect(page.getByText("Автообновление приостановлено", { exact: true })).toBeVisible();
  await expect(page.getByText("Показаны устаревшие результаты")).toBeVisible();
  await page.waitForTimeout(150);
  expect(searches).toBe(2);
  await selectTimeRange(page, "1h");
  await page.getByRole("button", { name: "Найти" }).click();
  await expect(page.getByText("synthetic result")).toBeVisible();
  await expect(page.getByText("Автообновление приостановлено")).toHaveCount(0);
});

test("pauses refresh and preserves aggregate data after a range error", async ({ page }) => {
  await installSources(page);
  let aggregates = 0;
  await page.route("**/api/v1/search/page", (route) => fulfill(route, snapshot));
  await page.route("**/api/v1/search/aggregate", async (route) => {
    aggregates += 1;
    const body = route.request().postDataJSON() as { widgets: Array<{ widget_id: string }> };
    if (aggregates === 2) {
      await fulfill(route, {
        request_id: "aggregate-error", source_id: "victorialogs", resolved_time_range: range,
        results: body.widgets.map(({ widget_id }) => ({ widget_id, status: "error", code: "QUERY_RANGE_EXCEEDED", message: "Диапазон слишком велик", retryable: false })),
      });
      return;
    }
    await fulfill(route, {
      request_id: "aggregate-ready", source_id: "victorialogs", resolved_time_range: range,
      results: body.widgets.map(({ widget_id }) => ({ widget_id, status: "ready", rows: [{ values: { count: 1 } }], truncated: false })),
    });
  });
  await page.goto("/");
  await page.getByRole("button", { name: "Найти" }).click();
  await expect(page.locator("output[aria-label='Количество сообщений']")).toContainText("1");
  await page.getByRole("button", { name: "Редактировать Количество сообщений" }).click();
  await page.getByLabel("Дополнительный фильтр").fill("level:INFO");
  await page.getByRole("button", { name: "Применить", exact: true }).click();
  await expect.poll(() => aggregates).toBe(1);
  await expect(page.locator("output[aria-label='Количество сообщений']")).toContainText("1");
  await page.getByRole("button", { name: "Редактировать Количество сообщений" }).click();
  await page.getByRole("button", { name: "Обновить предпросмотр" }).click();
  await expect(page.getByText("Показаны устаревшие результаты")).toBeVisible();
  await page.getByRole("button", { name: "Закрыть редактор Количество сообщений" }).click();
  const refresh = page.getByLabel("Обновление");
  await refresh.evaluate((select) => select.append(new Option("50 ms", "0.05")));
  await refresh.selectOption("0.05");
  await expect(page.getByText("Автообновление приостановлено", { exact: true })).toBeVisible();
  await page.waitForTimeout(150);
  expect(aggregates).toBe(2);
  await expect(page.locator("output[aria-label='Количество сообщений']")).toContainText("1");
});

async function installSources(page: Page, maxRangeSeconds?: number) {
  await page.route("**/api/v1/search/aggregate", async (route) => {
    const body = route.request().postDataJSON() as { widgets: Array<{ widget_id: string }> };
    await fulfill(route, { request_id: "range-aggregate", source_id: "victorialogs", resolved_time_range: range,
      results: body.widgets.map(({ widget_id }) => ({ widget_id, status: "ready", rows: [{ values: { count: 1 } }], truncated: false })) });
  });
  await mockHits(page, snapshot);
  await page.route("**/api/v1/sources", (route) => route.fulfill({ json: {
    sources: [{ id: "victorialogs", name: "VictoriaLogs" }], default_source_id: "victorialogs",
    ...(maxRangeSeconds === undefined ? {} : { query_limits: { max_range_seconds: maxRangeSeconds, max_page_offset: 9900, max_aggregation_buckets: 1000, search_deadline_seconds: 10, count_deadline_seconds: 6, aggregate_deadline_seconds: 8 } }),
  } }));
  await page.route("**/api/v1/streams*", (route) => route.fulfill({ json: { source_id: "victorialogs", revision: "fixture-v1", streams: [], resolved_time_range: range, complete: false } }));
}

async function fulfill(route: Route, json: object) {
  const response = route.request().url().endsWith("/search/page") && "logs" in json
    ? pageFixture(json as Parameters<typeof pageFixture>[0]) : json;
  await route.fulfill({ status: 200, contentType: "application/json", json: response });
}
