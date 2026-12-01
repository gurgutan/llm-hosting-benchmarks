import { expect, test, type Page } from "@playwright/test";
import { readFile } from "node:fs/promises";
import { hitsFixture, mockHits, pageFixture } from "./search-api";

const range = { start: "2026-09-05T09:45:00Z", end: "2026-09-05T10:00:00Z" };

test.beforeEach(async ({ page }) => {
  await page.route("**/api/v1/version", (route) => route.fulfill({ json: { backend_version: "pagination-fixture" } }));
});

test("table pagination fetches beyond the legacy limit and preserves the executed interval", async ({ page }) => {
  const requests: Record<string, unknown>[] = [];
  const counts: Record<string, unknown>[] = [];
  page.on("request", (request) => {
    if (request.url().endsWith("/search/hits")) counts.push(request.postDataJSON());
  });
  await mockHits(page, { request_id: "fixture", source_id: "victorialogs", resolved_time_range: range, hits: { timestamps: [], values: [], total: 1250 } });
  await page.route("**/api/v1/sources", (route) => route.fulfill({ json: {
    default_source_id: "victorialogs", sources: [{ id: "victorialogs", name: "VictoriaLogs" }],
    query_limits: { max_page_offset: 9900, max_range_seconds: 345600, search_deadline_seconds: 10, aggregate_deadline_seconds: 8, count_deadline_seconds: 6 },
  } }));
  await page.route("**/api/v1/streams*", (route) => route.fulfill({ json: {
    source_id: "victorialogs", revision: "fixture", streams: [],
  } }));
  await page.route("**/api/v1/search/page", async (route) => {
    const request = route.request().postDataJSON();
    requests.push(request);
    const offset = Number(request.offset ?? 0);
    const logs = Array.from({ length: Math.min(100, 1250 - offset) }, (_, i) => ({
      _time: "2026-09-05T09:59:00Z", _msg: `row ${offset + i + 1}`,
    }));
    await route.fulfill({ json: pageFixture({ request_id: "fixture", source_id: "victorialogs", resolved_time_range: range,
      logs, has_next: offset + 100 < 1250,
      hits: { timestamps: [], values: [], total: 1250 }, warnings: [], timings_ms: { total: 1, logs: 1, hits: 1 },
    }) });
  });
  await page.route("**/api/v1/search/aggregate", (route) => route.fulfill({ json: {
    request_id: "fixture", source_id: "victorialogs", resolved_time_range: range, results: [],
  } }));
  await page.goto("/");
  await page.getByRole("button", { name: "Найти", exact: true }).click();
  await expect(page.getByRole("button", { name: "row 1", exact: true })).toBeVisible();
  const widget = page.getByRole("heading", { name: "Все сообщения" }).locator("xpath=ancestor::article");
  const pagination = widget.locator(":scope > .table-pagination");
  await expect(pagination).toContainText("1250 событий · 13 страниц");
  await expect(pagination).not.toContainText("100 строк на страницу");
  const [widgetBox, paginationBox] = await Promise.all([widget.boundingBox(), pagination.boundingBox()]);
  expect(Math.round((paginationBox?.y ?? 0) + (paginationBox?.height ?? 0))).toBe(Math.round((widgetBox?.y ?? 0) + (widgetBox?.height ?? 0)));
  await page.getByRole("button", { name: "Следующая страница", exact: true }).click();
  await expect(page.getByRole("button", { name: "row 101", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Последняя страница", exact: true }).click();
  await expect(page.getByRole("button", { name: "row 1201", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Следующая страница", exact: true })).toBeDisabled();
  expect(requests.find((request) => request.offset === 1200)).toMatchObject({ limit: 100,
    time_range: { type: "absolute", ...range }, sort_field: "_time", sort_direction: "descending" });
  await page.getByRole("button", { name: "Первая страница", exact: true }).click();
  await expect(page.getByRole("button", { name: "row 1", exact: true })).toBeVisible();
  expect(requests.map(({ offset }) => offset)).toEqual([0, 100, 1200]);
  expect(counts).toHaveLength(1);
  expect(counts[0]).toMatchObject({ source_id: "victorialogs", time_range: { type: "absolute", ...range } });
});

async function boundedSearch(page: Page, total: number, count: "ready" | "unavailable" | "pending", maxOffset: number) {
  const pages: Record<string, unknown>[] = [];
  const counts: Record<string, unknown>[] = [];
  const exports: Record<string, unknown>[] = [];
  const releaseCount = deferred();
  const countFinished = deferred();
  const countAvailable = count === "ready";
  await page.route("**/api/v1/sources", (route) => route.fulfill({ json: {
    default_source_id: "victorialogs", sources: [{ id: "victorialogs", name: "VictoriaLogs" }],
    query_limits: { max_page_offset: maxOffset, max_range_seconds: 345600, search_deadline_seconds: 10, aggregate_deadline_seconds: 8, count_deadline_seconds: 6 },
  } }));
  const response = (request: Record<string, unknown>) => {
    const offset = Number(request.offset ?? 0);
    const limit = Number(request.limit ?? 100);
    return { request_id: `bounded-${offset}-${limit}`, source_id: "victorialogs", resolved_time_range: range,
      logs: Array.from({ length: Math.min(limit, total - offset) }, (_, index) => ({
        _time: "2026-09-05T09:59:00Z", _msg: `bounded row ${offset + index + 1}`,
      })),
      has_next: offset + limit < total, total_count: countAvailable ? total : null,
      hits: { timestamps: [], values: [], total: countAvailable ? total : 0 },
      warnings: countAvailable ? [] : [{ code: "UPSTREAM_TIMEOUT", message: "Count unavailable", retryable: true }],
      timings_ms: { total: 1, logs: 1, hits: 1 } };
  };
  await page.route("**/api/v1/search/page", async (route) => {
    const request = route.request().postDataJSON();
    pages.push(request);
    await route.fulfill({ json: pageFixture({ ...response(request), warnings: [] }) });
  });
  await page.route("**/api/v1/search/hits", async (route) => {
    counts.push(route.request().postDataJSON());
    if (count === "pending") await releaseCount.promise;
    if (count === "unavailable") {
      await route.fulfill({ status: 504, json: { error_code: 1201, error_message: "Count unavailable",
        error_details: { code: "QUERY_TIMEOUT", retryable: true } } });
    } else {
      await route.fulfill({ json: hitsFixture({ request_id: "bounded-count", source_id: "victorialogs", resolved_time_range: range,
        hits: { timestamps: [range.start], values: [total], total } }) }).catch(() => {});
    }
    countFinished.resolve();
  });
  await page.route("**/api/v1/search", async (route) => {
    const request = route.request().postDataJSON();
    exports.push(request);
    await route.fulfill({ json: response(request) });
  });
  await page.route("**/api/v1/search/aggregate", (route) => route.fulfill({ json: {
    request_id: "bounded", source_id: "victorialogs", resolved_time_range: range, results: [],
  } }));
  await page.goto("/");
  await page.getByRole("button", { name: "Найти", exact: true }).click();
  await expect(page.getByRole("button", { name: "bounded row 1", exact: true })).toBeVisible();
  page.on("close", () => releaseCount.resolve());
  return { pages, counts, exports, releaseCount, countFinished };
}

test("the last available page differs from the actual last page and never crosses the source cap", async ({ page }) => {
  const requests = await boundedSearch(page, 1250, "ready", 200);
  const pagination = page.getByRole("navigation", { name: "Страницы таблицы" });
  await expect(pagination).toContainText("1250 событий · 13 страниц");
  await expect(pagination).toContainText("Доступно страниц: 3");
  await expect(pagination.getByRole("button", { name: "Последняя страница", exact: true })).toHaveCount(0);
  await pagination.getByRole("button", { name: "Последняя доступная страница", exact: true }).click();
  await expect(page.getByRole("button", { name: "bounded row 201", exact: true })).toBeVisible();
  await expect(pagination.getByRole("button", { name: "Следующая страница", exact: true })).toBeDisabled();
  await expect(pagination.getByRole("button", { name: "Последняя доступная страница", exact: true })).toBeDisabled();
  await expect(pagination.getByRole("button", { name: "4", exact: true })).toHaveCount(0);
  expect(requests.pages.find((request) => request.offset === 200)).toMatchObject({
    limit: 100, time_range: { type: "absolute", ...range }, sort_field: "_time", sort_direction: "descending",
  });
  expect(requests.pages.map(({ offset }) => offset)).toEqual([0, 200]);
  expect(requests.counts).toHaveLength(1);
});

test("unknown count uses has_next but stops at the allowed depth", async ({ page }) => {
  const requests = await boundedSearch(page, 1250, "unavailable", 100);
  const pagination = page.getByRole("navigation", { name: "Страницы таблицы" });
  await expect(page.getByRole("region", { name: "Результат поиска" })).toContainText("Количество недоступно");
  await expect(pagination.getByRole("button", { name: "Последняя страница", exact: true })).toHaveCount(0);
  await pagination.getByRole("button", { name: "Следующая страница", exact: true }).click();
  await expect(page.getByRole("button", { name: "bounded row 101", exact: true })).toBeVisible();
  await expect(pagination.getByRole("button", { name: "Следующая страница", exact: true })).toBeDisabled();
  await expect(pagination).toContainText("Сузьте запрос или диапазон времени");
  await pagination.getByRole("button", { name: "Первая страница", exact: true }).click();
  await expect(page.getByRole("button", { name: "bounded row 1", exact: true })).toBeVisible();
  await pagination.getByRole("button", { name: "Следующая страница", exact: true }).click();
  await expect(page.getByRole("button", { name: "bounded row 101", exact: true })).toBeVisible();
  await expect(pagination.getByRole("button", { name: "Следующая страница", exact: true })).toBeDisabled();
  expect(requests.pages.map(({ offset }) => offset)).toEqual([0, 100]);
  expect(requests.counts).toHaveLength(1);
});

test("pending count respects the cap and a late exact count cannot expand navigable pages", async ({ page }) => {
  const requests = await boundedSearch(page, 1250, "pending", 200);
  const pagination = page.getByRole("navigation", { name: "Страницы таблицы" });
  await expect(page.getByRole("region", { name: "Результат поиска" })).toContainText("Количество: загрузка…");
  await expect(pagination.getByRole("button", { name: "Последняя страница", exact: true })).toHaveCount(0);
  await pagination.getByRole("button", { name: "Следующая страница", exact: true }).click();
  await expect(page.getByRole("button", { name: "bounded row 101", exact: true })).toBeVisible();
  await pagination.getByRole("button", { name: "Следующая страница", exact: true }).click();
  await expect(page.getByRole("button", { name: "bounded row 201", exact: true })).toBeVisible();
  await expect(pagination.getByRole("button", { name: "Следующая страница", exact: true })).toBeDisabled();
  await expect(pagination).toContainText("Доступно страниц: 3");
  await expect(pagination.getByRole("button", { name: "4", exact: true })).toHaveCount(0);
  expect(requests.pages.map(({ offset }) => offset)).toEqual([0, 100, 200]);
  expect(requests.counts).toHaveLength(1);
  requests.releaseCount.resolve();
  await requests.countFinished.promise;
  await expect(pagination).toContainText("1250 событий · 13 страниц");
  await expect(pagination).toContainText("Доступно страниц: 3");
  await expect(pagination.getByRole("button", { name: "Последняя страница", exact: true })).toHaveCount(0);
  await expect(pagination.getByRole("button", { name: "Последняя доступная страница", exact: true })).toBeDisabled();
  await expect(pagination.getByRole("button", { name: "Следующая страница", exact: true })).toBeDisabled();
  await expect(pagination.getByRole("button", { name: "4", exact: true })).toHaveCount(0);
  await pagination.getByRole("button", { name: "Первая страница", exact: true }).click();
  await expect(page.getByRole("button", { name: "bounded row 1", exact: true })).toBeVisible();
  await pagination.getByRole("button", { name: "Последняя доступная страница", exact: true }).click();
  await expect(page.getByRole("button", { name: "bounded row 201", exact: true })).toBeVisible();
  expect(requests.pages.map(({ offset }) => offset)).toEqual([0, 100, 200]);
  expect(requests.counts).toHaveLength(1);
  expect(requests.counts[0]).toMatchObject({ source_id: "victorialogs", time_range: { type: "absolute", ...range } });
});

test("a partial final page within the cap remains the real end of results", async ({ page }) => {
  const requests = await boundedSearch(page, 150, "ready", 200);
  const pagination = page.getByRole("navigation", { name: "Страницы таблицы" });
  await pagination.getByRole("button", { name: "Последняя страница", exact: true }).click();
  await expect(page.getByRole("button", { name: "bounded row 150", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "bounded row 151", exact: true })).toHaveCount(0);
  await expect(pagination.getByRole("button", { name: "Следующая страница", exact: true })).toBeDisabled();
  await expect(pagination.getByRole("button", { name: "Последняя доступная страница", exact: true })).toHaveCount(0);
  await expect(pagination).not.toContainText("Доступно страниц");
  expect(requests.pages.map(({ offset }) => offset)).toEqual([0, 100]);
  expect(requests.counts).toHaveLength(1);
});

test("page-one cap preserves a 10000-event export and warns when more events remain", async ({ page }, testInfo) => {
  const requests = await boundedSearch(page, 10001, "unavailable", 0);
  await expect(page.getByRole("button", { name: "Следующая страница", exact: true })).toBeDisabled();
  await page.getByRole("button", { name: "Экспорт сообщений", exact: true }).click();
  const downloadPromise = page.waitForEvent("download");
  await page.getByRole("button", { name: "Начать загрузку", exact: true }).click();
  const download = await downloadPromise;
  const path = testInfo.outputPath("pagination-export.jsonl");
  await download.saveAs(path);
  const lines = (await readFile(path, "utf8")).trim().split("\n");
  expect(lines).toHaveLength(10000);
  expect(JSON.parse(lines[9999])).toMatchObject({ _msg: "bounded row 10000" });
  expect(requests.exports).toHaveLength(1);
  expect(requests.exports[0]).toMatchObject({
    limit: 10000,
    offset: 0, time_range: { type: "absolute", ...range }, sort_field: "_time", sort_direction: "descending",
  });
  await expect(page.getByText("Выгружено не всё: только 10000 сообщений", { exact: true })).toBeVisible();
});

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((complete) => { resolve = complete; });
  return { promise, resolve };
}
