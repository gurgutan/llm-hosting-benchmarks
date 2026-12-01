import { mockHits, pageFixture } from "./search-api";
import { expect, test } from "./workspace-api";
import { type Page, type Route } from "@playwright/test";

test.beforeEach(async ({ page }) => {
  await page.route("**/api/v1/sources", (route) => route.fulfill({ json: { sources: [{ id: "victorialogs", name: "VictoriaLogs" }], default_source_id: "victorialogs" } }));
  await page.route("**/api/v1/streams*", (route) => route.fulfill({ json: { source_id: "victorialogs", revision: "fixture-v1", streams: [] } }));
});

const event = {
  _time: "2026-09-03T09:59:58Z",
  _msg: "request complete",
  elapsed_time: 215,
  level: "INFO",
  metadata: { service: "api", attempts: [1, 2] },
  trace_id: `trace-${"0123456789".repeat(32)}`,
};

const snapshot = {
  request_id: "request-1",
  source_id: "victorialogs",
  resolved_time_range: {
    start: "2026-09-03T09:45:00Z",
    end: "2026-09-03T10:00:00Z",
  },
  logs: [event],
  hits: {
    timestamps: ["2026-09-03T09:45:00Z"],
    values: [1],
    total: 1,
  },
  warnings: [],
  timings_ms: { total: 12, logs: 10, hits: 8 },
};

test.beforeEach(async ({ page }) => {
  await mockApi(page);
  await page.goto("/");
});

test("searches on Enter and renders chart and logs", async ({ page }) => {
  await page.getByRole("heading", { name: "Log Explorer" }).press("/");
  await expect(page.getByLabel("LogsQL запрос")).toBeFocused();
  await search(page, "container_service: api");

  await expect(page.locator(".workspace-single-number")).toHaveText("1");
  await expect(page.getByRole("table", { name: "Логи" })).toContainText("request complete");
  await expect(page.getByText("1 событие", { exact: true })).toBeVisible();
});

test("offers one explicit widget creation action", async ({ page }) => {
  await page.setViewportSize({ width: 1109, height: 677 });
  await search(page, "container_service: api");
  await expect(page.getByLabel("Новый виджет")).toHaveCount(0);
  await page.getByRole("button", { name: "Добавить виджет", exact: true }).click();
  await expect(page.getByRole("dialog", { name: "Добавить виджет" })).toBeVisible();
});

test("keeps the search action geometry stable while loading", async ({ page }) => {
  await page.unroute("**/api/v1/search/page");
  await page.route("**/api/v1/search/page", async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 250));
    await fulfill(route, snapshot);
  });
  const input = page.getByLabel("LogsQL запрос");
  await input.fill("container_service: api");
  const before = await page.getByRole("button", { name: "Найти" }).boundingBox();
  const inputBefore = await input.boundingBox();

  await page.getByRole("button", { name: "Найти" }).click();
  const during = await page.getByRole("button", { name: "Ищем…" }).boundingBox();
  const inputDuring = await input.boundingBox();
  await expect(page.getByRole("region", { name: "Результат поиска" })).toBeVisible();
  const after = await page.getByRole("button", { name: "Найти" }).boundingBox();

  expect([during?.width, after?.width]).toEqual([before?.width, before?.width]);
  expect(inputDuring?.x).toBe(inputBefore?.x);
});

test("shows a compact three-part time range selector", async ({ page }) => {
  const selector = page.getByLabel("Диапазон времени", { exact: true });
  const clock = page.getByRole("button", { name: "Уточнить диапазон времени" });
  const quick = page.getByLabel("Быстрый выбор диапазона");

  await expect(selector).toBeVisible();
  await expect(clock).toBeVisible();
  await expect(quick).toBeVisible();
  await expect(clock.locator(".ui-icon circle")).toHaveCount(1);
  await expect(clock.locator(".ui-icon path")).toHaveCount(1);
  expect(await selector.evaluate((element) => getComputedStyle(element).height)).toBe("30px");
  const clockWidth = Number.parseFloat(await clock.evaluate((element) => getComputedStyle(element).width));
  const quickWidth = Number.parseFloat(await quick.evaluate((element) => getComputedStyle(element).width));
  expect(clockWidth).toBeGreaterThanOrEqual(30);
  expect(clockWidth).toBeLessThanOrEqual(31);
  expect(quickWidth).toBeGreaterThanOrEqual(30);
  expect(quickWidth).toBeLessThanOrEqual(31);
  expect(await selector.evaluate((element) => getComputedStyle(element.closest(".time-control")!).minWidth)).toBe("168px");
  await expect(page.getByLabel("Лимит событий")).toHaveCount(0);
  expect(await page.getByLabel("Обновление").evaluate((element) => getComputedStyle(element.parentElement!).minWidth)).toBe("104px");
  const [selectorBox, clockBox, quickBox] = await Promise.all([selector.boundingBox(), clock.boundingBox(), quick.boundingBox()]);
  if (!selectorBox || !clockBox || !quickBox) throw new Error("Time range selector geometry is unavailable");
  expect(clockBox.x + clockBox.width).toBeLessThanOrEqual(quickBox.x + 1);
  expect(quickBox.x + quickBox.width).toBeLessThanOrEqual(selectorBox.x + 1);
});

test("completes a field and value without replacing the whole query", async ({ page }) => {
  const input = page.getByLabel("LogsQL запрос");
  await input.fill("serv");
  const listbox = page.getByRole("listbox", { name: "Подсказки поиска" });
  const serviceOption = listbox.getByRole("option", { name: /container_service.*unknown/ });
  await expect(serviceOption).toBeVisible();
  expect(await serviceOption.evaluate((element) => getComputedStyle(element).height)).toBe("23px");
  expect(await serviceOption.evaluate((element) => getComputedStyle(element).borderBottomWidth)).toBe("0px");
  await input.press("Enter");
  await expect(input).toHaveValue("container_service: ");

  await input.press("Enter");
  await expect(page.getByText("1 событие", { exact: true })).toBeVisible();
  await input.fill("elap");
  await expect(listbox.getByRole("option", { name: /elapsed_time.*long/ })).toBeVisible();
  await input.press("Enter");
  await expect(input).toHaveValue("elapsed_time: ");

  await input.fill("level: in");
  await expect(listbox).toContainText("INFO");
  await input.press("Tab");
  await expect(input).toHaveValue("level: INFO");

  await input.fill('message: "hi');
  await expect(page.getByRole("listbox", { name: "Подсказки поиска" })).toContainText("High latency");
  await input.press("Tab");
  await expect(input).toHaveValue('message: "High latency"');
});

test("dismisses suggestions outside the input and after mouse selection", async ({ page }) => {
  const input = page.getByLabel("LogsQL запрос");
  const listbox = page.getByRole("listbox", { name: "Подсказки поиска" });

  await input.fill("serv");
  await expect(listbox).toBeVisible();
  await page.getByRole("heading", { name: "Несохранённый поиск" }).click();
  await expect(listbox).toHaveCount(0);

  await input.click();
  await expect(listbox).toBeVisible();
  await listbox.getByRole("option", { name: /container_service.*unknown/ }).click();
  await expect(input).toHaveValue("container_service: ");
  await expect(listbox).toHaveCount(0);

  await input.fill("level: in");
  await listbox.getByRole("option", { name: /INFO/ }).click();
  await expect(input).toHaveValue("level: INFO");
  await expect(listbox).toHaveCount(0);
  await page.waitForTimeout(400);
  await expect(listbox).toHaveCount(0);
});

test("fills the time histogram width and renders temporal axis marks", async ({ page }) => {
  await page.getByRole("combobox", { name: "Часовой пояс", exact: true }).selectOption("UTC");
  await search(page, "container_service: api");
  await page.getByRole("button", { name: "Редактировать Количество сообщений" }).click();
  await page.getByRole("button", { name: "Гистограмма", exact: true }).click();
  await chooseGrouping(page, "_time");
  await page.getByRole("button", { name: "Применить", exact: true }).click();
  const plot = page.getByRole("img", { name: "Гистограмма событий" });
  const frame = plot.locator("..");
  await expect(plot).toBeVisible();
  await expect.poll(async () => (await plot.boundingBox())?.width ?? 0).toBeGreaterThan(0);
  const plotBox = await plot.boundingBox();
  const frameBox = await frame.boundingBox();

  expect((plotBox?.width ?? 0) / (frameBox?.width ?? 1)).toBeGreaterThan(0.98);
  const axis = page.getByLabel("Временная шкала Количество сообщений");
  await expect(axis.locator("time")).toHaveCount(3);
  await expect(axis.locator("time").first()).toHaveAttribute("datetime", "2026-09-03T09:45:00Z");
  await expect(axis.locator("time").last()).toHaveAttribute("datetime", "2026-09-03T09:47:00Z");
  const verticalAxis = page.getByLabel("Вертикальная шкала Количество сообщений");
  await expect(verticalAxis).toContainText("0");
  const axisBefore = await verticalAxis.boundingBox();
  await page.setViewportSize({ width: 1440, height: 900 });
  const axisAfter = await verticalAxis.boundingBox();
  expect(Math.round(axisAfter?.width ?? 0)).toBe(Math.round(axisBefore?.width ?? 0));
  const firstBar = plot.locator(".chart-bar-column").first();
  const hitArea = plot.locator(".chart-hover-column").first();
  const [barBox, hitBox] = await Promise.all([firstBar.boundingBox(), hitArea.boundingBox()]);
  if (!barBox || !hitBox) throw new Error("Histogram hit area is not visible");
  expect(hitBox.y + 4).toBeLessThan(barBox.y);
  await page.mouse.move(hitBox.x + hitBox.width / 2, hitBox.y + 4);

  const tooltip = page.getByRole("tooltip");
  await expect(tooltip).toBeVisible();
  await expect(tooltip).toHaveAttribute("aria-label", "Время 03.09.2026, 09:45:00,000; значение 7");
  await expect(tooltip).toContainText("Значение: 7");
  await firstBar.focus();
  await expect(tooltip).toBeVisible();
  const tooltipBefore = await tooltip.boundingBox();
  await page.setViewportSize({ width: 1180, height: 900 });
  const hitBoxAfterResize = await hitArea.boundingBox();
  if (!hitBoxAfterResize) throw new Error("Histogram hit area disappeared after resize");
  await page.mouse.move(hitBoxAfterResize.x + hitBoxAfterResize.width / 2, hitBoxAfterResize.y + 4);
  await expect(tooltip).toBeVisible();
  const tooltipAfter = await tooltip.boundingBox();
  expect(Math.round(tooltipAfter?.width ?? 0)).toBe(Math.round(tooltipBefore?.width ?? 0));
});

test("formats expanded event fields and adds a selected field", async ({ page }) => {
  await search(page, "container_service: api");
  const message = page.getByRole("button", { name: "request complete", exact: true });
  await expect(page.getByRole("columnheader", { name: "timestamp" })).toHaveCSS("font-weight", "700");
  await expect(message).toHaveCSS("color", "rgb(3, 194, 255)");
  await expect(message).toHaveAttribute("aria-expanded", "false");
  await expect(page.locator(".expand-button")).toHaveCount(0);
  await expect(page.getByRole("columnheader", { name: "Действия" })).toHaveCount(0);
  await message.click();
  await expect(message).toHaveAttribute("aria-expanded", "true");
  expect(await message.evaluate((element) => getComputedStyle(element).color)).not.toBe("rgb(3, 194, 255)");
  await message.focus();
  await page.keyboard.press("Enter");
  await expect(message).toHaveAttribute("aria-expanded", "false");
  await page.keyboard.press("Enter");
  await expect(message).toHaveAttribute("aria-expanded", "true");
  await page.keyboard.press("Space");
  await expect(message).toHaveAttribute("aria-expanded", "false");
  await page.keyboard.press("Space");
  await expect(message).toHaveAttribute("aria-expanded", "true");
  const fields = page.locator('dl[aria-label="Поля события 1"]');
  await expect(fields).toBeVisible();
  await expect(fields.locator(".event-field-name")).toHaveText(["_time", "_msg", "elapsed_time", "level", "metadata", "trace_id"]);
  await expect(fields.locator(".event-field").filter({ hasText: "elapsed_time" }).locator("dd")).toHaveText("215");
  await expect(fields.getByRole("button", { name: "Искать только metadata в новой вкладке" })).toBeDisabled();
  await expect(fields.locator(".event-field-json")).toContainText('"service": "api"');
  await expect(page.getByText(/"elapsed_time": 215/)).toHaveCount(0);
  const longValue = fields.locator(".event-field").filter({ hasText: "trace_id" }).locator("dd");
  expect(await longValue.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);

  await page.getByRole("button", { name: "Поля" }).click();
  await page.getByRole("checkbox", { name: "elapsed_time" }).check();
  await expect(page.getByRole("columnheader", { name: "elapsed_time" })).toHaveCSS("font-weight", "700");
});

test("disables auto-refresh when an event is expanded", async ({ page }) => {
  await search(page, "container_service: api");
  const refresh = page.getByLabel("Обновление");
  await refresh.evaluate((select) => select.append(new Option("200 ms", "0.2")));
  let searchRequests = 0;
  page.on("request", (request) => {
    if (request.url().endsWith("/api/v1/search/page")) searchRequests += 1;
  });
  await refresh.selectOption("0.2");
  await expect(page.getByRole("status", { name: "Автообновление включено, интервал 0.2 с" })).toBeVisible();
  await expect.poll(() => searchRequests).toBeGreaterThan(0);
  await page.waitForTimeout(250);
  await page.evaluate(() => Object.defineProperty(document, "hidden", { configurable: true, value: true }));
  const requestsBeforeExpand = searchRequests;

  await page.getByRole("button", { name: "request complete", exact: true }).click();
  await expect(refresh).toHaveValue("0");
  await expect(page.getByRole("status", { name: /Автообновление включено/ })).toHaveCount(0);
  await page.evaluate(() => Object.defineProperty(document, "hidden", { configurable: true, value: false }));
  await page.waitForTimeout(300);
  expect(searchRequests).toBe(requestsBeforeExpand);

  await page.getByRole("button", { name: "request complete", exact: true }).click();
  await refresh.selectOption("0.2");
  await expect.poll(() => searchRequests).toBeGreaterThan(requestsBeforeExpand);
  const requestsBeforeKeyboardExpand = searchRequests;
  await page.evaluate(() => Object.defineProperty(document, "hidden", { configurable: true, value: true }));
  const message = page.getByRole("button", { name: "request complete", exact: true });
  await message.focus();
  await page.keyboard.press("Space");
  await expect(refresh).toHaveValue("0");
  await page.waitForTimeout(300);
  const requestsAfterKeyboardExpand = searchRequests;
  await page.evaluate(() => Object.defineProperty(document, "hidden", { configurable: true, value: false }));
  await page.waitForTimeout(300);
  expect(searchRequests).toBe(requestsAfterKeyboardExpand);
  expect(requestsAfterKeyboardExpand).toBeGreaterThanOrEqual(requestsBeforeKeyboardExpand);

  const requestsBeforeResume = searchRequests;
  await refresh.selectOption("0.2");
  await expect(refresh).toHaveValue("0.2");
  await expect(page.getByLabel("Поля события 1")).toHaveCount(0);
  await expect.poll(() => searchRequests).toBeGreaterThan(requestsBeforeResume);
});

test("autofits the message header from formatted cells and keeps the separator independent", async ({ page }) => {
  const formattedValue = "displayed formatted value that is longer than the default column";
  await page.unroute("**/api/v1/search/page");
  await page.route("**/api/v1/search/page", (route) => fulfill(route, {
    ...snapshot,
    logs: [
      { ...event, level: formattedValue },
      { ...event, _time: "2026-09-03T09:59:57Z", level: "short" },
    ],
  }));
  await search(page, "container_service: api");
  await page.getByRole("button", { name: "Редактировать Все сообщения" }).click();
  await page.getByLabel("Поиск поля колонки").fill("level");
  await page.getByRole("listbox", { name: "Результаты поиска колонок" }).getByRole("option", { name: "level", exact: true }).click();
  await page.getByRole("button", { name: "Применить", exact: true }).click();

  const table = page.getByRole("table", { name: "Логи" });
  const header = table.getByRole("columnheader", { name: "level", exact: true });
  const cell = table.getByTitle(formattedValue).first();
  await expect(cell).toBeVisible();
  await expect(cell).toHaveAttribute("title", formattedValue);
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

  await table.getByRole("separator", { name: "Изменить ширину колонки level" }).dblclick();
  expect(await tableColumnWidth(table, index)).toBe(after);
});

test("cancels the old search and keeps the latest result", async ({ page }) => {
  await page.unroute("**/api/v1/search/page");
  await page.route("**/api/v1/search/page", async (route) => {
    const query = route.request().postDataJSON().query as string;
    if (query === "slow") await new Promise((resolve) => setTimeout(resolve, 300));
    await fulfill(route, {
      ...snapshot,
      logs: [{ ...event, _msg: `${query} result` }],
    });
  });

  const input = page.getByLabel("LogsQL запрос");
  await input.fill("slow");
  await input.press("Enter");
  await input.fill("fast");
  await input.press("Enter");

  await expect(page.getByRole("cell", { name: "fast result", exact: true })).toBeVisible();
  await expect(page.getByText("slow result")).toHaveCount(0);
});

test("refresh waits for Search and tables before scheduling another cycle", async ({ page }) => {
  await search(page, "refresh-test");
  await page.unroute("**/api/v1/search/page");
  let sequence = 0;
  let active = 0;
  let maximumActive = 0;
  await page.route("**/api/v1/search/page", async (route) => {
    sequence += 1;
    const current = sequence;
    active += 1;
    maximumActive = Math.max(maximumActive, active);
    await new Promise((resolve) => setTimeout(resolve, 120));
    await fulfill(route, {
      ...snapshot,
      logs: [{ ...event, _msg: `refresh ${current}` }],
    }).catch(() => undefined);
    active -= 1;
  });
  await page.getByLabel("Обновление").evaluate((select) => {
    select.append(new Option("50 ms", "0.05"));
  });
  await page.getByLabel("Обновление").selectOption("0.05");
  const indicator = page.getByRole("status", { name: "Автообновление включено, интервал 0.05 с" });
  await expect(indicator).toBeVisible();
  expect(await indicator.locator(".refresh-indicator-progress").evaluate((element) => getComputedStyle(element).animationDuration)).toBe("0.05s");
  await expect(page.getByRole("cell", { name: "refresh 1", exact: true })).toBeVisible();
  await page.getByLabel("Обновление").selectOption("0");
  await expect(indicator).toHaveCount(0);
  await expect.poll(() => active).toBe(0);

  expect(sequence).toBeGreaterThanOrEqual(1);
  expect(maximumActive).toBe(1);
  await expect(page.getByRole("cell", { name: `refresh ${sequence}`, exact: true })).toBeVisible();
  await expect(page.getByText("refresh 1", { exact: true })).toHaveCount(sequence === 1 ? 1 : 0);
});

test("loads context around the selected event", async ({ page }) => {
  await search(page, "container_service: api");
  await page.getByRole("button", { name: "request complete", exact: true }).click();
  await page.getByRole("button", { name: "Показать контекст" }).click();

  await expect(page.getByRole("complementary", { name: "Контекст события" })).toContainText(
    "before request",
  );
});

test("restores query, range and fields from a fragment", async ({ page }) => {
  await page.goto("/?restore=1#v=1&q=level%3Aerror&refresh=0&limit=500&range=1h&fields=level");

  await expect(page.getByLabel("LogsQL запрос")).toHaveValue("level:error");
  await expect(page.getByLabel("Диапазон времени", { exact: true })).toContainText("1 ч назад");
  await expect(page.getByLabel("Лимит событий")).toHaveCount(0);
});

test("keeps the previous snapshot after a source error", async ({ page }) => {
  await search(page, "works");
  await expect(page.getByRole("cell", { name: "request complete", exact: true })).toBeVisible();
  await page.unroute("**/api/v1/search/page");
  await page.route("**/api/v1/search/page", (route) =>
    route.fulfill({ status: 503, json: { error: { message: "VictoriaLogs недоступен" } } }),
  );

  await search(page, "fails");
  await expect(page.getByRole("alert")).toContainText("Показаны предыдущие данные");
  await expect(page.getByRole("cell", { name: "request complete", exact: true })).toBeVisible();
});

test("builds and restores the reference workspace without persisting events", async ({ page, workspaceStore }) => {
  await search(page, "container_service: api");
  await clearCanvas(page);
  await addPreset(page, "Количество сообщений");
  await addPreset(page, "Одна метрика");
  await addPreset(page, "Группированная таблица");
  await addPreset(page, "Временной график");
  await addPreset(page, "Таблица сообщений");

  await expect(page.getByRole("heading", { name: "P95 · elapsed_time", exact: true })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Метрики по полям" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Временной график", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Действия Количество сообщений" }).click();
  await page.getByRole("menuitem", { name: /Сдвинуть вправо Количество сообщений/ }).click();
  const saveButton = page.getByRole("button", { name: "Save", exact: true });
  const loadButton = page.getByRole("button", { name: "Load", exact: true });
  const [saveBox, loadBox] = await Promise.all([saveButton.boundingBox(), loadButton.boundingBox()]);
  const buttonGap = (loadBox?.x ?? 0) - ((saveBox?.x ?? 0) + (saveBox?.width ?? 0));
  expect(Math.abs((saveBox?.y ?? 0) - (loadBox?.y ?? 0))).toBeLessThanOrEqual(1);
  expect(buttonGap).toBeGreaterThanOrEqual(0);
  expect(buttonGap).toBeLessThanOrEqual(8);
  await saveButton.click();
  const saveDialog = page.getByRole("dialog", { name: "Save search" });
  await expect(saveDialog.getByLabel("Enter title")).toBeFocused();
  await saveDialog.getByLabel("Enter title").fill("Reference investigation");
  await saveDialog.getByRole("button", { name: "Save", exact: true }).click();

  await expect.poll(() => workspaceStore.length).toBe(1);
  expect(await page.evaluate(() => localStorage.getItem("vui.search-workspaces"))).toBeNull();
  const stored = JSON.stringify(workspaceStore);
  expect(stored).toContain("Reference investigation");
  expect(stored).not.toContain('"logs"');
  expect(stored).not.toContain('"events"');
  expect(stored).not.toContain("request complete");

  await page.reload();
  await page.getByRole("button", { name: "Load", exact: true }).click();
  const loadDialog = page.getByRole("dialog", { name: "Load search" });
  await expect(loadDialog.getByRole("button", { name: "Reference investigation", exact: true })).toBeVisible();
  await loadDialog.getByRole("button", { name: "Reference investigation", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Метрики по полям" })).toBeVisible();
  await expect(page.getByLabel("LogsQL запрос")).toHaveValue("container_service: api");
});

test("reuses the same registries for an nginx composition and preserves editor drafts", async ({ page }) => {
  await search(page, "app: nginx");
  await addPreset(page, "Группированная таблица");
  await page.getByRole("button", { name: "Редактировать Метрики по полям" }).click();
  await page.getByLabel("Название", { exact: true }).fill("NGINX status and latency");
  await page.getByRole("button", { name: "Обновить предпросмотр" }).click();
  await expect(page.getByText("Запрос LogsQL")).toBeVisible();
  await page.getByRole("button", { name: "Отмена" }).click();
  await expect(page.getByRole("heading", { name: "Метрики по полям" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "NGINX status and latency" })).toHaveCount(0);

  await page.getByRole("button", { name: "Редактировать Метрики по полям" }).click();
  await page.getByLabel("Название", { exact: true }).fill("NGINX status and latency");
  await page.getByRole("button", { name: "Применить" }).click();
  await expect(page.getByRole("heading", { name: "NGINX status and latency" })).toBeVisible();
});

test("resizes columns in grouped and message table widgets", async ({ page }) => {
  await search(page, "container_service: api");
  await addPreset(page, "Группированная таблица");
  const grouped = page.getByRole("heading", { name: "Метрики по полям" }).locator("xpath=ancestor::article");
  const groupedTable = grouped.getByRole("table", { name: "Метрики по полям" });
  const groupedResizer = groupedTable.getByRole("separator").first();
  const groupedBefore = await tableHeaderWidth(groupedTable, 0);

  expect(await groupedResizer.evaluate((element) => (
    getComputedStyle(element, "::after").backgroundColor
  ))).toBe("rgb(193, 203, 224)");
  expect(await groupedTable.locator("th").first().evaluate((element) => (
    getComputedStyle(element).borderRightWidth
  ))).toBe("2px");

  await groupedResizer.focus();
  await page.keyboard.press("ArrowRight");
  expectClose(await tableHeaderWidth(groupedTable, 0), groupedBefore + 16);

  const logs = page.getByRole("table", { name: "Логи" });
  const timestampResizer = logs.getByRole("separator", { name: "Изменить ширину колонки timestamp" });
  const timestampBefore = await tableColumnWidth(logs, 0);
  const box = await timestampResizer.boundingBox();
  if (!box) throw new Error("Message table resizer is not visible");
  await timestampResizer.hover();
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2 + 48, box.y + box.height / 2, { steps: 4 });
  await page.mouse.up();
  expect(await tableColumnWidth(logs, 0)).toBeGreaterThan(timestampBefore);
});

test("resizes and aligns columns in the all messages table", async ({ page }) => {
  await search(page, "container_service: api");
  const widget = page.getByRole("heading", { name: "Все сообщения" }).locator("xpath=ancestor::article");
  await widget.getByRole("button", { name: "Редактировать Все сообщения" }).click();
  const editor = page.getByRole("region", { name: "Редактор: Все сообщения" });
  for (const field of ["elapsed_time", "level"]) {
    await editor.getByLabel("Поиск поля колонки").fill(field);
    await editor.getByRole("listbox", { name: "Результаты поиска колонок" }).getByRole("option", { name: field, exact: true }).click();
  }
  await editor.getByRole("button", { name: "Применить", exact: true }).click();

  const table = widget.getByRole("table", { name: "Логи" });
  await expect(table.locator("th")).toHaveCount(3);
  const initial = await tableGeometry(table);
  const divider = table.getByRole("separator").nth(1);
  await dragDivider(page, divider, 64);
  expectColumnResize(initial, await tableGeometry(table), 1, 64);

  await widget.getByRole("button", { name: "Действия Все сообщения" }).click();
  const align = widget.getByRole("menu", { name: "Действия Все сообщения" }).getByRole("menuitem", { name: "Выровнять колонки по ширине", exact: true });
  await expect(align).toBeEnabled();
  await align.click();
  expectAlignedColumns(await tableGeometry(table));
});

for (const preset of ["Группированная таблица", "Настраиваемая агрегация"]) {
  for (const viewport of [
    { name: "wide stretched", width: 1800, height: 1000 },
    { name: "horizontal overflow", width: 900, height: 1000 },
  ]) {
    test(`resizes only the selected column (${preset}, ${viewport.name})`, async ({ page }) => {
      await page.setViewportSize(viewport);
      await search(page, "container_service: api");
      await expect(page.getByRole("table", { name: "Логи" })).toBeVisible();
      await page.getByRole("button", { name: "Добавить виджет", exact: true }).click();
      await page.getByRole("dialog").getByRole("button", { name: preset, exact: true }).click();
      if (preset === "Настраиваемая агрегация") await page.getByRole("button", { name: "Таблица", exact: true }).click();
      const selectedGroups = page.getByRole("list", { name: "Выбранные группировки" });
      while (await selectedGroups.getByRole("button", { name: /^Удалить / }).count()) {
        await selectedGroups.getByRole("button", { name: /^Удалить / }).first().click();
      }
      await addResizeGrouping(page, "level");
      await addResizeGrouping(page, "elapsed_time");
      while (await page.getByLabel(/^Агрегатор [0-9]+$/).count() < 2) {
        await page.getByRole("button", { name: "Добавить метрику", exact: true }).click();
      }
      await page.getByLabel("Агрегатор 1", { exact: true }).selectOption("count");
      await page.getByLabel("Агрегатор 2", { exact: true }).selectOption("count");
      await page.getByLabel("Название", { exact: true }).fill("Resize REQ-42");
      await page.getByRole("button", { name: "Применить", exact: true }).click();
      const table = page.getByRole("table", { name: "Resize REQ-42", exact: true });
      await expect(table.locator("th")).toHaveCount(4);
      await expect(table.getByRole("separator")).toHaveCount(4);
      const initial = await tableGeometry(table);
      if (viewport.name === "wide stretched") {
        expect(initial.tableWidth).toBeGreaterThan(660);
        expect(initial.wrapperScrollWidth).toBeLessThanOrEqual(initial.wrapperWidth + 1);
      } else {
        expect(initial.wrapperScrollWidth).toBeGreaterThan(initial.wrapperWidth + 1);
      }

      const divider = table.getByRole("separator").nth(1);
      await dragDivider(page, divider, 64);
      const right = await tableGeometry(table);
      expectColumnResize(initial, right, 1, 64);
      await dragDivider(page, divider, -96);
      const left = await tableGeometry(table);
      expectColumnResize(right, left, 1, -96);
      if (viewport.name === "wide stretched") expect(left.tableWidth).toBeLessThan(left.wrapperWidth - 20);

      await divider.press("ArrowRight");
      const keyboard = await tableGeometry(table);
      expectColumnResize(left, keyboard, 1, 16);
      await dragDivider(page, divider, -1000);
      const minimum = await tableGeometry(table);
      expectClose(minimum.columns[1].width, 88);
      expectColumnResize(initial, minimum, 1, 88 - initial.columns[1].width);
      await divider.press("ArrowLeft");
      expectColumnResize(minimum, await tableGeometry(table), 1, 0);

      // Last column also resizes without changing any preceding width or position.
      await table.getByRole("separator").last().evaluate((element) => (element as HTMLElement).focus({ preventScroll: true }));
      await page.keyboard.press("ArrowLeft");
      const last = await tableGeometry(table);
      expectColumnResize(minimum, last, 3, -16);

      await page.getByRole("button", { name: "Действия Resize REQ-42" }).click();
      const align = page.getByRole("menu", { name: "Действия Resize REQ-42" }).getByRole("menuitem", { name: "Выровнять колонки по ширине", exact: true });
      await expect(align).toBeEnabled();
      await align.click();
      expectAlignedColumns(await tableGeometry(table));
    });
  }
}

test("wraps long message-table cells without crossing into the next column", async ({ page }) => {
  const value = "A long log value without natural break points that must stay inside its table cell even when the column is narrow.";
  await page.unroute("**/api/v1/search/page");
  await page.route("**/api/v1/search/page", (route) => fulfill(route, { ...snapshot, logs: [{ ...event, level: value }] }));
  await search(page, "container_service: api");
  await page.getByRole("button", { name: "Редактировать Все сообщения" }).click();
  await page.getByLabel("Поиск поля колонки").fill("level");
  await page.getByRole("listbox", { name: "Результаты поиска колонок" }).getByRole("option", { name: "level", exact: true }).click();
  await page.getByRole("button", { name: "Применить" }).click();

  const cell = page.getByRole("table", { name: "Логи" }).getByTitle(value);
  await expect(cell).toHaveAttribute("title", value);
  expect(await cell.evaluate((element) => getComputedStyle(element).whiteSpace)).toBe("normal");
  expect(await cell.evaluate((element) => getComputedStyle(element).textOverflow)).toBe("clip");
  expect(await cell.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
  expect((await cell.boundingBox())?.height ?? 0).toBeGreaterThan(28);
});

test("keeps the message table visible when one aggregate widget fails", async ({ page }) => {
  await page.unroute("**/api/v1/search/aggregate");
  await page.route("**/api/v1/search/aggregate", (route) => fulfill(route, {
    request_id: "aggregate-error", source_id: "victorialogs",
    resolved_time_range: snapshot.resolved_time_range,
    results: [{ status: "error", widget_id: "message-count", code: "INVALID_AGGREGATION", message: "Неподдерживаемая агрегация", retryable: false }],
  }));
  await page.getByRole("button", { name: "Редактировать Количество сообщений", exact: true }).click();
  await page.getByLabel("Дополнительный фильтр").fill("level:INFO");
  await page.getByRole("button", { name: "Применить", exact: true }).click();
  await search(page, "container_service: api");

  await expect(page.getByText("Неподдерживаемая агрегация")).toBeVisible();
  await expect(page.getByRole("table", { name: "Логи" })).toContainText("request complete");
});

test("opens widget actions and focuses one widget", async ({ page }) => {
  await search(page, "container_service: api");
  const actions = page.getByRole("button", { name: "Действия Количество сообщений" });

  await actions.click();
  await expect(page.getByRole("menu", { name: "Действия Количество сообщений" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("menu", { name: "Действия Количество сообщений" })).toHaveCount(0);
  await expect(actions).toBeFocused();

  await page.getByRole("button", { name: "Фокусировать Все сообщения" }).click();
  await expect(page.getByRole("button", { name: "Вернуться к canvas Все сообщения" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Количество сообщений" })).toHaveCount(0);
  await page.getByRole("button", { name: "Вернуться к canvas Все сообщения" }).click();
  await expect(page.getByRole("heading", { name: "Количество сообщений" })).toBeVisible();
});

test("moves a widget by drag and resizes it from menu and pointer", async ({ page }) => {
  await search(page, "container_service: api");
  const widget = page.getByRole("heading", { name: "Все сообщения" }).locator("xpath=ancestor::article");
  const header = widget.locator("header");
  const canvas = page.getByLabel("Canvas виджетов");

  await header.dragTo(canvas, { targetPosition: { x: 120, y: 380 } });
  await expect(widget).toHaveAttribute("style", /grid-area: 4 \/ 1 \/ span 6 \/ span 12/);

  await page.getByRole("button", { name: "Действия Все сообщения" }).click();
  await page.getByRole("menuitem", { name: "Сделать выше Все сообщения" }).click();
  await expect(widget).toHaveAttribute("style", /span 7/);

  await page.keyboard.press("Escape");
  const count = page.getByRole("heading", { name: "Количество сообщений" }).locator("xpath=ancestor::article");
  const handle = count.getByRole("separator", { name: "Изменить размер мышью Количество сообщений" });
  const box = await handle.boundingBox();
  if (!box) throw new Error("Resize handle is not visible");
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2 + 70);
  await page.mouse.up();
  await expect(count).toHaveAttribute("style", /span 4/);
  await expect(widget).toHaveAttribute("style", /grid-area: 5 \/ 1 \/ span 7 \/ span 12/);
  const [countBox, widgetBox] = await Promise.all([count.boundingBox(), widget.boundingBox()]);
  if (!countBox || !widgetBox) throw new Error("Resized widget geometry is missing");
  expect(widgetBox.y).toBeGreaterThanOrEqual(countBox.y + countBox.height + 5);
});

test("packs the stack without gaps when a drag lands on an occupied widget", async ({ page }) => {
  await search(page, "container_service: api");
  const count = page.getByRole("heading", { name: "Количество сообщений" }).locator("xpath=ancestor::article");
  const messages = page.getByRole("heading", { name: "Все сообщения" }).locator("xpath=ancestor::article");

  await count.locator("header").dragTo(messages, { targetPosition: { x: 80, y: 30 } });

  await expect(count).toHaveAttribute("style", /grid-area: 7 \/ 1 \/ span 3 \/ span 12/);
  await expect(messages).toHaveAttribute("style", /grid-area: 1 \/ 1 \/ span 6 \/ span 12/);
});

test("keeps the Message Count editor valid with compact controls", async ({ page }) => {
  await search(page, "container_service: api");
  await page.getByRole("button", { name: "Редактировать Количество сообщений" }).click();

  await expect(page.locator(".grouping-row")).toHaveCount(0);
  await page.getByRole("button", { name: "Гистограмма", exact: true }).click();
  await chooseGrouping(page, "_time");
  await page.getByRole("button", { name: "5m", exact: true }).click();
  await expect(page.getByRole("button", { name: "5m", exact: true })).toHaveAttribute("aria-pressed", "true");
  await page.getByRole("button", { name: "Добавить метрику" }).click();
  await page.getByLabel("Агрегатор 2").selectOption("cardinality");
  await page.getByLabel("Поле метрики 2").selectOption("level");
  await expect(page.getByLabel("Лимит строк", { exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: "Применить" }).click();

  await expect(page.getByLabel("Canvas виджетов")).toBeVisible();
  await expect(page.getByText("metric field must not be empty")).toHaveCount(0);
});

test("configures readable aggregation and message table editors", async ({ page }) => {
  await page.setViewportSize({ width: 1109, height: 677 });
  await search(page, "container_service: api");
  await page.getByRole("button", { name: "Редактировать Количество сообщений" }).click();
  const aggregationEditor = page.getByRole("region", { name: "Редактор: Количество сообщений" });

  await expect(aggregationEditor.getByText("Основные настройки")).toBeVisible();
  await expect(aggregationEditor.getByText("Группировки", { exact: true })).toBeVisible();
  await expect(aggregationEditor.getByText("Метрики", { exact: true })).toBeVisible();
  await expect(aggregationEditor.getByText("Сортировка и лимит")).toBeVisible();
  expect((await aggregationEditor.getByLabel("Название").boundingBox())?.height).toBe(30);
  expect((await aggregationEditor.getByLabel("Агрегатор 1").boundingBox())?.height).toBe(30);
  await aggregationEditor.getByRole("button", { name: "Гистограмма", exact: true }).click();
  await chooseGrouping(page, "elapsed_time");
  await chooseGrouping(page, "_time");
  await expect(aggregationEditor.locator(".aggregation-groupings li").nth(1)).toContainText("_time");
  await aggregationEditor.getByRole("button", { name: "Отмена" }).click();

  await page.getByRole("button", { name: "Редактировать Все сообщения" }).click();
  const tableEditor = page.getByRole("region", { name: "Редактор: Все сообщения" });
  const firstColumn = tableEditor.getByRole("list", { name: "Выбранные колонки" }).getByRole("listitem").first();
  expect((await firstColumn.boundingBox())?.height).toBeGreaterThanOrEqual(27);
  await tableEditor.getByLabel("Поиск поля колонки").fill("elapsed");
  const elapsed = tableEditor.getByRole("listbox", { name: "Результаты поиска колонок" }).getByRole("option", { name: "elapsed_time", exact: true });
  await expect(elapsed).toBeVisible();
  await elapsed.click();
  await tableEditor.getByLabel("Поле сортировки").selectOption("elapsed_time");
  await tableEditor.getByRole("button", { name: "Применить" }).click();

  await expect(page.getByLabel("Canvas виджетов")).toBeVisible();
  await expect(page.getByRole("columnheader", { name: "elapsed_time" })).toBeVisible();
});

test("creates every preset on string fields and inserts the newest at the top", async ({ page }) => {
  await page.unroute("**/api/v1/search/page");
  await page.route("**/api/v1/search/page", (route) => fulfill(route, {
    ...snapshot,
    logs: [{ ...event, elapsed_time: "unavailable" }],
  }));
  await search(page, "container_service: api");
  await clearCanvas(page);

  for (const preset of ["Количество сообщений", "Одна метрика", "Группированная таблица", "Временной график", "Таблица сообщений"]) {
    await addPreset(page, preset);
  }

  await expect(page.getByText("Preset requires a numeric field")).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "Одна метрика" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Метрики по полям" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Временной график" })).toBeVisible();
  const newest = page.getByRole("heading", { name: "Все сообщения" }).locator("xpath=ancestor::article");
  await expect(newest).toHaveAttribute("style", /grid-area: 1 \/ 1 \/ span 6 \/ span 12/);
});

test("compacts the stack after deleting a middle widget", async ({ page }) => {
  await search(page, "container_service: api");
  await addPreset(page, "Одна метрика");
  await addPreset(page, "Временной график");
  const count = page.getByRole("heading", { name: "Количество сообщений" }).locator("xpath=ancestor::article");
  await expect(count).toHaveAttribute("style", /grid-area: 6 \/ 1 \/ span 3 \/ span 12/);

  const middle = page.getByRole("heading", { name: /^(Одна метрика|P95 ·)/ }).locator("xpath=ancestor::article");
  await middle.getByRole("button", { name: /^Действия/ }).click();
  await page.getByRole("menuitem", { name: "Удалить" }).click();

  await expect(count).toHaveAttribute("style", /grid-area: 4 \/ 1 \/ span 3 \/ span 12/);
});

test("keeps message-table column configuration in the widget editor", async ({ page }) => {
  await page.setViewportSize({ width: 1109, height: 677 });
  await search(page, "container_service: api");
  await expect(page.getByRole("button", { name: "Атрибутирование полей" })).toHaveCount(0);

  await page.getByRole("button", { name: "Редактировать Все сообщения" }).click();
  const editor = page.getByRole("region", { name: "Редактор: Все сообщения" });
  await expect(editor).toBeVisible();
  await expect(page.getByLabel("Canvas виджетов")).toHaveCount(0);
  const columns = page.getByLabel("Выбор колонок");
  await page.getByLabel("Поиск поля колонки").fill("elapsed_time");
  await page.getByRole("listbox", { name: "Результаты поиска колонок" }).getByRole("option", { name: "elapsed_time", exact: true }).click();
  await expect(page.getByRole("list", { name: "Выбранные колонки" }).getByRole("listitem")).toHaveCount(2);
  const editorBox = await editor.boundingBox();
  expect((editorBox?.x ?? 0) + (editorBox?.width ?? 0)).toBeLessThanOrEqual(1109);
  expect((editorBox?.y ?? 0) + (editorBox?.height ?? 0)).toBeLessThanOrEqual(677);
  await page.getByRole("button", { name: "Применить" }).click();
  await expect(page.getByLabel("Canvas виджетов")).toBeVisible();
});

test("creates message tables with timestamp and a separate message row by default", async ({ page }) => {
  await search(page, "container_service: api");
  await clearCanvas(page);
  await addPreset(page, "Таблица сообщений");

  const tableWidget = page.getByRole("heading", { name: "Все сообщения" }).locator("xpath=ancestor::article");
  await expect(tableWidget.getByRole("columnheader", { name: "timestamp" })).toBeVisible();
  await expect(tableWidget.getByRole("columnheader", { name: "elapsed_time" })).toHaveCount(0);
  await expect(tableWidget.getByRole("cell", { name: "request complete" })).toBeVisible();

  await tableWidget.getByRole("button", { name: "Редактировать Все сообщения" }).click();
  await expect(page.getByRole("list", { name: "Выбранные колонки" }).getByRole("listitem")).toHaveCount(1);
  await page.getByLabel("Поиск поля колонки").fill("elapsed_time");
  await page.getByRole("listbox", { name: "Результаты поиска колонок" }).getByRole("option", { name: "elapsed_time", exact: true }).click();
  await page.getByRole("button", { name: "Применить" }).click();
  await expect(page.getByRole("columnheader", { name: "elapsed_time" })).toBeVisible();
});

async function search(page: Page, query: string) {
  const input = page.getByLabel("LogsQL запрос");
  await input.fill(query);
  await input.press("Enter");
  await expect(page.getByRole("region", { name: "Результат поиска" })).toBeVisible();
}

async function addPreset(page: Page, label: string) {
  await page.getByRole("button", { name: "Добавить виджет", exact: true }).click();
  await page.getByRole("dialog", { name: "Добавить виджет" }).getByRole("button", { name: label, exact: true }).click();
  if (label === "Временной график") await page.getByLabel("Агрегатор 1").selectOption("count");
  if (["Временной график", "Группированная таблица", "Одна метрика"].includes(label)) {
    const title = label === "Группированная таблица" ? "Метрики по полям" : label === "Одна метрика" ? await page.getByLabel("Название", { exact: true }).inputValue() : label;
    await page.getByLabel("Название", { exact: true }).fill("");
    await page.getByLabel("Название", { exact: true }).fill(title);
  }
  await page.getByRole("button", { name: "Применить", exact: true }).click();
}

async function clearCanvas(page: Page) {
  const canvas = page.getByLabel("Canvas виджетов");
  while (await canvas.locator(".widget-card").count()) {
    const widget = canvas.locator(".widget-card").first();
    await widget.getByRole("button", { name: /^Действия/ }).click();
    await page.getByRole("menuitem", { name: "Удалить" }).click();
  }
}

async function tableColumnWidth(table: ReturnType<Page["locator"]>, index: number) {
  return table.locator("col").nth(index).evaluate((column) => Number.parseFloat(column.style.width));
}

async function tableHeaderWidth(table: ReturnType<Page["locator"]>, index: number) {
  return table.locator("th").nth(index).evaluate((header) => header.getBoundingClientRect().width);
}

type TableGeometry = {
  readonly columns: readonly { readonly x: number; readonly width: number }[];
  readonly tableWidth: number;
  readonly wrapperWidth: number;
  readonly wrapperScrollWidth: number;
};

async function tableGeometry(table: ReturnType<Page["locator"]>): Promise<TableGeometry> {
  return table.evaluate((element) => {
    const wrapper = element.parentElement;
    const tableBox = element.getBoundingClientRect();
    const wrapperBox = wrapper?.getBoundingClientRect();
    return {
      columns: [...element.querySelectorAll("thead th")].map((header) => {
        const box = header.getBoundingClientRect();
        return { x: box.x, width: box.width };
      }),
      tableWidth: tableBox.width,
      wrapperWidth: wrapperBox?.width ?? 0,
      wrapperScrollWidth: wrapper instanceof HTMLElement ? wrapper.scrollWidth : 0,
    };
  });
}

function expectClose(actual: number, expected: number, tolerance = 0.5) {
  expect(Math.abs(actual - expected)).toBeLessThanOrEqual(tolerance);
}

async function addResizeGrouping(page: Page, field: string) {
  await page.getByLabel("Поиск поля группировки").fill(field);
  await page.getByRole("listbox", { name: "Результаты поиска группировок" }).getByRole("button", { name: field, exact: true }).click();
}

function expectColumnResize(before: TableGeometry, after: TableGeometry, selected: number, delta: number) {
  expectClose(after.tableWidth, before.tableWidth + delta);
  for (let index = 0; index < before.columns.length; index += 1) {
    expectClose(after.columns[index].width, before.columns[index].width + (index === selected ? delta : 0));
    expectClose(after.columns[index].x, before.columns[index].x + (index > selected ? delta : 0));
  }
}

function expectAlignedColumns(geometry: TableGeometry) {
  const [first, ...rest] = geometry.columns;
  if (!first) throw new Error("Table has no columns to align");
  for (const column of rest) expectClose(column.width, first.width, 1);
  const totalWidth = geometry.columns.reduce((total, column) => total + column.width, 0);
  expectClose(totalWidth, geometry.tableWidth, 1);
  expect(totalWidth).toBeLessThanOrEqual(geometry.wrapperWidth + 1);
  expect(geometry.wrapperWidth - totalWidth).toBeLessThan(geometry.columns.length + 1);
}

async function dragDivider(page: Page, divider: ReturnType<Page["locator"]>, delta: number) {
  const box = await divider.boundingBox();
  const viewport = page.viewportSize();
  if (!box || !viewport) throw new Error("Column divider geometry is unavailable");
  const startX = box.x + box.width / 2;
  const targetX = Math.max(1, Math.min(viewport.width - 1, startX + delta));
  await divider.hover();
  await page.mouse.down();
  await page.mouse.move(targetX, box.y + box.height / 2, { steps: 8 });
  await page.mouse.up();
}

async function mockApi(page: Page) {
  await mockHits(page, snapshot);
  await page.route("**/api/v1/search/page", (route) => fulfill(route, snapshot));
  await page.route("**/api/v1/search/fields", (route) =>
    fulfill(route, {
      request_id: "fields-1",
      source_id: "victorialogs",
      resolved_time_range: snapshot.resolved_time_range,
      fields: ["_time", "_msg", "container_service", "elapsed_time", "level"],
    }),
  );
  await page.route("**/api/v1/search/field-values", (route) =>
    fulfill(route, {
      request_id: "values-1", source_id: "victorialogs",
      resolved_time_range: snapshot.resolved_time_range,
      values: [{ value: "INFO", hits: 7 }, { value: "ERROR", hits: 2 }, { value: "High latency", hits: 1 }], truncated: false,
    }),
  );
  await page.route("**/api/v1/search/context", (route) =>
    fulfill(route, {
      request_id: "context-1",
      source_id: "victorialogs",
      resolved_time_range: snapshot.resolved_time_range,
      logs: [{ _time: "2026-09-03T09:59:57Z", _msg: "before request" }],
    }),
  );
  await page.route("**/api/v1/search/aggregate", async (route) => {
    const request = route.request().postDataJSON() as { widgets: Array<{ widget_id: string; data: { groupings: Array<{ id: string; kind: string }>; metrics: Array<{ id: string }> } }> };
    await fulfill(route, {
      request_id: "aggregate-1", source_id: "victorialogs",
      resolved_time_range: snapshot.resolved_time_range,
      results: request.widgets.map((widget) => ({
        status: "ready", widget_id: widget.widget_id, truncated: false,
        rows: aggregateRows(widget.data.groupings, widget.data.metrics),
      })),
    });
  });
}

function aggregateRows(groupings: Array<{ id: string; kind: string }>, metrics: Array<{ id: string }>) {
  const timestamps = ["2026-09-03T09:45:00Z", "2026-09-03T09:46:00Z", "2026-09-03T09:47:00Z"];
  const values = groupings.some(({ kind }) => kind === "time") ? timestamps : ["api"];
  return values.map((label, rowIndex) => ({ values: Object.fromEntries([
    ...groupings.map((grouping, index) => [grouping.id, grouping.kind === "time" ? label : index ? "500" : "api"]),
    ...metrics.map((metric, index) => [metric.id, (rowIndex + 1) * (index ? 5 : 7)]),
  ]) }));
}

async function fulfill(route: Route, json: object) {
  const response = route.request().url().endsWith("/search/page") && "logs" in json
    ? pageFixture(json as Parameters<typeof pageFixture>[0]) : json;
  await route.fulfill({ status: 200, contentType: "application/json", json: response });
}

async function chooseGrouping(page: Page, field: string) {
  const input = page.getByLabel("Поиск поля группировки");
  await input.fill(field);
  await input.press("Enter");
}

test("scrolls a large column catalog and keeps keyboard and pointer reorder equivalent", async ({ page }) => {
  await page.route("**/api/v1/search/page", (route) => fulfill(route, { ...snapshot, logs: [{ ...event, ...Object.fromEntries(Array.from({ length: 80 }, (_, index) => [`catalog_field_${String(index).padStart(2, "0")}`, "synthetic"])) }] }));
  await page.route("**/api/v1/search/fields", (route) => fulfill(route, {
    request_id: "large-fields", source_id: "victorialogs", resolved_time_range: snapshot.resolved_time_range,
    fields: ["_time", "_msg", ...Array.from({ length: 80 }, (_, index) => `catalog_field_${String(index).padStart(2, "0")}`)],
  }));
  await search(page, "*");
  await page.getByRole("button", { name: "Редактировать Все сообщения" }).click();
  const input = page.getByLabel("Поиск поля колонки");
  await input.fill("catalog_field_");
  const results = page.locator(".column-search-results");
  await expect(results.getByRole("option")).toHaveCount(80);
  expect(await results.evaluate((element) => element.scrollHeight > element.clientHeight && element.clientHeight <= 180)).toBe(true);
  await input.press("ArrowUp");
  await input.press("Enter");
  const rows = page.getByRole("list", { name: "Выбранные колонки" }).getByRole("listitem");
  await expect(rows.nth(1)).toContainText("catalog_field_79");
  await rows.nth(1).locator(".column-drag-handle").dragTo(rows.first());
  await expect(rows.first()).toContainText("catalog_field_79");
  await page.getByRole("button", { name: "Переместить catalog_field_79 вниз", exact: true }).click();
  await expect(rows.nth(1)).toContainText("catalog_field_79");
  await input.fill("no-such-field");
  await expect(results).toContainText("Нет доступных полей");
  await input.press("Escape");
  await expect(results).toHaveCount(0);
  await page.getByRole("button", { name: "Применить", exact: true }).click();
  await page.getByRole("button", { name: "Редактировать Все сообщения" }).click();
  await expect(rows.nth(1)).toContainText("catalog_field_79");
});

test("confirms first and hovered column suggestions with Enter", async ({ page }) => {
  await search(page, "*");
  await page.getByRole("button", { name: "Редактировать Все сообщения" }).click();
  const input = page.getByLabel("Поиск поля колонки");
  await input.fill("level");
  await input.press("Enter");
  const rows = page.getByRole("list", { name: "Выбранные колонки" });
  await expect(rows).toContainText("level");
  await input.fill("e");
  const option = page.getByRole("listbox").getByRole("option").last();
  const label = await option.innerText();
  await option.hover();
  await expect(option).toHaveAttribute("aria-selected", "true");
  await input.press("Enter");
  await expect(rows).toContainText(label);
  await expect(page.getByRole("button", { name: "Применить", exact: true })).toBeVisible();
});
