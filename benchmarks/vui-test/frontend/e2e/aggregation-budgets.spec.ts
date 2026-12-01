import type { Page, Route } from "@playwright/test";

import { hitsFixture, pageFixture } from "./search-api";
import { expect, test } from "./workspace-api";

const range = { start: "2026-10-01T09:45:00Z", end: "2026-10-01T10:00:00Z" };
const finiteFilter = 'service:in("api","worker")';
const snapshot = {
  request_id: "budget-fixture", source_id: "fixture", resolved_time_range: range,
  logs: [{ _time: range.start, _msg: "synthetic budget event", service: "api", elapsed_time: "215" }],
  hits: { timestamps: [range.start], values: [1], total: 1 },
};

type AggregateWidget = {
  widget_id: string;
  filter_clause: string;
  data: { groupings: Array<{ id: string; field_name: string }>; metrics: Array<{ id: string; aggregator: string }> };
};

test.beforeEach(async ({ page }) => {
  await page.route("**/api/v1/sources", (route) => route.fulfill({ json: {
    sources: [{ id: "fixture", name: "Fixture" }], default_source_id: "fixture",
    query_limits: {
      max_range_seconds: 345600, max_page_offset: 9900,
      search_deadline_seconds: 10, count_deadline_seconds: 6, aggregate_deadline_seconds: 8,
      max_aggregation_buckets: 1000, aggregate_max_series: 100, aggregate_max_groups: 2000,
      heavy_aggregate_max_range_seconds: 3600, heavy_aggregate_max_concurrent: 1, heavy_aggregate_max_queued: 4,
    },
  } }));
  await page.route("**/api/v1/streams*", (route) => route.fulfill({ json: { source_id: "fixture", revision: "fixture-v1", streams: [] } }));
  await page.route("**/api/v1/search/page", (route) => route.fulfill({ json: pageFixture(snapshot) }));
  await page.route("**/api/v1/search/hits", (route) => route.fulfill({ json: hitsFixture(snapshot) }));
  await page.route("**/api/v1/search/fields", (route) => route.fulfill({ json: {
    request_id: "fields", source_id: "fixture", resolved_time_range: range,
    fields: ["_time", "_msg", "service", "elapsed_time"],
  } }));
  await page.route("**/api/v1/search/field-values", (route) => route.fulfill({ json: {
    request_id: "values", source_id: "fixture", resolved_time_range: range, values: [], truncated: false,
  } }));
});

test("corrects an unbounded grouping without disturbing events or count and saves its finite filter", async ({ page, workspaceStore }) => {
  const filters: string[] = [];
  await page.route("**/api/v1/search/aggregate", async (route) => {
    const { widgets } = route.request().postDataJSON() as { widgets: AggregateWidget[] };
    await aggregateResponse(route, widgets.map((widget) => {
      filters.push(widget.filter_clause);
      return widget.filter_clause === finiteFilter
        ? readyGrouping(widget)
        : errorResult(widget, "AGGREGATION_SCOPE_REQUIRED");
    }));
  });
  await search(page);
  await addServiceGrouping(page, "Finite services", "Таблица");
  await page.getByRole("button", { name: "Применить", exact: true }).click();
  const widget = page.getByRole("heading", { name: "Finite services", exact: true }).locator("xpath=ancestor::article");
  await expect(widget).toContainText("Группировка по полю требует конечного набора значений");
  await expect(widget.getByRole("table")).toHaveCount(0);
  await expectSiblings(page);
  expect(filters).toEqual([""]);

  await page.getByRole("button", { name: "Редактировать Finite services", exact: true }).click();
  await page.getByLabel("Дополнительный фильтр").fill(finiteFilter);
  await page.getByRole("button", { name: "Обновить предпросмотр", exact: true }).click();
  const preview = page.getByRole("table", { name: "Предпросмотр: Finite services", exact: true });
  await expect(preview.getByRole("cell", { name: "api", exact: true })).toBeVisible();
  await expect(preview.getByRole("cell", { name: "worker", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Применить", exact: true }).click();
  await expect(page.getByRole("table", { name: "Finite services", exact: true })).toBeVisible();
  await expectSiblings(page);

  await page.getByRole("button", { name: "Save", exact: true }).click();
  const save = page.getByRole("dialog", { name: "Save search" });
  await save.getByLabel("Enter title").fill("Finite budget workspace");
  await save.getByRole("button", { name: "Save", exact: true }).click();
  await expect(save).not.toBeVisible();
  const stored = workspaceStore[0].workspace.widgets.find((widget: { title: string }) => widget.title === "Finite services");
  expect(stored.query.filterClause).toBe(finiteFilter);
  expect(workspaceStore[0].workspace.query).toBe("*");
  await page.reload();
  await page.getByRole("button", { name: "Load", exact: true }).click();
  await page.getByRole("dialog", { name: "Load search" }).getByRole("button", { name: "Finite budget workspace", exact: true }).click();
  await page.getByLabel("LogsQL запрос").press("Enter");
  await expect(page.getByRole("table", { name: "Finite services", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Редактировать Finite services", exact: true }).click();
  await expect(page.getByLabel("Дополнительный фильтр")).toHaveValue(finiteFilter);
  expect(filters.slice(1).every((filter) => filter === finiteFilter)).toBe(true);
});

test("shows exact group totals in preview and panel with the requested sorting", async ({ page }) => {
  await page.route("**/api/v1/search/aggregate", async (route) => {
    const { widgets } = route.request().postDataJSON() as { widgets: Array<AggregateWidget & { data: AggregateWidget["data"] & { sort: Array<{ target_id: string; direction: string }>; row_limit: number } }> };
    await aggregateResponse(route, widgets.map((widget) => ({ widget_id: widget.widget_id, status: "ready", truncated: true, total_groups: 3,
      rows: [{ values: { [widget.data.groupings[0].id]: "api", [widget.data.metrics[0].id]: 7 } },
        { values: { [widget.data.groupings[0].id]: "worker", [widget.data.metrics[0].id]: 2 } }] })));
    expect(widgets[0].data.row_limit).toBe(2);
    expect(widgets[0].data.sort).toEqual([{ target_id: widgets[0].data.metrics[0].id, direction: "descending" }]);
  });
  await search(page);
  await addServiceGrouping(page, "Top services", "Таблица");
  await page.getByLabel("Лимит строк").fill("2");
  await page.getByLabel("Сортировка", { exact: true }).selectOption({ label: "Метрика 1: Количество" });
  await page.getByRole("button", { name: "Обновить предпросмотр" }).click();
  await expect(page.locator(".workspace-preview")).toContainText("Показано 2 из 3");
  await expect(page.getByRole("table", { name: "Предпросмотр: Top services" }).getByRole("row").nth(1)).toContainText("api");
  await page.getByRole("button", { name: "Применить", exact: true }).click();
  const widget = page.getByRole("heading", { name: "Top services", exact: true }).locator("xpath=ancestor::article");
  await expect(widget).toContainText("Показано 2 из 3");
  await expect(widget.getByRole("table").getByRole("row").nth(1)).toContainText("api");
});

for (const [code, message] of [
  ["AGGREGATION_SERIES_EXCEEDED", "Превышен бюджет серий"],
  ["AGGREGATION_GROUPS_EXCEEDED", "Превышен предел 2000 групп"],
  ["AGGREGATION_ROW_LIMIT_EXCEEDED", "Количество строк превышает предел 2000"],
  ["AGGREGATION_SCOPE_VIOLATION", "Источник вернул категорию за пределами точного фильтра"],
]) {
  test(`keeps ${code} local and avoids a partial chart`, async ({ page }) => {
    await page.route("**/api/v1/search/aggregate", async (route) => {
      const { widgets } = route.request().postDataJSON() as { widgets: AggregateWidget[] };
      expect(widgets.every((widget) => widget.filter_clause === finiteFilter)).toBe(true);
      await aggregateResponse(route, widgets.map((widget) => errorResult(widget, code)));
    });
    await search(page);
    await addServiceGrouping(page, "Limited services", "Гистограмма");
    await page.getByLabel("Дополнительный фильтр").fill(finiteFilter);
    await page.getByRole("button", { name: "Применить", exact: true }).click();
    const widget = page.getByRole("heading", { name: "Limited services", exact: true }).locator("xpath=ancestor::article");
    await expect(widget).toContainText(message);
    await expect(widget.getByRole("img", { name: "Limited services", exact: true })).toHaveCount(0);
    await expectSiblings(page);
  });
}

test("retries a busy heavy widget while its event and scalar siblings stay ready", async ({ page }) => {
  let attempts = 0;
  await page.route("**/api/v1/search/aggregate", async (route) => {
    const { widgets } = route.request().postDataJSON() as { widgets: AggregateWidget[] };
    attempts += 1;
    expect(widgets.every((widget) => widget.data.metrics[0].aggregator === "percentile")).toBe(true);
    await aggregateResponse(route, widgets.map((widget) => attempts === 1
      ? errorResult(widget, "AGGREGATION_BUSY", true)
      : { widget_id: widget.widget_id, status: "ready", rows: [{ values: { [widget.data.metrics[0].id]: 215 } }], truncated: false }));
  });
  await search(page);
  await page.getByRole("button", { name: "Добавить виджет", exact: true }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Настраиваемая агрегация", exact: true }).click();
  await page.getByLabel("Название", { exact: true }).fill("Busy percentile");
  await page.getByLabel("Агрегатор 1").selectOption("percentile");
  await page.getByLabel("Поле метрики 1").selectOption("elapsed_time");
  await page.getByRole("button", { name: "Применить", exact: true }).click();
  const widget = page.getByRole("heading", { name: "Busy percentile", exact: true }).locator("xpath=ancestor::article");
  await expect(widget).toContainText("Очередь тяжёлых агрегаций заполнена");
  await expect(widget.locator("output")).toHaveCount(0);
  await expectSiblings(page);
  expect(attempts).toBe(1);
  await page.getByRole("button", { name: "Найти", exact: true }).click();
  await expect(widget.locator("output")).toHaveText("215");
  await expect(widget).not.toContainText("Очередь тяжёлых агрегаций заполнена");
  await expectSiblings(page);
  expect(attempts).toBe(2);
});

async function search(page: Page) {
  await page.goto("/");
  await page.getByLabel("LogsQL запрос").fill("*");
  await page.getByLabel("LogsQL запрос").press("Enter");
  await expectSiblings(page);
}

async function expectSiblings(page: Page) {
  await expect(page.getByRole("table", { name: "Логи", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "synthetic budget event", exact: true })).toBeVisible();
  await expect(page.locator("output[aria-label='Количество сообщений']")).toHaveText("1");
}

async function addServiceGrouping(page: Page, title: string, visualization: string) {
  await page.getByRole("button", { name: "Добавить виджет", exact: true }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Настраиваемая агрегация", exact: true }).click();
  await page.getByLabel("Название", { exact: true }).fill(title);
  await page.getByRole("button", { name: visualization, exact: true }).click();
  await page.getByLabel("Поиск поля группировки").fill("service");
  await page.getByRole("listbox", { name: "Результаты поиска группировок" }).getByRole("option", { name: "service", exact: true }).click();
}

function readyGrouping(widget: AggregateWidget) {
  return { widget_id: widget.widget_id, status: "ready", truncated: false,
    rows: ["api", "worker"].map((service, index) => ({ values: {
      [widget.data.groupings[0].id]: service, [widget.data.metrics[0].id]: index + 1,
    } })),
  };
}

function errorResult(widget: AggregateWidget, code: string, retryable = false) {
  return { widget_id: widget.widget_id, status: "error", code, message: "Synthetic budget rejection", retryable };
}

async function aggregateResponse(route: Route, results: object[]) {
  await route.fulfill({ json: { request_id: "aggregate-budget", source_id: "fixture", resolved_time_range: range, results } });
}
