import { mockHits, pageFixture } from "./search-api";
import { expect, test } from "./workspace-api";

test.beforeEach(async ({ page }) => {
  await mockHits(page, { request_id: "empty", source_id: "victorialogs", resolved_time_range: { start: "2026-09-18T09:45:00Z", end: "2026-09-18T10:00:00Z" }, hits: { timestamps: [], values: [], total: 0 } });
  await page.route("**/api/v1/sources", (route) => route.fulfill({ json: {
    sources: [{ id: "victorialogs", name: "VictoriaLogs" }], default_source_id: "victorialogs",
  } }));
  await page.route("**/api/v1/streams*", (route) => route.fulfill({ json: {
    source_id: "victorialogs", revision: "fixture", streams: [], complete: false,
  } }));
});

test("applies precise relative from/until offsets and cancels a later draft", async ({ page }) => {
  const requests: Record<string, unknown>[] = [];
  await page.route("**/api/v1/search/page", async (route) => {
    requests.push(route.request().postDataJSON());
    await route.fulfill({ json: pageFixture({
      request_id: "range", source_id: "victorialogs",
      resolved_time_range: { start: "2026-09-18T09:55:00Z", end: "2026-09-18T09:58:00Z" },
      logs: [], hits: { timestamps: [], values: [], total: 0 }, warnings: [],
      timings_ms: { total: 1, logs: 1, hits: 1 },
    }) });
  });
  await page.goto("/");

  await page.getByRole("button", { name: "Диапазон времени", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Диапазон времени" });
  await dialog.getByLabel("From значение").fill("5");
  await dialog.getByLabel("From единица").selectOption("m");
  await expect(dialog.getByRole("checkbox", { name: "Now" })).toHaveCount(0);
  await expect(dialog.getByLabel("Until значение")).toBeEnabled();
  await expect(dialog.getByLabel("Until единица")).toBeEnabled();
  await dialog.getByLabel("Until значение").fill("2");
  await dialog.getByLabel("Until единица").selectOption("m");
  await dialog.getByRole("button", { name: "Обновить диапазон" }).click();
  await expect(page.getByRole("button", { name: "Диапазон времени", exact: true })).toContainText("5 мин назад");
  await expect(page.getByRole("button", { name: "Диапазон времени", exact: true })).toContainText("2 мин назад");

  await page.getByRole("button", { name: "Найти", exact: true }).click();
  await expect.poll(() => requests.length).toBe(1);
  expect(requests[0]?.time_range).toEqual({ type: "relative", from: "5m", until: "2m" });

  await page.getByRole("button", { name: "Диапазон времени", exact: true }).click();
  const draft = page.getByRole("dialog", { name: "Диапазон времени" });
  await draft.getByLabel("From значение").fill("7");
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog", { name: "Диапазон времени" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Диапазон времени", exact: true })).toContainText("5 мин назад");
  expect(requests.filter((request) => request.offset === 0)).toHaveLength(1);
});

test("keeps quick range selection separate from precise range controls", async ({ page }) => {
  const requests: Record<string, unknown>[] = [];
  await page.route("**/api/v1/search/page", async (route) => {
    requests.push(route.request().postDataJSON());
    await route.fulfill({ json: pageFixture({
      request_id: "quick-range", source_id: "victorialogs",
      resolved_time_range: { start: "2026-09-18T09:00:00Z", end: "2026-09-18T10:00:00Z" },
      logs: [], hits: { timestamps: [], values: [], total: 0 }, warnings: [],
      timings_ms: { total: 1, logs: 1, hits: 1 },
    }) });
  });
  await page.goto("/");

  const clock = page.getByRole("button", { name: "Уточнить диапазон времени" });
  const quick = page.getByLabel("Быстрый выбор диапазона");
  const summary = page.getByRole("button", { name: "Диапазон времени", exact: true });
  await expect(clock).toBeVisible();
  await expect(quick).toBeVisible();
  await expect(summary).toBeVisible();

  const [clockBox, quickBox, summaryBox] = await Promise.all([
    clock.boundingBox(), quick.boundingBox(), summary.boundingBox(),
  ]);
  if (!clockBox || !quickBox || !summaryBox) throw new Error("Time range control geometry is unavailable");
  expect(clockBox.x + clockBox.width).toBeLessThanOrEqual(quickBox.x + 1);
  expect(quickBox.x + quickBox.width).toBeLessThanOrEqual(summaryBox.x + 1);

  await expect(quick.locator("option:not([hidden])")).toHaveText([
    "5 минут", "15 минут", "30 минут", "1 час", "2 часа", "6 часов", "8 часов",
    "1 день", "2 дня", "5 дней", "7 дней", "14 дней", "30 дней",
  ]);
  const optionStyle = await quick.locator("option[value='5m']").evaluate((element) => {
    const style = getComputedStyle(element);
    return { color: style.color, background: style.backgroundColor };
  });
  expect(optionStyle.color).not.toBe("rgba(0, 0, 0, 0)");
  expect(optionStyle.background).not.toBe("rgba(0, 0, 0, 0)");

  await quick.selectOption("1h");
  await expect(summary).toContainText("1 ч назад");
  await expect(page.getByRole("dialog", { name: "Диапазон времени" })).toHaveCount(0);
  expect(requests).toHaveLength(0);
  await page.getByRole("button", { name: "Найти", exact: true }).click();
  await expect.poll(() => requests.length).toBe(1);
  expect(requests[0]?.time_range).toEqual({ type: "relative", from: "1h", until: "now" });

  await clock.click();
  const dialog = page.getByRole("dialog", { name: "Диапазон времени" });
  await expect(dialog).toBeVisible();
  const dialogBox = await dialog.boundingBox();
  if (!dialogBox) throw new Error("Time range dialog geometry is unavailable");
  expect(dialogBox.width).toBeLessThan(800);
  await expect(dialog).toContainText("Часовые пояса:");
  const [hintBox, timezoneBox] = await Promise.all([
    dialog.locator(".time-range-hint").boundingBox(),
    dialog.locator(".time-range-timezone").boundingBox(),
  ]);
  if (!hintBox || !timezoneBox) throw new Error("Time range helper geometry is unavailable");
  expect(Math.abs(hintBox.x - timezoneBox.x)).toBeLessThanOrEqual(1);
  await expect(dialog.locator(".time-range-preset")).toHaveText([
    "5 мин", "15 мин", "30 мин", "1 ч", "2 ч", "6 ч", "8 ч",
    "1 дн", "2 дн", "5 дн", "7 дн", "14 дн", "30 дн",
  ]);
  const firstPreset = dialog.locator(".time-range-preset").first();
  await expect(firstPreset).toHaveAttribute("aria-label", "5 минут");
  const presetFontSize = await firstPreset.evaluate((element) => getComputedStyle(element).fontSize);
  expect(presetFontSize).toBe("12px");
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog", { name: "Диапазон времени" })).toHaveCount(0);

  await summary.click();
  await expect(page.getByRole("dialog", { name: "Диапазон времени" })).toBeVisible();
});
