import { mockHits, pageFixture } from "./search-api";
import { expect, test } from "./workspace-api";
import { type Page, type Route } from "@playwright/test";

test.beforeEach(async ({ page }) => {
  await page.route("**/api/v1/sources", (route) => route.fulfill({ json: { sources: [{ id: "victorialogs", name: "VictoriaLogs" }], default_source_id: "victorialogs" } }));
  await page.route("**/api/v1/streams*", (route) => route.fulfill({ json: { source_id: "victorialogs", revision: "fixture-v1", streams: [] } }));
});

const range = { start: "2026-09-05T09:45:00Z", end: "2026-09-05T10:00:00Z" };
const snapshot = {
  request_id: "search-1", source_id: "victorialogs", resolved_time_range: range,
  logs: [{ _time: "2026-09-05T09:59:58Z", _msg: "request complete", elapsed_time: "215" }, { _time: "2026-09-05T09:59:59Z", _msg: "bad timing", elapsed_time: "invalid" }],
  hits: { timestamps: [range.start], values: [1], total: 1 }, warnings: [], timings_ms: { total: 12, logs: 10, hits: 8 },
};

test("configures custom percentiles and supports switching back to count", async ({ page }) => {
  const aggregates: Array<Record<string, unknown>> = [];
  await mockApi(page, [], aggregates);
  await page.goto("/");
  await page.getByLabel("LogsQL запрос").fill("*");
  await page.getByLabel("LogsQL запрос").press("Enter");
  await expect(page.getByRole("table", { name: "Логи" })).toBeVisible();
  await page.getByRole("button", { name: "Добавить виджет", exact: true }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Настраиваемая агрегация", exact: true }).click();
  await expect(page.getByText("Все события", { exact: true })).toBeVisible();
  await page.getByLabel("Агрегатор 1").selectOption("percentile");
  await page.getByLabel("Поле метрики 1").selectOption("elapsed_time");
  await page.getByLabel("Название", { exact: true }).fill("");
  await page.getByLabel("Название", { exact: true }).fill("Настраиваемая агрегация");
  for (const percentile of [50, 90, 95, 99]) {
    await page.getByRole("button", { name: `P${percentile}`, exact: true }).click();
    await expect(page.getByLabel("Процентиль 1", { exact: true })).toHaveValue(String(percentile));
  }
  await page.getByLabel("Процентиль 1", { exact: true }).fill("100");
  await page.getByRole("button", { name: "Применить", exact: true }).click();
  await expect(page.getByRole("alert")).toContainText("Percentile must be between 0 and 1");
  await page.getByLabel("Процентиль 1", { exact: true }).fill("99.9");
  await expect(page.getByRole("checkbox", { name: "Исключать пустые значения" })).toBeChecked();
  await page.getByRole("checkbox", { name: "Исключать пустые значения" }).uncheck();
  await page.getByRole("button", { name: "Обновить предпросмотр" }).click();
  await expect.poll(() => JSON.stringify(aggregates.at(-1))).toContain('"percentile":0.999');
  expect(JSON.stringify(aggregates.at(-1))).toContain('"exclude_empty":false');
  await page.getByRole("button", { name: "Применить", exact: true }).click();
  await page.getByRole("button", { name: "Save", exact: true }).click();
  const save = page.getByRole("dialog", { name: "Save search" });
  await save.getByLabel("Enter title").fill("Custom percentile");
  await save.getByRole("button", { name: "Save", exact: true }).click();
  await page.reload();
  await page.getByRole("button", { name: "Load", exact: true }).click();
  await page.getByRole("dialog", { name: "Load search" }).getByRole("button", { name: "Custom percentile", exact: true }).click();
  await page.getByLabel("LogsQL запрос").press("Enter");
  await expect(page.getByRole("table", { name: "Логи" })).toBeVisible();
  await page.getByRole("button", { name: "Редактировать Настраиваемая агрегация" }).click();
  await expect(page.getByLabel("Процентиль 1", { exact: true })).toHaveValue("99.9");
  await expect(page.getByRole("checkbox", { name: "Исключать пустые значения" })).not.toBeChecked();
  const beforeCountPreview = aggregates.length;
  await page.getByLabel("Агрегатор 1").selectOption("count");
  await page.getByRole("button", { name: "Обновить предпросмотр" }).click();
  await expect(page.locator(".workspace-preview .workspace-single-number")).toHaveText("1");
  expect(aggregates).toHaveLength(beforeCountPreview);
  await expect(page.getByLabel("Процентиль 1", { exact: true })).toHaveCount(0);
});

test("autofits the custom aggregation table from a formatted value", async ({ page }) => {
  const formattedValue = "displayed formatted aggregation value that is longer than the default column width";
  await mockApi(page, [], []);
  await page.unroute("**/api/v1/search/aggregate");
  await page.route("**/api/v1/search/aggregate", async (route) => {
    const request = route.request().postDataJSON() as { widgets: Array<{ widget_id: string; data: { groupings: Array<{ id: string }>; metrics: Array<{ id: string }> } }> };
    await fulfill(route, {
      request_id: "aggregate-autofit",
      source_id: "victorialogs",
      resolved_time_range: range,
      results: request.widgets.map(({ widget_id, data }) => ({
        status: "ready",
        widget_id,
        truncated: false,
        rows: [{ values: Object.fromEntries([
          ...data.groupings.map(({ id }) => [id, formattedValue]),
          ...data.metrics.map(({ id }) => [id, 123456789]),
        ]) }],
      })),
    });
  });
  await page.goto("/");
  await page.getByLabel("LogsQL запрос").fill("*");
  await page.getByLabel("LogsQL запрос").press("Enter");
  await expect(page.getByRole("table", { name: "Логи" })).toBeVisible();

  await page.getByRole("button", { name: "Добавить виджет", exact: true }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Настраиваемая агрегация", exact: true }).click();
  await page.getByRole("button", { name: "Таблица", exact: true }).click();

  const groupingInput = page.getByLabel("Поиск поля группировки");
  await groupingInput.fill("elapsed_time");
  await page.getByRole("listbox", { name: "Результаты поиска группировок" }).getByRole("button", { name: "elapsed_time", exact: true }).click();
  await expect(page.locator(".aggregation-groupings .selected-message-columns")).toContainText("elapsed_time");
  await page.getByRole("button", { name: "Обновить предпросмотр" }).click();
  await page.getByRole("button", { name: "Применить", exact: true }).click();

  const table = page.locator(".workspace-table-wrap table").last();
  await expect(table).toBeVisible();
  const header = table.getByRole("columnheader").first();
  const cell = table.getByRole("cell", { name: formattedValue, exact: true });
  await expect(cell).toHaveText(formattedValue);
  const index = await header.evaluate((element) => Array.from(element.parentElement?.children ?? []).indexOf(element));
  const before = await tableColumnWidth(table, index);

  await header.click();
  expect(await tableColumnWidth(table, index)).toBe(before);
  await header.hover();
  await expect(header).toHaveCSS("cursor", "pointer");
  await expect(header).toHaveCSS("background-color", "rgb(48, 57, 79)");

  await header.dblclick();
  await expect.poll(() => tableColumnWidth(table, index)).toBeGreaterThan(before);
  const after = await tableColumnWidth(table, index);
  expect(after).toBeLessThanOrEqual(10000);

  await header.getByRole("separator").dblclick();
  expect(await tableColumnWidth(table, index)).toBe(after);
});

async function mockApi(page: Page, searches: Array<Record<string, unknown>>, aggregates: Array<Record<string, unknown>>) {
  await mockHits(page, snapshot);
  await page.route("**/api/v1/search/page", async (route) => {
    searches.push(route.request().postDataJSON() as Record<string, unknown>);
    await fulfill(route, snapshot);
  });
  await page.route("**/api/v1/search/aggregate", async (route) => {
    const body = route.request().postDataJSON() as Record<string, unknown>;
    aggregates.push(body);
    const widgets = body.widgets as Array<{ widget_id: string; data: { groupings: Array<{ id: string }>; metrics: Array<{ id: string }> } }>;
    await fulfill(route, { request_id: "aggregate-1", source_id: "victorialogs", resolved_time_range: range, results: widgets.map(({ widget_id, data }) => ({ status: "ready", widget_id, rows: [{ values: Object.fromEntries([...data.groupings.map(({ id }) => [id, range.start]), ...data.metrics.map(({ id }) => [id, 215])]) }], truncated: false })) });
  });
  await page.route("**/api/v1/search/fields", (route) => fulfill(route, { request_id: "fields-1", source_id: "victorialogs", resolved_time_range: range, fields: ["_time", "_msg", "service", "elapsed_time"] }));
  await page.route("**/api/v1/search/field-values", (route) => fulfill(route, { request_id: "values-1", source_id: "victorialogs", resolved_time_range: range, values: [], truncated: false }));
}

async function fulfill(route: Route, json: object) {
  const response = route.request().url().endsWith("/search/page") && "logs" in json
    ? pageFixture(json as Parameters<typeof pageFixture>[0]) : json;
  await route.fulfill({ status: 200, contentType: "application/json", json: response });
}

async function tableColumnWidth(table: ReturnType<Page["locator"]>, index: number) {
  return table.locator("col").nth(index).evaluate((column) => Number.parseFloat(column.style.width));
}

test("keeps multiple long editor rows compact and accepts a 500 row limit", async ({ page }) => {
  const aggregates: Array<Record<string, unknown>> = [];
  const longField = "very_long_service_name_with_many_components_for_geometry_verification";
  await mockApi(page, [], aggregates);
  await page.route("**/api/v1/search/page", (route) => fulfill(route, { ...snapshot, logs: snapshot.logs.map((log) => ({ ...log, [longField]: "synthetic" })) }));
  await page.route("**/api/v1/search/fields", (route) => fulfill(route, { request_id: "fields", source_id: "victorialogs", resolved_time_range: range, fields: ["_time", "service", longField] }));
  await page.goto("/");
  await page.getByLabel("LogsQL запрос").fill("*");
  await page.getByLabel("LogsQL запрос").press("Enter");
  await expect(page.getByRole("table", { name: "Логи" })).toBeVisible();
  await page.getByRole("button", { name: "Добавить виджет", exact: true }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Настраиваемая агрегация", exact: true }).click();
  await page.getByRole("button", { name: "Таблица", exact: true }).click();
  await chooseGrouping(page, longField);
  await chooseGrouping(page, "elapsed_time");
  await page.getByRole("button", { name: "Добавить метрику" }).click();
  await page.getByLabel("Агрегатор 2").selectOption("cardinality");
  await page.getByLabel("Поле метрики 2").selectOption(longField);
  const editor = page.locator(".workspace-editor");
  for (const width of [1280, 1024, 900, 768, 600]) {
    await page.setViewportSize({ width, height: 1100 });
    await editor.locator(".aggregation-groupings li").nth(1).scrollIntoViewIfNeeded();
    const geometry = await editor.evaluate((element) => {
      const rows = [...element.querySelectorAll(".aggregation-groupings li, .metric-row")];
      return rows.map((row) => {
        const bounds = row.getBoundingClientRect();
        const button = row.querySelector(".editor-remove, button:last-child")!.getBoundingClientRect();
        const field = row.querySelectorAll("select")[1]?.getBoundingClientRect();
        return { fits: row.scrollWidth <= row.clientWidth, deleteAtEnd: !field || button.x >= field.right, inside: button.right <= bounds.right + 1 };
      });
    });
    expect(geometry.every((row) => row.fits && row.deleteAtEnd && row.inside)).toBe(true);
    if (width === 1280) await page.screenshot({ path: "/tmp/req26-editor.png", fullPage: true });
  }
  await page.getByRole("button", { name: `Удалить ${longField}` }).click();
  await page.getByRole("button", { name: "Удалить метрику 2" }).click();
  await page.getByLabel("Лимит строк", { exact: true }).fill("500");
  await page.getByRole("button", { name: "Обновить предпросмотр" }).click();
  await expect.poll(() => JSON.stringify(aggregates.at(-1))).toContain('"row_limit":500');
  for (const [code, message] of [["UPSTREAM_RESPONSE_TOO_LARGE", "Объём результата превысил техническое ограничение"], ["AGGREGATION_TIMEOUT", "Время выполнения агрегации истекло"]]) {
    await page.route("**/api/v1/search/aggregate", async (route) => {
      const { widgets } = route.request().postDataJSON() as { widgets: Array<{ widget_id: string }> };
      await fulfill(route, { request_id: "failed", source_id: "victorialogs", resolved_time_range: range, results: widgets.map(({ widget_id }) => ({ widget_id, status: "error", code, message: "technical error", retryable: false })) });
    });
    await page.getByRole("button", { name: "Обновить предпросмотр" }).click();
    await expect(page.locator(".workspace-preview").getByRole("status")).toContainText(message);
  }
});

test("starts one blank metric, sends auto intervals and updates only automatic titles", async ({ page }) => {
  const aggregates: Array<Record<string, unknown>> = [];
  await mockApi(page, [], aggregates);
  await page.goto("/");
  await page.getByLabel("LogsQL запрос").fill("*");
  await page.getByLabel("LogsQL запрос").press("Enter");
  await expect(page.getByRole("table", { name: "Логи" })).toBeVisible();
  await expect(page.locator("output[aria-label='Количество сообщений']")).toHaveText("1");
  expect(aggregates).toHaveLength(0);
  await page.getByRole("button", { name: "Добавить виджет", exact: true }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Временной график", exact: true }).click();
  await expect(page.getByLabel("Поле метрики 1")).toHaveValue("");
  await expect(page.getByLabel("Агрегатор 2")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Авто", exact: true })).toHaveAttribute("aria-pressed", "true");
  await page.getByRole("button", { name: "Применить", exact: true }).click();
  await expect(page.getByRole("alert")).toContainText("Выберите поле для каждой метрики");
  await page.getByLabel("Поле метрики 1").selectOption("elapsed_time");
  await page.getByRole("button", { name: "Обновить предпросмотр" }).click();
  await expect.poll(() => JSON.stringify(aggregates.at(-1))).toContain('"exclude_empty":true');
  const autoData = (aggregates.at(-1)!.widgets as Array<{ data: { groupings: Array<{ interval: string }>; row_limit: number | null } }>)[0].data;
  expect(autoData.groupings[0].interval).toBe("auto");
  expect(autoData.row_limit).toBeNull();
  await expect(page.locator(".workspace-preview").getByRole("img")).toBeVisible();
  await page.getByRole("checkbox", { name: "Исключать пустые значения" }).scrollIntoViewIfNeeded();
  await page.screenshot({ path: "/tmp/vui-feedback-editor.png", fullPage: true });
  await page.getByRole("button", { name: "Применить", exact: true }).click();
  await expect(page.getByRole("heading", { name: "P95 · elapsed_time", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Редактировать P95 · elapsed_time", exact: true }).click();
  await page.getByRole("button", { name: "P90", exact: true }).click();
  await page.getByRole("button", { name: "Применить", exact: true }).click();
  await expect(page.getByRole("heading", { name: "P90 · elapsed_time", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Редактировать P90 · elapsed_time", exact: true }).click();
  await page.getByLabel("Название", { exact: true }).fill("Задержка API");
  await page.getByRole("button", { name: "5m", exact: true }).click();
  await page.getByRole("button", { name: "P99", exact: true }).click();
  await page.getByRole("button", { name: "Применить", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Задержка API", exact: true })).toBeVisible();
  await expect.poll(() => JSON.stringify(aggregates.at(-1))).toContain('"interval":"5m"');
});

test("requires review before executing legacy percentiles and preserves the old title", async ({ page }) => {
  const aggregates: Array<Record<string, unknown>> = [];
  await mockApi(page, [], aggregates);
  await page.addInitScript(() => {
    const workspace = {
      schemaVersion: 1, workspaceId: "legacy", title: "Legacy fixture", sourceId: "victorialogs", query: "*",
      timeRange: { preset: "15m", startIso: null, endIso: null }, refreshPolicy: "manual",
      fieldProfiles: ["_time", "elapsed_time"].map((fieldName, order) => ({ fieldName, displayName: fieldName, observedKind: order ? "float" : "timestamp", usageKind: order ? "float" : "timestamp", formatterHint: null, unit: null, visible: true, order, allowedAggregators: order ? ["count", "percentile"] : ["count"] })),
      widgets: [{ id: "legacy-p95", kind: "aggregation", title: "Старая задержка", layout: { x: 0, y: 0, w: 6, h: 3 }, query: { filterClause: "", limit: null }, visualization: { kind: "line", unit: "ms" }, data: {
        groupings: [{ id: "time", kind: "time", fieldName: "_time", interval: "1m" }], metrics: [{ id: "p95", aggregator: "percentile", fieldName: "elapsed_time", percentile: .95, displayName: null }], sort: [], rowLimit: null,
      } }],
    };
    localStorage.setItem("vui.search-workspaces", JSON.stringify({ schemaVersion: 1, workspaces: [workspace] }));
  });
  await page.goto("/");
  await page.getByRole("button", { name: "Load", exact: true }).click();
  await page.getByRole("button", { name: "Импортировать Legacy fixture", exact: true }).click();
  await page.getByRole("button", { name: "Legacy fixture", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Старая задержка", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Найти", exact: true }).click();
  await expect(page.getByRole("region", { name: "Результат поиска" })).toBeVisible();
  expect(aggregates).toHaveLength(0);
  await page.getByRole("button", { name: "Редактировать Старая задержка", exact: true }).click();
  await expect(page.locator(".workspace-editor").getByRole("status")).toContainText("Фильтрация перцентиля изменена");
  await expect(page.getByRole("checkbox", { name: "Исключать пустые значения" })).toBeChecked();
  await page.getByRole("button", { name: "Применить", exact: true }).click();
  await expect.poll(() => aggregates.length).toBe(1);
  expect(JSON.stringify(aggregates[0])).toContain('"exclude_empty":true');
  expect(JSON.stringify(aggregates[0])).toContain('"interval":"1m"');
  await expect(page.getByRole("heading", { name: "Старая задержка", exact: true })).toBeVisible();
});

for (const timeFirst of [true, false]) {
  test(`previews and applies mixed time and field grouping, time first: ${timeFirst}`, async ({ page }) => {
    const aggregates: Array<Record<string, unknown>> = [];
    await mockApi(page, [], aggregates);
    await page.goto("/");
    await page.getByLabel("LogsQL запрос").fill("*");
    await page.getByLabel("LogsQL запрос").press("Enter");
    await expect(page.getByRole("table", { name: "Логи" })).toBeVisible();
    await page.getByRole("button", { name: "Добавить виджет", exact: true }).click();
    await page.getByRole("dialog").getByRole("button", { name: "Настраиваемая агрегация", exact: true }).click();
    await page.getByRole("button", { name: "Линия", exact: true }).click();
    await chooseGrouping(page, timeFirst ? "_time" : "elapsed_time");
    await chooseGrouping(page, timeFirst ? "elapsed_time" : "_time");
    await expect(page.getByLabel("Поиск поля группировки")).toBeDisabled();
    await page.getByRole("button", { name: "10s", exact: true }).click();
    await expect(page.getByLabel("Лимит строк", { exact: true })).toHaveCount(0);
    await page.getByRole("button", { name: "Обновить предпросмотр" }).click();
    await expect.poll(() => JSON.stringify(aggregates.at(-1))).toContain('"row_limit":null');
    const data = (aggregates.at(-1)!.widgets as Array<{ data: { groupings: Array<{ kind: string }> } }>)[0].data;
    expect(data.groupings.map((group) => group.kind)).toEqual(timeFirst ? ["time", "field"] : ["field", "time"]);
    await expect(page.locator(".workspace-preview").getByRole("img")).toBeVisible();
    await page.getByText("Запрос LogsQL", { exact: true }).click();
    await expect(page.locator(".workspace-preview")).toContainText('sort by ("_time" asc)');
    await expect(page.locator(".workspace-preview code")).toContainText('limit 2001');
    await page.getByRole("button", { name: "Применить", exact: true }).click();
    await expect(page.getByLabel("Название", { exact: true })).toHaveCount(0);
    await expect(page.getByRole("alert")).toHaveCount(0);
  });
}

async function chooseGrouping(page: Page, field: string) {
  const input = page.getByLabel("Поиск поля группировки");
  await input.fill(field);
  await input.press("Enter");
}

test("preserves grouping identity, interval and sorting through drag, buttons and saved reload", async ({ page }) => {
  const aggregates: Array<Record<string, unknown>> = [];
  await mockApi(page, [], aggregates);
  await page.goto("/");
  await page.getByLabel("LogsQL запрос").fill("*");
  await page.getByLabel("LogsQL запрос").press("Enter");
  await expect(page.getByRole("table", { name: "Логи" })).toBeVisible();
  await page.getByRole("button", { name: "Добавить виджет", exact: true }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Настраиваемая агрегация", exact: true }).click();
  await expect(page.getByText("Для группировки выберите таблицу или график")).toBeVisible();
  await page.getByRole("button", { name: "Таблица", exact: true }).click();
  await page.getByLabel("Название", { exact: true }).fill("Порядок группировок");
  await chooseGrouping(page, "_time");
  await chooseGrouping(page, "elapsed_time");
  await page.getByRole("button", { name: "5m", exact: true }).click();
  await page.getByLabel("Сортировка", { exact: true }).selectOption({ label: "Группировка: _time" });
  const timeId = await page.getByLabel("Сортировка", { exact: true }).inputValue();
  await page.locator(".aggregation-groupings").screenshot({ path: "/tmp/req26-time-grouping.png" });
  await page.getByRole("button", { name: "Обновить предпросмотр" }).click();
  type Data = { groupings: Array<{ id: string; field_name: string; interval: string | null }>; sort: unknown[]; row_limit: null };
  const latest = () => (aggregates.at(-1)!.widgets as Array<{ data: Data }>)[0].data;
  await expect.poll(() => latest().groupings.length).toBe(2);
  const original = latest();
  const rows = page.locator(".aggregation-groupings .selected-message-columns > li");
  await rows.first().locator(".column-drag-handle").dragTo(rows.nth(1));
  await expect(rows.first()).toContainText("elapsed_time");
  await page.getByRole("button", { name: "Переместить _time вверх", exact: true }).click();
  await expect(rows.first()).toContainText("_time");
  await page.getByRole("button", { name: "Переместить _time вниз", exact: true }).click();
  await page.getByRole("button", { name: "Обновить предпросмотр" }).click();
  await expect.poll(() => latest().groupings).toEqual([...original.groupings].reverse());
  expect(latest().sort).toEqual(original.sort);
  expect(latest().row_limit).toBeNull();
  await expect(page.getByLabel("Сортировка", { exact: true })).toHaveValue(timeId);
  await expect(page.getByRole("button", { name: "5m", exact: true })).toHaveAttribute("aria-pressed", "true");
  await page.getByRole("button", { name: "Применить", exact: true }).click();
  await page.getByRole("button", { name: "Save", exact: true }).click();
  const save = page.getByRole("dialog", { name: "Save search" });
  await save.getByLabel("Enter title").fill("Ordered fields");
  await save.getByRole("button", { name: "Save", exact: true }).click();
  await page.reload();
  await page.getByRole("button", { name: "Load", exact: true }).click();
  await page.getByRole("dialog", { name: "Load search" }).getByRole("button", { name: "Ordered fields", exact: true }).click();
  await page.getByLabel("LogsQL запрос").press("Enter");
  await page.getByRole("button", { name: "Редактировать Порядок группировок", exact: true }).click();
  await expect(rows.first()).toContainText("elapsed_time");
  await expect(page.getByLabel("Сортировка", { exact: true })).toHaveValue(timeId);
  await expect(page.getByRole("button", { name: "5m", exact: true })).toHaveAttribute("aria-pressed", "true");
});
