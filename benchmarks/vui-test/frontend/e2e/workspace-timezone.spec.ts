import { mockHits, pageFixture } from "./search-api";
import { expect, selectTimeRange, test, timeRangeDialog } from "./workspace-api";
import { type Page } from "@playwright/test";

const disabled = process.env.VITE_WORKSPACE_TIMEZONE === "false";
const range = { start: "2026-09-03T09:45:00Z", end: "2026-09-03T10:00:00Z" };
const event = { _time: "2026-09-03T09:59:58Z", _msg: "timezone fixture", metadata: { recorded_at: "2026-09-03T09:59:58Z" } };

async function mockApi(page: Page) {
  const requests: Record<string, unknown>[] = [];
  const common = { request_id: "timezone-fixture", source_id: "victorialogs", resolved_time_range: range };
  await mockHits(page, { ...common, hits: { timestamps: [range.start], values: [1], total: 1 } });
  await page.route("**/api/v1/sources", (route) => route.fulfill({ json: { sources: [{ id: "victorialogs", name: "VictoriaLogs" }], default_source_id: "victorialogs" } }));
  await page.route("**/api/v1/streams*", (route) => route.fulfill({ json: { source_id: "victorialogs", revision: "fixture", streams: [] } }));
  await page.route("**/api/v1/search/fields", (route) => route.fulfill({ json: { ...common, fields: ["_time", "_msg"] } }));
  await page.route("**/api/v1/search/field-values", (route) => route.fulfill({ json: { ...common, values: [], truncated: false } }));
  await page.route("**/api/v1/search/context", (route) => route.fulfill({ json: { ...common, logs: [event] } }));
  await page.route("**/api/v1/search/page", (route) => {
    requests.push(route.request().postDataJSON());
    return route.fulfill({ json: pageFixture({ ...common, logs: [event], hits: { timestamps: [range.start], values: [1], total: 1 } }) });
  });
  await page.route("**/api/v1/search/aggregate", (route) => {
    const body = route.request().postDataJSON();
    requests.push(body);
    return route.fulfill({ json: { ...common, results: body.widgets.map((widget: { widget_id: string; data: { groupings: Array<{ id: string }>; metrics: Array<{ id: string }> } }) => ({ widget_id: widget.widget_id, status: "ready", rows: [{ values: Object.fromEntries([...widget.data.groupings.map((group) => [group.id, range.start]), ...widget.data.metrics.map((metric) => [metric.id, 1])]) }], truncated: false })) } });
  });
  return requests;
}

async function search(page: Page) {
  await page.getByLabel("LogsQL запрос").fill("*");
  await page.getByRole("button", { name: "Найти", exact: true }).click();
  await expect(page.getByRole("table", { name: "Логи" })).toContainText(event._msg);
}

async function save(page: Page) {
  await page.getByRole("button", { name: "Save", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Save search" });
  await dialog.getByLabel("Enter title").fill("Timezone investigation");
  await dialog.getByRole("button", { name: "Save", exact: true }).click();
}

for (const [zone, hour] of [["Europe/Moscow", "12"], ["America/New_York", "05"]]) {
  test.describe(zone, () => {
    test.use({ timezoneId: zone });
    test("uses browser zone and reformats existing table and context without search", async ({ page }) => {
      test.skip(disabled);
      const requests = await mockApi(page);
      await page.goto("/");
      const timezone = page.getByRole("combobox", { name: "Часовой пояс", exact: true });
      await expect(timezone).toHaveValue("browser");
      await expect(page.getByText(`Зона времени: ${zone}`, { exact: true })).toBeVisible();
      await expect(page.getByText("Определяется отдельно в браузере каждого пользователя", { exact: true })).toHaveCount(0);
      const [timeRangeBox, timezoneBox, refreshBox, labelBox] = await Promise.all([
        page.getByLabel("Диапазон времени", { exact: true }).boundingBox(), timezone.boundingBox(),
        page.getByLabel("Обновление").boundingBox(), page.getByText("Часовой пояс", { exact: true }).boundingBox(),
      ]);
      expect(timeRangeBox && timezoneBox && refreshBox && labelBox).toBeTruthy();
      expect(Math.abs((timeRangeBox!.y + timeRangeBox!.height) - (timezoneBox!.y + timezoneBox!.height))).toBeLessThan(1);
      expect(Math.abs((refreshBox!.y + refreshBox!.height) - (timezoneBox!.y + timezoneBox!.height))).toBeLessThan(1);
      expect(labelBox!.y + labelBox!.height).toBeLessThanOrEqual(timezoneBox!.y);
      await search(page);
      const table = page.getByRole("table", { name: "Логи" });
      await expect(table).toContainText(`${hour}:59:58`);
      await table.getByRole("button", { name: event._msg, exact: true }).click();
      await page.getByRole("button", { name: "Показать контекст" }).click();
      const context = page.getByRole("complementary", { name: "Контекст события" });
      await expect(context).toContainText(`${hour}:59:58`);
      const before = requests.length;
      await page.getByRole("combobox", { name: "Часовой пояс", exact: true }).selectOption("UTC");
      await expect(page.getByLabel("Диапазон времени", { exact: true })).toContainText("15 мин назад");
      await expect(table).toContainText("09:59:58");
      await expect(context).toContainText("09:59:58");
      await expect(table.locator(".event-field-json")).toContainText(event.metadata.recorded_at);
      await page.waitForTimeout(350);
      expect(requests).toHaveLength(before);
    });
  });
}

test("interprets absolute input in selected zone and restores saved mode", async ({ page }) => {
  test.skip(disabled);
  const requests = await mockApi(page);
  await page.goto("/");
  await page.getByRole("combobox", { name: "Часовой пояс", exact: true }).selectOption("Europe/Moscow");
  await selectTimeRange(page, "absolute");
  await page.getByRole("button", { name: "Диапазон времени", exact: true }).click();
  let dialog = timeRangeDialog(page);
  await dialog.getByLabel("Начало интервала: дата").fill("2026-09-03");
  await dialog.getByLabel("Конец интервала: дата").fill("2026-09-03");
  await dialog.getByRole("button", { name: "Начало интервала: 2026-09-03" }).click();
  await dialog.getByRole("button", { name: "Конец интервала: 2026-09-03" }).click();
  await dialog.getByLabel("Начало HH").fill("12");
  await dialog.getByLabel("Начало mm").fill("45");
  await dialog.getByLabel("Начало ss").fill("00");
  await dialog.getByLabel("Конец HH").fill("13");
  await dialog.getByLabel("Конец mm").fill("00");
  await dialog.getByLabel("Конец ss").fill("00");
  await dialog.getByRole("button", { name: "Обновить диапазон" }).click();
  await search(page);
  const request = requests.find((body) => "time_range" in body);
  expect(request?.time_range).toEqual({ type: "absolute", start: "2026-09-03T09:45:00.000Z", end: "2026-09-03T10:00:00.000Z" });
  await page.getByRole("combobox", { name: "Часовой пояс", exact: true }).selectOption("America/New_York");
  await page.getByRole("button", { name: "Диапазон времени", exact: true }).click();
  dialog = timeRangeDialog(page);
  await expect(dialog.getByLabel("Начало интервала: дата")).toHaveValue("2026-09-03");
  await expect(dialog.getByLabel("Начало HH")).toHaveValue("05");
  await expect(dialog.getByLabel("Конец интервала: дата")).toHaveValue("2026-09-03");
  await expect(dialog.getByLabel("Конец HH")).toHaveValue("06");
  await dialog.getByRole("button", { name: "Отмена" }).click();
  const repeated = page.waitForRequest((candidate) => candidate.url().endsWith("/search/page"));
  await search(page);
  expect((await repeated).postDataJSON().time_range).toEqual(request?.time_range);
  await save(page);
  await page.getByRole("combobox", { name: "Часовой пояс", exact: true }).selectOption("UTC");
  await page.getByRole("button", { name: "Load", exact: true }).click();
  await page.getByRole("button", { name: "Timezone investigation", exact: true }).click();
  await expect(page.getByRole("combobox", { name: "Часовой пояс", exact: true })).toHaveValue("America/New_York");
  await page.getByRole("button", { name: "Диапазон времени", exact: true }).click();
  dialog = timeRangeDialog(page);
  await expect(dialog.getByLabel("Начало интервала: дата")).toHaveValue("2026-09-03");
  await expect(dialog.getByLabel("Начало HH")).toHaveValue("05");
  await dialog.getByRole("button", { name: "Отмена" }).click();
});

test("disabled experiment uses UTC even for a saved IANA zone", async ({ page, workspaceStore }) => {
  test.skip(!disabled);
  const requests = await mockApi(page);
  await page.goto("/");
  await save(page);
  await expect.poll(() => workspaceStore.length).toBe(1);

  workspaceStore[0].workspace.timeZone = "Europe/Moscow";
  workspaceStore[0].workspace.timeRange = { preset: null, startIso: "2026-09-03T09:45:00.123Z", endIso: "2026-09-03T10:00:00.123Z" };

  await page.reload();
  await page.getByRole("button", { name: "Load", exact: true }).click();
  await page.getByRole("button", { name: "Timezone investigation", exact: true }).click();
  await expect(page.getByRole("combobox", { name: "Часовой пояс", exact: true })).toHaveCount(0);
  await expect(page.getByText("Зона времени: UTC", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Диапазон времени", exact: true }).click();
  const disabledDialog = timeRangeDialog(page);
  await expect(disabledDialog.getByLabel("Начало интервала: дата")).toHaveValue("2026-09-03");
  await expect(disabledDialog.getByLabel("Начало HH")).toHaveValue("09");
  await expect(disabledDialog.getByLabel("Конец интервала: дата")).toHaveValue("2026-09-03");
  await expect(disabledDialog.getByLabel("Конец HH")).toHaveValue("10");
  await disabledDialog.getByRole("button", { name: "Отмена" }).click();
  await search(page);
  expect(requests.find((body) => "time_range" in body)?.time_range).toEqual({ type: "absolute", start: "2026-09-03T09:45:00.123Z", end: "2026-09-03T10:00:00.123Z" });
  const table = page.getByRole("table", { name: "Логи" });
  await expect(table).toContainText("09:59:58");
  await table.getByRole("button", { name: event._msg, exact: true }).click();
  await page.getByRole("button", { name: "Показать контекст" }).click();
  await expect(page.getByRole("complementary", { name: "Контекст события" })).toContainText("09:59:58");
  await page.getByRole("complementary", { name: "Контекст события" }).getByRole("button", { name: "Закрыть", exact: true }).click();
  await showHistogram(page);
  await expect(page.getByLabel("Временная шкала Количество сообщений").locator("time").first()).toHaveText("09:45:00");
  await page.locator(".chart-bar-column").first().focus();
  await expect(page.getByRole("tooltip")).toContainText("09:45:00");
  expect(workspaceStore[0].workspace.timeZone).toBe("Europe/Moscow");
});

test("reformats chart axis and tooltip while preserving timestamp identity", async ({ page }) => {
  test.skip(disabled);
  const requests = await mockApi(page);
  await page.goto("/");
  await page.getByRole("combobox", { name: "Часовой пояс", exact: true }).selectOption("UTC");
  await search(page);
  await showHistogram(page);
  const axis = page.getByLabel("Временная шкала Количество сообщений").locator("time").first();
  await expect(axis).toHaveText("09:45:00");
  await expect(axis).toHaveAttribute("datetime", range.start);
  const mark = page.locator(".chart-bar-column").first();
  await mark.focus();
  await expect(page.getByRole("tooltip")).toContainText("09:45:00");
  const before = requests.length;
  await page.getByRole("combobox", { name: "Часовой пояс", exact: true }).selectOption("Europe/Moscow");
  await expect(axis).toHaveText("12:45:00");
  await expect(axis).toHaveAttribute("datetime", range.start);
  await page.getByRole("combobox", { name: "Часовой пояс", exact: true }).focus();
  await mark.focus();
  await expect(page.getByRole("tooltip")).toContainText("12:45:00");
  await page.waitForTimeout(350);
  expect(requests).toHaveLength(before);
});

async function showHistogram(page: Page) {
  await page.getByRole("button", { name: "Редактировать Количество сообщений" }).click();
  await page.getByRole("button", { name: "Гистограмма", exact: true }).click();
  await page.getByLabel("Поиск поля группировки").fill("_time");
  await page.getByLabel("Поиск поля группировки").press("Enter");
  await page.getByRole("button", { name: "Применить", exact: true }).click();
}

test("shows UTC fallback for an invalid saved timezone", async ({ page, workspaceStore }) => {
  test.skip(disabled);
  await mockApi(page);
  await page.goto("/");
  await save(page);
  await expect.poll(() => workspaceStore.length).toBe(1);

  workspaceStore[0].workspace.timeZone = "Invalid/Zone";

  await page.reload();
  await page.getByRole("button", { name: "Load", exact: true }).click();
  await page.getByRole("button", { name: "Timezone investigation", exact: true }).click();
  await expect(page.getByText("Зона времени: UTC", { exact: true })).toBeVisible();
  await expect(page.getByText("Часовой пояс недоступен. Используется UTC.", { exact: true })).toBeVisible();
  await search(page);
  await expect(page.getByRole("table", { name: "Логи" })).toContainText("09:59:58");
});
