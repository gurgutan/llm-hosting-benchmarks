import type { Page, Route } from "@playwright/test";
import { readFile } from "node:fs/promises";
import { expect, test } from "./workspace-api";

const range = { start: "2026-10-01T09:45:00Z", end: "2026-10-01T10:00:00Z" };
type ApiRequest = { path: string; body: Record<string, unknown> };

test("shows all 100 first-page events while count is blocked and reuses the eventual count", async ({ page }) => {
  const requests = await installApi(page);
  const release = deferred();
  await page.route("**/api/v1/search/hits", async (route) => {
    await release.promise;
    await route.fulfill({ json: countResponse(201) });
  });
  await submit(page);

  const table = page.getByRole("table", { name: "Логи" });
  await expect(table.getByRole("button", { name: /^row \d+$/ })).toHaveCount(100);
  await expect(page.getByRole("button", { name: "row 1", exact: true })).toBeVisible();
  await expect(page.getByRole("region", { name: "Результат поиска" })).toContainText("Количество: загрузка…");
  await expect(page.getByRole("button", { name: "Следующая страница", exact: true })).toBeEnabled();
  await expect(page.getByRole("button", { name: "Последняя страница", exact: true })).toHaveCount(0);
  expect(requests.map(({ path }) => path)).toEqual(["/api/v1/search/page", "/api/v1/search/hits"]);

  release.resolve();
  await expect(page.locator("output[aria-label='Количество сообщений']")).toHaveText("201");
  await expect(page.getByRole("region", { name: "Результат поиска" })).toContainText("201 событие");
  await expect(page.getByRole("navigation", { name: "Страницы таблицы" })).toContainText("201 событий · 3 страниц");
  expect(requests).toHaveLength(2);
  expect(requests[0].body.limit).toBe(100);
  expect(requests[1].body.time_range).toEqual({ type: "absolute", ...range });
});

test("finishes an open count preview when the shared blocked count completes", async ({ page }) => {
  const requests = await installApi(page);
  const release = deferred();
  await page.route("**/api/v1/search/hits", async (route) => {
    await release.promise;
    await route.fulfill({ json: countResponse(201) });
  });
  await submit(page);
  await expect(page.getByRole("button", { name: "row 1", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Редактировать Количество сообщений", exact: true }).click();
  const refreshPreview = page.getByRole("button", { name: "Обновить предпросмотр", exact: true });
  await refreshPreview.click();
  await expect(page.locator(".workspace-preview").getByRole("status")).toContainText("Загрузка");
  await expect(refreshPreview).toBeDisabled();
  expect(requests.map(({ path }) => path)).toEqual(["/api/v1/search/page", "/api/v1/search/hits"]);

  release.resolve();
  await expect(page.locator(".workspace-preview .workspace-single-number")).toHaveText("201");
  await expect(refreshPreview).toBeEnabled();
  await refreshPreview.click();
  await expect(page.locator(".workspace-preview .workspace-single-number")).toHaveText("201");
  expect(requests).toHaveLength(2);
});

test("pauses refresh after a filtered-table count range error and ignores late main count", async ({ page }) => {
  const requests = await installApi(page);
  const releaseMainCount = deferred();
  const mainCountFinished = deferred();
  const releaseFilteredCount = deferred();
  await page.route("**/api/v1/search/page", (route) => {
    const filter = route.request().postDataJSON().filter_clause;
    return route.fulfill({ json: filter ? { ...pageResponse(0), has_next: false,
      logs: [{ _time: range.start, _msg: "filtered table event", level: "ERROR" }] } : pageResponse(0) });
  });
  await page.route("**/api/v1/search/hits", async (route) => {
    if (route.request().postDataJSON().filter_clause) {
      await releaseFilteredCount.promise;
      await route.fulfill({ status: 400, json: {
        error_code: 1101, error_message: "Диапазон подсчёта слишком велик",
        error_details: { code: "QUERY_RANGE_EXCEEDED", retryable: false },
      } });
      return;
    }
    await releaseMainCount.promise;
    await route.fulfill({ json: countResponse(303) }).catch(() => undefined);
    mainCountFinished.resolve();
  });
  await submit(page);
  await expect(page.getByRole("button", { name: "row 1", exact: true })).toBeVisible();
  const refresh = page.getByLabel("Обновление");
  await refresh.selectOption("5");
  await page.getByRole("button", { name: "Редактировать Все сообщения", exact: true }).click();
  await page.getByLabel("Дополнительный фильтр").fill("level:ERROR");
  await page.getByRole("button", { name: "Применить", exact: true }).click();
  await expect(page.getByRole("button", { name: "filtered table event", exact: true })).toBeVisible();
  await expect.poll(() => requests.filter(({ path }) => path.endsWith("/hits")).length).toBe(2);

  releaseFilteredCount.resolve();
  await expect(page.getByText("Автообновление приостановлено", { exact: true })).toBeVisible();
  await expect(page.getByText("Показаны устаревшие результаты")).toBeVisible();
  await expect(page.getByRole("button", { name: "filtered table event", exact: true })).toBeVisible();
  releaseMainCount.resolve();
  await mainCountFinished.promise;
  await expect(page.getByRole("region", { name: "Результат поиска" })).toContainText("Предыдущее количество: недоступно");
  await expect(page.locator("output[aria-label='Количество сообщений']")).toHaveCount(0);
  await refresh.evaluate((select) => select.append(new Option("50 ms", "0.05")));
  await refresh.selectOption("0.05");
  await page.waitForTimeout(150);
  expect(requests.filter(({ path }) => path.endsWith("/page"))).toHaveLength(2);
  expect(requests.filter(({ path }) => path.endsWith("/hits"))).toHaveLength(2);
});

test("keeps events and forward pagination available after the count deadline", async ({ page }) => {
  const requests = await installApi(page);
  await page.route("**/api/v1/search/hits", (route) => route.fulfill({ status: 504, json: {
    error_code: 1201, error_message: "Подсчёт превысил deadline", error_details: { code: "QUERY_TIMEOUT", retryable: true },
  } }));
  await submit(page);

  await expect(page.getByRole("button", { name: "row 1", exact: true })).toBeVisible();
  await expect(page.getByRole("region", { name: "Результат поиска" })).toContainText("Количество недоступно");
  await expect(page.locator(".widget-card").filter({ has: page.getByRole("heading", { name: "Количество сообщений", exact: true }) })).toContainText("Количество недоступно");
  await expect(page.locator("output[aria-label='Количество сообщений']")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Найти", exact: true })).toBeEnabled();
  await page.getByRole("button", { name: "Следующая страница", exact: true }).click();
  await expect(page.getByRole("button", { name: "row 101", exact: true })).toBeVisible();
  expect(requests.map(({ path }) => path)).toEqual(["/api/v1/search/page", "/api/v1/search/hits", "/api/v1/search/page"]);
});

test("fetches only events for the next page and retains the executed absolute scope", async ({ page }) => {
  const requests = await installApi(page);
  await submit(page, "service:api");
  await expect(page.locator("output[aria-label='Количество сообщений']")).toHaveText("201");
  await expect(page.getByRole("button", { name: "row 1", exact: true })).toBeVisible();
  await page.getByLabel("LogsQL запрос").fill("draft:ignored");
  await page.getByRole("button", { name: "Следующая страница", exact: true }).click();
  await expect(page.getByRole("button", { name: "row 101", exact: true })).toBeVisible();

  expect(requests.map(({ path }) => path)).toEqual(["/api/v1/search/page", "/api/v1/search/hits", "/api/v1/search/page"]);
  expect(requests.at(-1)?.body).toMatchObject({ query: "service:api", source_id: "victorialogs", limit: 100, offset: 100,
    time_range: { type: "absolute", ...range }, sort_field: "_time", sort_direction: "descending" });
  await expect(page.locator("output[aria-label='Количество сообщений']")).toHaveText("201");
  await page.getByRole("button", { name: "Первая страница", exact: true }).click();
  await expect(page.getByRole("button", { name: "row 1", exact: true })).toBeVisible();
  expect(requests).toHaveLength(3);
});

test("ignores a late count from the preceding search generation", async ({ page }) => {
  const requests = await installApi(page);
  const releaseOld = deferred();
  const oldFinished = deferred();
  const releaseNew = deferred();
  await page.route("**/api/v1/search/page", (route) => {
    const query = route.request().postDataJSON().query;
    return route.fulfill({ json: { ...pageResponse(0), logs: [{ _time: range.start, _msg: `${query} result` }] } });
  });
  await page.route("**/api/v1/search/hits", async (route) => {
    const old = route.request().postDataJSON().query === "old";
    if (old) await releaseOld.promise;
    else await releaseNew.promise;
    await route.fulfill({ json: countResponse(old ? 111 : 202) }).catch(() => undefined);
    if (old) oldFinished.resolve();
  });
  await submit(page, "old");
  await expect(page.getByRole("button", { name: "old result", exact: true })).toBeVisible();
  await expect(page.getByRole("region", { name: "Результат поиска" })).toContainText("Количество: загрузка…");
  const refresh = page.getByLabel("Обновление");
  await refresh.evaluate((select) => select.append(new Option("50 ms", "0.05")));
  await refresh.selectOption("0.05");
  await page.waitForTimeout(150);
  expect(requests.filter(({ path }) => path.endsWith("/page"))).toHaveLength(1);
  expect(requests.filter(({ path }) => path.endsWith("/hits"))).toHaveLength(1);
  await page.getByLabel("LogsQL запрос").fill("new");
  await page.getByLabel("LogsQL запрос").press("Enter");
  await expect(page.getByRole("button", { name: "new result", exact: true })).toBeVisible();
  await refresh.selectOption("0");
  releaseNew.resolve();
  await expect(page.locator("output[aria-label='Количество сообщений']")).toHaveText("202");

  releaseOld.resolve();
  await oldFinished.promise;
  await expect(page.locator("output[aria-label='Количество сообщений']")).toHaveText("202");
  await expect(page.getByRole("region", { name: "Результат поиска" })).toContainText("202 события");
  await expect(page.getByText("old result", { exact: true })).toHaveCount(0);
  expect(requests.filter(({ path }) => path.endsWith("/page")).map(({ body }) => body.query)).toEqual(["old", "new"]);
  expect(requests.filter(({ path }) => path.endsWith("/hits"))).toHaveLength(2);
});

test("executes a locally filtered scalar count independently of the workspace count", async ({ page }) => {
  const requests = await installApi(page);
  await submit(page);
  await expect(page.locator("output[aria-label='Количество сообщений']")).toHaveText("201");
  await page.getByRole("button", { name: "Редактировать Количество сообщений", exact: true }).click();
  await page.getByLabel("Дополнительный фильтр").fill("level:ERROR");
  await page.getByRole("button", { name: "Применить", exact: true }).click();
  await expect(page.locator("output[aria-label='Количество сообщений']")).toHaveText("17");
  await expect(page.getByRole("region", { name: "Результат поиска" })).toContainText("201 событие");
  expect(requests.filter(({ path }) => path.endsWith("/hits"))).toHaveLength(1);
  expect(requests.filter(({ path }) => path.endsWith("/aggregate"))).toHaveLength(1);
  expect(JSON.stringify(requests.at(-1)?.body)).toContain("level:ERROR");
});

test("preserves the legacy search contract for a bounded export", async ({ page }) => {
  const requests = await installApi(page);
  await page.route("**/api/v1/search", (route) => route.fulfill({ json: {
    ...pageResponse(0), logs: [{ _time: range.start, _msg: "export fixture" }],
    hits: { timestamps: [], values: [], total: 1 },
  } }));
  await submit(page);
  await expect(page.getByRole("button", { name: "row 1", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Экспорт сообщений", exact: true }).click();
  await page.getByLabel("Лимит сообщений", { exact: true }).fill("1");
  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: "Начать загрузку", exact: true }).click();
  const file = await download;
  expect(file.suggestedFilename()).toMatch(/\.jsonl$/);
  expect(JSON.parse((await readFile((await file.path())!, "utf8")).trim())).toEqual({ _time: range.start, _msg: "export fixture" });
  expect(requests.at(-1)).toMatchObject({ path: "/api/v1/search", body: { limit: 1, time_range: { type: "absolute", ...range } } });
});

async function installApi(page: Page): Promise<ApiRequest[]> {
  const requests: ApiRequest[] = [];
  page.on("request", (request) => {
    const path = new URL(request.url()).pathname;
    if (request.method() === "POST" && ["/api/v1/search", "/api/v1/search/page", "/api/v1/search/hits", "/api/v1/search/aggregate"].includes(path)) {
      requests.push({ path, body: request.postDataJSON() });
    }
  });
  await page.route("**/api/v1/sources", (route) => route.fulfill({ json: {
    default_source_id: "victorialogs", sources: [{ id: "victorialogs", name: "VictoriaLogs" }],
    query_limits: { max_range_seconds: 345600, max_page_offset: 9900, search_deadline_seconds: 10, aggregate_deadline_seconds: 8, count_deadline_seconds: 6 },
  } }));
  await page.route("**/api/v1/search/fields", (route) => route.fulfill({ json: {
    request_id: "fields", source_id: "victorialogs", resolved_time_range: range, fields: ["_time", "_msg", "service", "level"],
  } }));
  await page.route("**/api/v1/search/field-values", (route) => route.fulfill({ json: {
    request_id: "values", source_id: "victorialogs", resolved_time_range: range, values: [], truncated: false,
  } }));
  await page.route("**/api/v1/search/page", (route) => route.fulfill({ json: pageResponse(Number(route.request().postDataJSON().offset ?? 0)) }));
  await page.route("**/api/v1/search/hits", (route) => route.fulfill({ json: countResponse(201) }));
  await page.route("**/api/v1/search/aggregate", (route) => aggregateResponse(route));
  return requests;
}

function pageResponse(offset: number) {
  return {
    request_id: `page-${offset}`, source_id: "victorialogs", resolved_time_range: range,
    logs: Array.from({ length: Math.min(100, 201 - offset) }, (_, index) => ({
      _time: range.start, _msg: `row ${offset + index + 1}`, service: "api", level: "INFO",
    })),
    has_next: offset + 100 < 201, warnings: [], timings_ms: { total: 1, logs: 1, hits: 0 },
  };
}

function countResponse(total: number) {
  return { request_id: "count", source_id: "victorialogs", resolved_time_range: range,
    hits: { timestamps: [range.start], values: [total], total }, timings_ms: { total: 1, hits: 1 } };
}

function aggregateResponse(route: Route) {
  const { widgets } = route.request().postDataJSON();
  return route.fulfill({ json: { request_id: "filtered-count", source_id: "victorialogs", resolved_time_range: range,
    results: widgets.map((widget: { widget_id: string }) => ({ status: "ready", widget_id: widget.widget_id,
      rows: [{ values: { count: 17 } }], truncated: false })) } });
}

async function submit(page: Page, query = "*") {
  await page.goto("/");
  await page.getByLabel("LogsQL запрос").fill(query);
  await page.getByRole("button", { name: "Найти", exact: true }).click();
}

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((complete) => { resolve = complete; });
  return { promise, resolve };
}
