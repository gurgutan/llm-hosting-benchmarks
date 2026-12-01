import { type Page, type Route } from "@playwright/test";

import { hitsFixture, mockHits, pageFixture } from "./search-api";
import { expect, test } from "./workspace-api";

const range = { start: "2026-10-01T10:00:00Z", end: "2026-10-01T10:15:00Z" };
const snapshot = {
  request_id: "refresh-fixture", source_id: "fixture", resolved_time_range: range,
  logs: [{ _time: "2026-10-01T10:01:00Z", _msg: "initial event" }],
  hits: { timestamps: [], values: [], total: 1 }, warnings: [], timings_ms: { total: 1, hits: 1, logs: 1 },
};

test.beforeEach(async ({ page }) => {
  await page.route("**/api/v1/sources", (route) => route.fulfill({ json: {
    sources: [{ id: "fixture", name: "Fixture" }], default_source_id: "fixture",
    query_limits: { max_range_seconds: 345600, max_page_offset: 9900, search_deadline_seconds: 10, count_deadline_seconds: 6, aggregate_deadline_seconds: 8 },
  } }));
  await mockHits(page, snapshot);
  await page.route("**/api/v1/search/aggregate", (route) => readyAggregate(route));
});

test("a 6s page finishes with refresh=5s and the next cycle waits another 5s", async ({ page }) => {
  const starts: number[] = [];
  let completedAt = 0;
  const failures: string[] = [];
  page.on("requestfailed", (request) => { if (request.url().includes("/search")) failures.push(request.url()); });
  await page.route("**/api/v1/search/page", async (route) => {
    const primary = route.request().postDataJSON().offset === 0 && !route.request().postDataJSON().filter_clause;
    if (primary) {
      starts.push(Date.now());
      if (starts.length === 1) await delay(6000);
    }
    await route.fulfill({ json: pageFixture(snapshot) }).catch(() => {});
    if (primary && starts.length === 1) completedAt = Date.now();
  });
  await page.goto("/");
  await page.getByLabel("Обновление").selectOption("5");
  await page.getByRole("button", { name: "Найти", exact: true }).click();
  await expect.poll(() => starts.length).toBe(1);
  await page.waitForTimeout(5500);
  expect(starts).toHaveLength(1);
  await expect(page.getByRole("button", { name: "initial event", exact: true })).toBeVisible({ timeout: 3000 });
  await expect.poll(() => starts.length, { timeout: 7000 }).toBe(2);
  await page.getByLabel("Обновление").selectOption("0");
  expect(starts[1] - completedAt).toBeGreaterThanOrEqual(4900);
  expect(failures).toHaveLength(0);
});

test("shows 100 events immediately and waits for a 6s count before the next 5s refresh interval", async ({ page }) => {
  const starts: number[] = [];
  const failures: string[] = [];
  let counts = 0;
  let countCompletedAt = 0;
  let aggregates = 0;
  page.on("requestfailed", (request) => { if (request.url().includes("/search")) failures.push(request.url()); });
  page.on("request", (request) => { if (request.url().endsWith("/search/aggregate")) aggregates += 1; });
  await page.route("**/api/v1/search/page", async (route) => {
    starts.push(Date.now());
    await route.fulfill({ json: pageFixture({ ...snapshot, has_next: true,
      logs: Array.from({ length: 100 }, (_, index) => ({ ...snapshot.logs[0], _msg: `event ${index + 1}` })) }) });
  });
  await page.route("**/api/v1/search/hits", async (route) => {
    const first = ++counts === 1;
    expect(route.request().postDataJSON().time_range).toEqual({ type: "absolute", ...range });
    if (first) await delay(6000);
    await route.fulfill({ json: hitsFixture({ ...snapshot, hits: { timestamps: [range.start], values: [201], total: 201 } }) }).catch(() => {});
    if (first) countCompletedAt = Date.now();
  });
  await page.goto("/");
  await page.getByLabel("Обновление").selectOption("5");
  await page.getByRole("button", { name: "Найти", exact: true }).click();
  await expect(page.getByRole("table", { name: "Логи" }).getByRole("button", { name: /^event \d+$/ })).toHaveCount(100, { timeout: 1500 });
  await expect(page.getByRole("region", { name: "Результат поиска" })).toContainText("Количество: загрузка…");
  await expect(page.getByRole("button", { name: "Найти", exact: true })).toBeEnabled();
  await page.waitForTimeout(5500);
  expect(starts).toHaveLength(1);
  expect(counts).toBe(1);
  await expect(page.locator("output[aria-label='Количество сообщений']")).toHaveText("201", { timeout: 2000 });
  await expect.poll(() => starts.length, { timeout: 7000 }).toBe(2);
  await page.getByLabel("Обновление").selectOption("0");
  expect(starts[1] - countCompletedAt).toBeGreaterThanOrEqual(4900);
  expect(aggregates).toBe(0);
  expect(failures).toHaveLength(0);
});

test("a fast page waits for the 6s table, 7s aggregate and 8s filtered count before its 5s interval", async ({ page }) => {
  const starts: number[] = [];
  let measured = false;
  let tableCompletedAt = 0;
  let aggregateCompletedAt = 0;
  let countCompletedAt = 0;
  let tableCalls = 0;
  let aggregateCalls = 0;
  let countCalls = 0;
  const failures: string[] = [];
  page.on("requestfailed", (request) => { if (request.url().includes("/search")) failures.push(request.url()); });
  await page.route("**/api/v1/search/page", async (route) => {
    const filtered = Boolean(route.request().postDataJSON().filter_clause);
    const firstTable = measured && filtered && ++tableCalls === 1;
    if (measured && !filtered) starts.push(Date.now());
    if (firstTable) await delay(6000);
    await route.fulfill({ json: pageFixture({ ...snapshot,
      logs: [{ ...snapshot.logs[0], _msg: filtered ? "filtered event" : measured ? "current event" : "initial event" }] }) }).catch(() => {});
    if (firstTable) tableCompletedAt = Date.now();
  });
  await page.route("**/api/v1/search/hits", async (route) => {
    const firstCount = measured && Boolean(route.request().postDataJSON().filter_clause) && ++countCalls === 1;
    if (firstCount) await delay(8000);
    await route.fulfill({ json: hitsFixture(snapshot) }).catch(() => {});
    if (firstCount) countCompletedAt = Date.now();
  });
  await page.route("**/api/v1/search/aggregate", async (route) => {
    const first = measured && ++aggregateCalls === 1;
    if (first) await delay(7000);
    await readyAggregate(route).catch(() => {});
    if (first) aggregateCompletedAt = Date.now();
  });
  await search(page);
  await page.getByRole("button", { name: "Редактировать Количество сообщений", exact: true }).click();
  await page.getByLabel("Дополнительный фильтр").fill("level:ERROR");
  await page.getByRole("button", { name: "Применить", exact: true }).click();
  await expect(page.locator("output[aria-label='Количество сообщений']")).toHaveText("1");
  await page.getByRole("button", { name: "Добавить виджет", exact: true }).click();
  await page.getByRole("dialog", { name: "Добавить виджет" }).getByRole("button", { name: "Таблица сообщений", exact: true }).click();
  await page.getByLabel("Название", { exact: true }).fill("Filtered messages");
  await page.getByLabel("Дополнительный фильтр").fill("level:WARNING");
  await page.getByRole("button", { name: "Применить", exact: true }).click();
  const filteredTable = page.getByRole("heading", { name: "Filtered messages", exact: true }).locator("xpath=ancestor::article");
  await expect(filteredTable.getByRole("button", { name: "filtered event", exact: true })).toBeVisible();
  await expect(filteredTable.getByRole("navigation", { name: "Страницы таблицы" })).toContainText("1 событий");
  measured = true;
  await page.getByLabel("Обновление").selectOption("5");
  await page.getByRole("button", { name: "Найти", exact: true }).click();
  await expect(page.getByRole("button", { name: "current event", exact: true })).toBeVisible({ timeout: 1500 });
  await expect.poll(() => tableCalls).toBe(1);
  await page.waitForTimeout(5500);
  expect(starts).toHaveLength(1);
  await expect.poll(() => countCompletedAt, { timeout: 4000 }).toBeGreaterThan(0);
  expect(tableCalls).toBe(1);
  expect(aggregateCalls).toBe(1);
  expect(countCalls).toBe(1);
  await expect(filteredTable.getByRole("button", { name: "filtered event", exact: true })).toBeVisible();
  await expect(page.locator("output[aria-label='Количество сообщений']")).toHaveText("1", { timeout: 3000 });
  await expect.poll(() => starts.length, { timeout: 7000 }).toBe(2);
  await page.getByLabel("Обновление").selectOption("0");
  expect(starts[1] - Math.max(tableCompletedAt, aggregateCompletedAt, countCompletedAt)).toBeGreaterThanOrEqual(4900);
  expect(failures).toHaveLength(0);
});

test("expanding an event during automatic page keeps its snapshot readable", async ({ page }) => {
  let searches = 0;
  let release!: () => void;
  const pending = new Promise<void>((resolve) => { release = resolve; });
  await page.route("**/api/v1/search/page", async (route) => {
    const primary = route.request().postDataJSON().offset === 0 && !route.request().postDataJSON().filter_clause;
    if (primary && ++searches === 2) {
      await pending;
      await route.fulfill({ json: pageFixture({ ...snapshot, logs: [{ ...snapshot.logs[0], _msg: "late replacement" }] }) }).catch(() => {});
      return;
    }
    await route.fulfill({ json: pageFixture(snapshot) });
  });
  await search(page);
  await page.getByLabel("Обновление").selectOption("5");
  await expect.poll(() => searches, { timeout: 7000 }).toBe(2);
  await page.getByRole("button", { name: "initial event", exact: true }).click();
  await expect(page.getByLabel("Обновление")).toHaveValue("0");
  release();
  await page.waitForTimeout(300);
  await expect(page.getByLabel("Поля события 1")).toBeVisible();
  await expect(page.getByText("late replacement")).toHaveCount(0);
  expect(searches).toBe(2);
  await page.getByLabel("Обновление").selectOption("5");
  await expect(page.getByLabel("Поля события 1")).toHaveCount(0);
  await expect.poll(() => searches, { timeout: 7000 }).toBe(3);
  await page.getByLabel("Обновление").selectOption("0");
});

test("permanent HTTP failures stop automatic retries and manual Search resumes", async ({ page }) => {
  let searches = 0;
  await page.route("**/api/v1/search/page", async (route) => {
    if (route.request().postDataJSON().offset === 0 && !route.request().postDataJSON().filter_clause && ++searches === 1) {
      await route.fulfill({ status: 400, json: { error_code: 1101, error_message: "Invalid fixture query",
        error_details: { code: "INVALID_QUERY", retryable: false } } });
      return;
    }
    await route.fulfill({ json: pageFixture(snapshot) });
  });
  await page.goto("/");
  await fastRefresh(page);
  await page.getByRole("button", { name: "Найти", exact: true }).click();
  await expect(page.getByText("Автообновление приостановлено", { exact: true })).toBeVisible();
  await page.waitForTimeout(300);
  expect(searches).toBe(1);
  await page.getByRole("button", { name: "Найти", exact: true }).click();
  await expect(page.getByRole("button", { name: "initial event", exact: true })).toBeVisible();
  await page.getByLabel("Обновление").selectOption("0");
  await expect(page.getByText("Автообновление приостановлено", { exact: true })).toHaveCount(0);
  expect(searches).toBeGreaterThanOrEqual(2);
});

test("HTTP 429 uses a delayed retry and recovers without overlapping operations", async ({ page }) => {
  const starts: number[] = [];
  await page.route("**/api/v1/search/page", async (route) => {
    if (route.request().postDataJSON().offset === 0 && !route.request().postDataJSON().filter_clause) {
      starts.push(Date.now());
      if (starts.length === 1) {
        await route.fulfill({ status: 429, json: { error_code: 1101, error_message: "Busy fixture",
          error_details: { code: "UPSTREAM_OVERLOADED", retryable: true } } });
        return;
      }
    }
    await route.fulfill({ json: pageFixture(snapshot) });
  });
  await page.goto("/");
  await fastRefresh(page);
  await page.getByRole("button", { name: "Найти", exact: true }).click();
  await expect(page.getByRole("button", { name: "initial event", exact: true })).toBeVisible();
  await page.getByLabel("Обновление").selectOption("0");
  expect(starts[1] - starts[0]).toBeGreaterThanOrEqual(75);
});

for (const status of [429, 504]) {
  test(`count HTTP ${status} preserves events, applies backoff and recovers`, async ({ page }) => {
    const starts: number[] = [];
    const releaseRetry = deferred();
    let counts = 0;
    await page.route("**/api/v1/search/page", async (route) => {
      starts.push(Date.now());
      await route.fulfill({ json: pageFixture(snapshot) });
    });
    await page.route("**/api/v1/search/hits", async (route) => {
      if (++counts === 1) {
        await route.fulfill({ status, json: { error_code: 1201, error_message: "Count fixture unavailable",
          error_details: { code: status === 429 ? "UPSTREAM_OVERLOADED" : "QUERY_TIMEOUT", retryable: true } } });
        return;
      }
      if (counts === 2) await releaseRetry.promise;
      await route.fulfill({ json: hitsFixture(snapshot) });
    });
    await search(page);
    await expect(page.getByRole("region", { name: "Результат поиска" })).toContainText("Количество недоступно");
    await expect(page.getByText("Автообновление приостановлено", { exact: true })).toHaveCount(0);
    await expect(page.locator("output[aria-label='Количество сообщений']")).toHaveCount(0);
    const selectedAt = Date.now();
    await fastRefresh(page);
    await expect.poll(() => starts.length).toBe(2);
    await page.getByLabel("Обновление").selectOption("0");
    releaseRetry.resolve();
    await expect(page.locator("output[aria-label='Количество сообщений']")).toHaveText("1");
    expect(starts[1] - selectedAt).toBeGreaterThanOrEqual(75);
    expect(counts).toBe(2);
    await expect(page.getByRole("button", { name: "initial event", exact: true })).toBeVisible();
  });
}

test("expanding an automatic page aborts pending count and ignores its late response after resume", async ({ page }) => {
  const releaseOld = deferred();
  const oldFinished = deferred();
  const releaseResumed = deferred();
  let searches = 0;
  let counts = 0;
  await page.route("**/api/v1/search/page", async (route) => {
    const current = ++searches;
    await route.fulfill({ json: pageFixture({ ...snapshot,
      logs: [{ ...snapshot.logs[0], _msg: current === 1 ? "initial event" : current === 2 ? "automatic event" : "resumed event" }] }) });
  });
  await page.route("**/api/v1/search/hits", async (route) => {
    const current = ++counts;
    if (current === 2) await releaseOld.promise;
    if (current === 3) await releaseResumed.promise;
    await route.fulfill({ json: hitsFixture({ ...snapshot,
      hits: { timestamps: [range.start], values: [current === 2 ? 222 : current === 3 ? 333 : 1],
        total: current === 2 ? 222 : current === 3 ? 333 : 1 } }) }).catch(() => {});
    if (current === 2) oldFinished.resolve();
  });
  await search(page);
  await expect(page.locator("output[aria-label='Количество сообщений']")).toHaveText("1");
  await fastRefresh(page);
  await expect(page.getByRole("button", { name: "automatic event", exact: true })).toBeVisible();
  await expect.poll(() => counts).toBe(2);
  await page.getByRole("button", { name: "automatic event", exact: true }).click();
  await expect(page.getByLabel("Обновление")).toHaveValue("0");
  await expect(page.getByLabel("Поля события 1")).toBeVisible();
  await expect(page.getByRole("region", { name: "Результат поиска" })).toContainText("Предыдущее количество");
  releaseOld.resolve();
  await oldFinished.promise;
  await expect(page.getByRole("region", { name: "Результат поиска" })).not.toContainText("222");
  await expect(page.getByLabel("Поля события 1")).toBeVisible();
  expect(searches).toBe(2);
  expect(counts).toBe(2);
  await page.getByLabel("Обновление").selectOption("0.05");
  await expect(page.getByLabel("Поля события 1")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "resumed event", exact: true })).toBeVisible();
  await page.getByLabel("Обновление").selectOption("0");
  releaseResumed.resolve();
  await expect(page.locator("output[aria-label='Количество сообщений']")).toHaveText("333");
  expect(searches).toBe(3);
  expect(counts).toBe(3);
});

test("preserves manual pagination when an event expands during a pending automatic count and resumes refresh", async ({ page }) => {
  const api = await pendingAutomaticCount(page);
  const releasePage = deferred();
  let manualPages = 0;
  const failures: string[] = [];
  page.on("requestfailed", (request) => {
    if (request.url().endsWith("/search/page") && request.postDataJSON().offset === 100) failures.push(request.url());
  });
  await page.route("**/api/v1/search/page", async (route) => {
    if (route.request().postDataJSON().offset !== 100) { await route.fallback(); return; }
    manualPages += 1;
    await releasePage.promise;
    await route.fulfill({ json: pageFixture(eventPage("manual page event")) }).catch(() => {});
  });
  page.on("close", () => releasePage.resolve());
  await search(page);
  await expect(page.locator("output[aria-label='Количество сообщений']")).toHaveText("201");
  await fastRefresh(page);
  await expect(page.getByRole("button", { name: "automatic event", exact: true })).toBeVisible();
  await expect.poll(() => api.counts.length).toBe(2);
  await page.getByRole("button", { name: "Следующая страница", exact: true }).click();
  await expect.poll(() => manualPages).toBe(1);
  await page.getByRole("button", { name: "automatic event", exact: true }).click();
  await expect(page.getByLabel("Обновление")).toHaveValue("0");
  await expect(page.getByLabel("Поля события 1")).toBeVisible();
  releasePage.resolve();
  await expect(page.getByRole("button", { name: "manual page event", exact: true })).toBeVisible();
  expect(manualPages).toBe(1);
  expect(failures).toHaveLength(0);
  api.releaseOld.resolve();
  await api.oldFinished.promise;
  await expect(page.getByRole("region", { name: "Результат поиска" })).not.toContainText("222");
  expect(api.pages).toHaveLength(2);
  await page.getByLabel("Обновление").selectOption("0.05");
  await expect(page.getByRole("button", { name: "resumed event", exact: true })).toBeVisible();
  await page.getByLabel("Обновление").selectOption("0");
  api.releaseResumed.resolve();
  await expect(page.locator("output[aria-label='Количество сообщений']")).toHaveText("333");
  expect(api.pages).toHaveLength(3);
  expect(api.counts).toHaveLength(3);
  expect(failures).toHaveLength(0);
});

test("preserves a manual widget query when an event expands during a pending automatic count and resumes refresh", async ({ page }) => {
  const api = await pendingAutomaticCount(page);
  const releaseWidget = deferred();
  let aggregates = 0;
  const failures: string[] = [];
  page.on("requestfailed", (request) => {
    if (request.url().endsWith("/search/aggregate")) failures.push(request.url());
  });
  await page.route("**/api/v1/search/aggregate", async (route) => {
    const current = ++aggregates;
    const { widgets } = route.request().postDataJSON() as { widgets: Array<{ widget_id: string; query: { filter_clause: string } }> };
    expect(widgets).toHaveLength(1);
    expect(JSON.stringify(widgets)).toContain("level:ERROR");
    if (current === 1) await releaseWidget.promise;
    await route.fulfill({ json: { request_id: `manual-widget-${current}`, source_id: "fixture", resolved_time_range: range,
      results: widgets.map(({ widget_id }) => ({ widget_id, status: "ready", rows: [{ values: { count: current === 1 ? 17 : 33 } }], truncated: false })) } }).catch(() => {});
  });
  page.on("close", () => releaseWidget.resolve());
  await search(page);
  await expect(page.locator("output[aria-label='Количество сообщений']")).toHaveText("201");
  await fastRefresh(page);
  await expect(page.getByRole("button", { name: "automatic event", exact: true })).toBeVisible();
  await expect.poll(() => api.counts.length).toBe(2);
  await page.getByRole("button", { name: "Редактировать Количество сообщений", exact: true }).click();
  await page.getByLabel("Дополнительный фильтр").fill("level:ERROR");
  await page.getByRole("button", { name: "Применить", exact: true }).click();
  await expect.poll(() => aggregates).toBe(1);
  await page.getByRole("button", { name: "automatic event", exact: true }).click();
  await expect(page.getByLabel("Обновление")).toHaveValue("0");
  await expect(page.getByLabel("Поля события 1")).toBeVisible();
  releaseWidget.resolve();
  await expect(page.locator("output[aria-label='Количество сообщений']")).toHaveText("17");
  expect(aggregates).toBe(1);
  expect(failures).toHaveLength(0);
  api.releaseOld.resolve();
  await api.oldFinished.promise;
  await expect(page.locator("output[aria-label='Количество сообщений']")).toHaveText("17");
  await expect(page.getByRole("region", { name: "Результат поиска" })).not.toContainText("222");
  await expect(page.getByLabel("Поля события 1")).toBeVisible();
  expect(api.pages).toHaveLength(2);
  await page.getByLabel("Обновление").selectOption("0.05");
  await expect(page.getByLabel("Поля события 1")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "resumed event", exact: true })).toBeVisible();
  await page.getByLabel("Обновление").selectOption("0");
  api.releaseResumed.resolve();
  await expect(page.locator("output[aria-label='Количество сообщений']")).toHaveText("33");
  await expect(page.getByRole("region", { name: "Результат поиска" })).toContainText("333 события");
  expect(api.pages).toHaveLength(3);
  expect(api.counts).toHaveLength(3);
  expect(aggregates).toBe(2);
  expect(failures).toHaveLength(0);
});

async function pendingAutomaticCount(page: Page) {
  const pages: number[] = [];
  const counts: number[] = [];
  const releaseOld = deferred();
  const oldFinished = deferred();
  const releaseResumed = deferred();
  await page.route("**/api/v1/search/page", async (route) => {
    if (route.request().postDataJSON().offset !== 0) { await route.fallback(); return; }
    pages.push(Date.now());
    await route.fulfill({ json: pageFixture(eventPage(pages.length === 1 ? "initial event" : pages.length === 2 ? "automatic event" : "resumed event")) });
  });
  await page.route("**/api/v1/search/hits", async (route) => {
    counts.push(Date.now());
    const current = counts.length;
    if (current === 2) await releaseOld.promise;
    if (current === 3) await releaseResumed.promise;
    const total = current === 1 ? 201 : current === 2 ? 222 : 333;
    await route.fulfill({ json: hitsFixture({ ...snapshot, hits: { timestamps: [range.start], values: [total], total } }) }).catch(() => {});
    if (current === 2) oldFinished.resolve();
  });
  page.on("close", () => { releaseOld.resolve(); releaseResumed.resolve(); });
  return { pages, counts, releaseOld, oldFinished, releaseResumed };
}

function eventPage(message: string) {
  return { ...snapshot, has_next: true,
    logs: Array.from({ length: 100 }, (_, index) => ({ ...snapshot.logs[0], _msg: index === 0 ? message : `${message} ${index + 1}` })) };
}

async function search(page: Page) {
  await page.goto("/");
  await page.getByRole("button", { name: "Найти", exact: true }).click();
  await expect(page.getByRole("button", { name: "initial event", exact: true })).toBeVisible();
}

async function fastRefresh(page: Page) {
  const control = page.getByLabel("Обновление");
  await control.evaluate((select) => select.append(new Option("50 ms", "0.05")));
  await control.selectOption("0.05");
}

async function readyAggregate(route: Route) {
  const widgets = route.request().postDataJSON().widgets as Array<{ widget_id: string }>;
  await route.fulfill({ json: { request_id: "aggregate", source_id: "fixture", resolved_time_range: range,
    results: widgets.map(({ widget_id }) => ({ widget_id, status: "ready", rows: [{ values: { count: 1 } }], truncated: false })) } });
}

function delay(milliseconds: number) { return new Promise((resolve) => setTimeout(resolve, milliseconds)); }

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((complete) => { resolve = complete; });
  return { promise, resolve };
}
