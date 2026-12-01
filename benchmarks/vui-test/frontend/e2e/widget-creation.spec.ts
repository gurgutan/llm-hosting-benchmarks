import { expect, test } from "./workspace-api";
import type { Page } from "@playwright/test";

async function openCanvas(page: Page) {
  await page.route("**/api/v1/**", (route) => {
    const path = new URL(route.request().url()).pathname;
    return path.startsWith("/api/v1/workspaces") || path === "/api/v1/auth/session"
      ? route.fallback() : route.fulfill({ json: { fields: [], values: [] } });
  });
  await page.route("**/api/v1/sources", (route) => route.fulfill({ json: { sources: [{ id: "victorialogs", name: "VictoriaLogs" }], default_source_id: "victorialogs" } }));
  await page.route("**/api/v1/streams*", (route) => route.fulfill({ json: { source_id: "victorialogs", revision: "fixture-v1", streams: [] } }));
  await page.goto("/");
  await expect(page.locator(".widget-card")).toHaveCount(2);
}

test("shows the label statistics default title and updated status", async ({ page }) => {
  await openCanvas(page);
  const workspaceTitle = page.locator(".workspace-title");
  await expect(workspaceTitle).toContainText("Статистика лэйблов");
  await expect(workspaceTitle).toContainText("Не сохранено");

  await page.getByLabel("LogsQL запрос").fill("level:error");
  await expect(workspaceTitle).toContainText("Обновлено");
  await expect(workspaceTitle).not.toContainText("Есть изменения");

  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByLabel("Enter title")).toHaveValue("Статистика лэйблов");
});

test("fills the initial message table to the bottom of the viewport", async ({ page }) => {
  await openCanvas(page);
  const canvas = page.getByLabel("Canvas виджетов", { exact: true });
  const count = page.getByRole("heading", { name: "Количество сообщений", exact: true }).locator("xpath=ancestor::article");
  const messages = page.getByRole("heading", { name: "Все сообщения", exact: true }).locator("xpath=ancestor::article");
  await expect(canvas).toHaveClass(/initial-message-table/);
  const [canvasBox, countBox, messagesBox, viewport] = await Promise.all([
    canvas.boundingBox(), count.boundingBox(), messages.boundingBox(), page.evaluate(() => ({ width: innerWidth, height: innerHeight })),
  ]);
  if (!canvasBox || !countBox || !messagesBox) throw new Error("Initial widget geometry is missing");
  expect(messagesBox.y).toBeGreaterThanOrEqual(countBox.y + countBox.height - 1);
  expect(messagesBox.y + messagesBox.height).toBeCloseTo(canvasBox.y + canvasBox.height, 0);
  expect(messagesBox.height).toBeGreaterThan(countBox.height);
  expect(viewport.height - (messagesBox.y + messagesBox.height)).toBeLessThanOrEqual(32);
});

test("resizing a widget reflows its neighbor without overlap", async ({ page }) => {
  await openCanvas(page);
  const count = page.getByRole("heading", { name: "Количество сообщений", exact: true }).locator("xpath=ancestor::article");
  const messages = page.getByRole("heading", { name: "Все сообщения", exact: true }).locator("xpath=ancestor::article");
  const handle = count.getByRole("separator", { name: "Изменить размер мышью Количество сообщений", exact: true });
  const handleBox = await handle.boundingBox();
  if (!handleBox) throw new Error("Widget resize handle geometry is missing");

  await handle.hover();
  await page.mouse.down();
  await page.mouse.move(handleBox.x + handleBox.width / 2, handleBox.y + handleBox.height / 2 + 130, { steps: 4 });
  await page.mouse.up();

  const [countBox, messagesBox] = await Promise.all([count.boundingBox(), messages.boundingBox()]);
  if (!countBox || !messagesBox) throw new Error("Resized widget geometry is missing");
  expect(messagesBox.y).toBeGreaterThanOrEqual(countBox.y + countBox.height + 5);
});

test("resizing a widget keeps the stacked narrow layout non-overlapping", async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 711, height: 900 } });
  const page = await context.newPage();
  await openCanvas(page);
  const count = page.getByRole("heading", { name: "Количество сообщений", exact: true }).locator("xpath=ancestor::article");
  const messages = page.getByRole("heading", { name: "Все сообщения", exact: true }).locator("xpath=ancestor::article");
  const handle = count.getByRole("separator", { name: "Изменить размер мышью Количество сообщений", exact: true });
  const handleBox = await handle.boundingBox();
  if (!handleBox) throw new Error("Narrow widget resize handle geometry is missing");

  await page.mouse.move(handleBox.x + handleBox.width / 2, handleBox.y + handleBox.height / 2);
  await page.mouse.down();
  await page.mouse.move(handleBox.x + handleBox.width / 2, handleBox.y + handleBox.height / 2 + 130, { steps: 4 });
  await page.mouse.up();

  const [countBox, messagesBox] = await Promise.all([count.boundingBox(), messages.boundingBox()]);
  if (!countBox || !messagesBox) throw new Error("Narrow resized widget geometry is missing");
  expect(messagesBox.y).toBeGreaterThanOrEqual(countBox.y + countBox.height + 5);
  await context.close();
});

test("fills the initial message table in the stacked mobile layout", async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 600, height: 900 } });
  const page = await context.newPage();
  await openCanvas(page);
  const canvas = page.getByLabel("Canvas виджетов", { exact: true });
  const count = page.getByRole("heading", { name: "Количество сообщений", exact: true }).locator("xpath=ancestor::article");
  const messages = page.getByRole("heading", { name: "Все сообщения", exact: true }).locator("xpath=ancestor::article");
  await expect(canvas).toHaveClass(/initial-message-table/);
  const [canvasBox, countBox, messagesBox] = await Promise.all([canvas.boundingBox(), count.boundingBox(), messages.boundingBox()]);
  if (!canvasBox || !countBox || !messagesBox) throw new Error("Initial mobile widget geometry is missing");
  expect(messagesBox.y).toBeGreaterThanOrEqual(countBox.y + countBox.height - 1);
  expect(messagesBox.y + messagesBox.height).toBeCloseTo(canvasBox.y + canvasBox.height, 0);
  expect(messagesBox.height).toBeGreaterThan(countBox.height);
  await context.close();
});

test("explicit button supports keyboard without legacy selector", async ({ page }) => {
  await openCanvas(page);
  await page.getByLabel("Canvas виджетов", { exact: true }).hover({ position: { x: 10, y: 10 } });
  await expect(page.getByRole("button", { name: "Создать виджет", exact: true })).toHaveCount(0);
  await expect(page.getByLabel("Новый виджет")).toHaveCount(0);
  await expect(page.getByRole("dialog")).toHaveCount(0);
  const add = page.getByRole("button", { name: "Добавить виджет", exact: true });
  await add.focus();
  await add.press("Enter");
  const dialog = page.getByRole("dialog", { name: "Добавить виджет" });
  await expect(dialog.getByRole("button", { name: "Настраиваемая агрегация" })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(dialog).not.toBeVisible();
  await expect(add).toBeFocused();
  await expect(page.locator(".widget-card")).toHaveCount(2);
});

for (const preset of ["Настраиваемая агрегация", "Таблица сообщений", "Одна метрика", "Группированная таблица", "Временной график"]) {
  test(`creates ${preset} only after applying draft`, async ({ page }) => {
    await openCanvas(page);
    await page.getByRole("button", { name: "Добавить виджет", exact: true }).click();
    await page.getByRole("dialog").getByRole("button", { name: preset, exact: true }).click();
    await expect(page.locator(".workspace-editor")).toBeVisible();
    await expect(page.locator(".widget-card")).toHaveCount(0);
    if (preset === "Временной график") await page.getByLabel("Агрегатор 1").selectOption("count");
    await page.getByLabel("Название", { exact: true }).fill(`Новый: ${preset}`);
    await page.getByRole("button", { name: "Применить", exact: true }).click();
    await expect(page.locator(".widget-card")).toHaveCount(3);
    await expect(page.locator(".widget-card").first()).toContainText(`Новый: ${preset}`);
  });
}

test("touch creation works on empty canvas and cancellation restores focus", async ({ browser }) => {
  const context = await browser.newContext({ hasTouch: true, viewport: { width: 600, height: 900 } });
  const page = await context.newPage();
  await openCanvas(page);
  for (const title of ["Количество сообщений", "Все сообщения"]) {
    await page.getByRole("button", { name: `Действия ${title}` }).click();
    await page.getByRole("menuitem", { name: "Удалить", exact: true }).click();
  }
  const canvas = page.getByLabel("Canvas виджетов", { exact: true });
  await canvas.tap({ position: { x: 40, y: 40 } });
  const dialog = page.getByRole("dialog", { name: "Добавить виджет" });
  await expect(dialog).toBeVisible();
  await dialog.getByRole("button", { name: "Отмена", exact: true }).click();
  await expect(dialog).not.toBeVisible();
  await expect(canvas).toBeFocused();
  await expect(page.locator(".widget-card")).toHaveCount(0);
  await context.close();
});

test("free canvas shares catalog and draft with toolbar creation", async ({ page }) => {
  await openCanvas(page);
  await page.getByRole("button", { name: "Действия Все сообщения" }).click();
  await page.getByRole("menuitem", { name: "Удалить", exact: true }).click();
  const canvas = page.getByLabel("Canvas виджетов", { exact: true });
  await page.locator(".widget-card h2").first().click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  const bounds = await canvas.boundingBox();
  if (!bounds) throw new Error("Canvas missing");
  await canvas.hover({ position: { x: 40, y: bounds.height - 40 } });
  await page.getByRole("button", { name: "Создать виджет", exact: true }).click();
  await expect(page.getByRole("dialog")).toHaveCount(1);
  await page.getByRole("dialog").getByRole("button", { name: "Таблица сообщений", exact: true }).click();
  await page.getByLabel("Название", { exact: true }).fill("Из канваса");
  await page.getByRole("button", { name: "Применить", exact: true }).click();
  await expect(page.locator(".widget-card")).toHaveCount(2);
  await expect(page.locator(".widget-card").first()).toContainText("Из канваса");
  await expect(canvas).toBeFocused();
  await canvas.press("Enter");
  await page.keyboard.press("Escape");
  await expect(canvas).toBeFocused();
  await canvas.press("Enter");
  await page.getByRole("dialog").getByRole("button", { name: "Таблица сообщений", exact: true }).click();
  await page.keyboard.press("Escape");
  await expect(canvas).toBeFocused();
  await expect(page.locator(".widget-card")).toHaveCount(2);
});

for (const preset of ["Настраиваемая агрегация", "Таблица сообщений"]) {
  test(`cancels ${preset} settings without adding or executing a widget`, async ({ page }) => {
    await openCanvas(page);
    let aggregateRequests = 0;
    page.on("request", (request) => { if (request.url().includes("/aggregate")) aggregateRequests += 1; });
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await page.getByLabel("Enter title").fill("До создания");
    await page.getByRole("dialog").getByRole("button", { name: "Save", exact: true }).click();
    await expect(page.getByText("Workspace сохранён на сервере", { exact: true })).toBeVisible();
    const before = await page.evaluate(() => JSON.stringify(localStorage));
    const add = page.getByRole("button", { name: "Добавить виджет", exact: true });
    await add.click();
    await page.getByRole("dialog").getByRole("button", { name: preset, exact: true }).click();
    await expect(page.locator(".workspace-editor")).toBeVisible();
    await expect(page.getByLabel("Название", { exact: true })).toBeFocused();
    await page.getByLabel("Название", { exact: true }).fill("Отменённый черновик");
    if (preset === "Таблица сообщений") await page.keyboard.press("Escape");
    else await page.getByRole("button", { name: "Отмена", exact: true }).click();
    await expect(page.locator(".widget-card")).toHaveCount(2);
    await expect(add).toBeFocused();
    await expect(page.locator(".workspace-title")).toContainText("Сохранено");
    expect(await page.evaluate(() => JSON.stringify(localStorage))).toBe(before);
    expect(aggregateRequests).toBe(0);
  });
}
