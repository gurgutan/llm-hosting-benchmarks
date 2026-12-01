import { expect, test } from "./workspace-api";
import type { Page } from "@playwright/test";
import { hitsFixture, pageFixture } from "./search-api";

async function sourceFixtures(page: Page) {
  const requests: string[] = [];
  const range = { start: "2026-09-07T09:45:00Z", end: "2026-09-07T10:00:00Z" };
  await page.route("**/api/v1/**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path.startsWith("/api/v1/workspaces") || path === "/api/v1/auth/session") return route.fallback();
    if (path.endsWith("/sources")) {
      await route.fulfill({ json: { default_source_id: "alpha", sources: [
        { id: "alpha", name: "Основной" }, { id: "beta", name: "Тестовый" },
      ] } });
      return;
    }
    const request = route.request().method() === "POST" ? route.request().postDataJSON() : {};
    const source = request.source_id;
    if (path.endsWith("/search/page")) requests.push(source);
    const fixture = {
      request_id: "fixture", source_id: source, resolved_time_range: range,
      logs: [{ _time: range.end, _msg: `Событие ${source}` }],
      has_next: false, total_count: 1, hits: { timestamps: [], values: [], total: 1 },
      warnings: [], timings_ms: { total: 1, logs: 1, hits: 1 }, fields: [], values: [], results: [],
    };
    await route.fulfill({ json: path.endsWith("/page") ? pageFixture(fixture) : path.endsWith("/hits") ? hitsFixture(fixture) : fixture });
  });
  return requests;
}

test("source switch clears rows and saved search restores its source", async ({ page }) => {
  const requests = await sourceFixtures(page);
  await page.goto("/");
  const source = page.getByLabel("Источник", { exact: true });
  await expect(source).toHaveValue("alpha");
  await page.getByRole("button", { name: "Найти", exact: true }).click();
  await expect(page.getByRole("button", { name: "Событие alpha", exact: true })).toBeVisible();
  await source.selectOption("beta");
  await expect(page.getByRole("button", { name: "Событие alpha", exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: "Найти", exact: true }).click();
  await expect(page.getByRole("button", { name: "Событие beta", exact: true })).toBeVisible();
  await expect(page).toHaveURL(/source=beta/);
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await page.getByLabel("Enter title").fill("Тестовый источник");
  await page.getByRole("dialog").getByRole("button", { name: "Save", exact: true }).click();
  await source.selectOption("alpha");
  await page.getByRole("button", { name: "Load", exact: true }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Тестовый источник", exact: true }).click();
  await expect(source).toHaveValue("beta");
  await page.getByRole("button", { name: "Найти", exact: true }).click();
  await expect(page.getByRole("button", { name: "Событие beta", exact: true })).toBeVisible();
  expect(new Set(requests)).toEqual(new Set(["alpha", "beta"]));
  expect(requests.at(-1)).toBe("beta");
});

test("unknown source in a link blocks search until explicit selection", async ({ page }) => {
  const requests = await sourceFixtures(page);
  await page.goto("/#v=1&source=missing&range=15m&q=*");
  await expect(page.getByText("Источник «missing» недоступен. Выберите другой источник.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Найти", exact: true })).toBeDisabled();
  expect(requests).toEqual([]);
  await page.getByLabel("Источник", { exact: true }).selectOption("beta");
  await page.getByRole("button", { name: "Найти", exact: true }).click();
  await expect(page.getByRole("button", { name: "Событие beta", exact: true })).toBeVisible();
  expect(requests.every((source) => source === "beta")).toBe(true);
});
