import { readFileSync } from "node:fs";
import { expect, test } from "./workspace-api";

const frontendVersion = JSON.parse(
  readFileSync(new URL("../package.json", import.meta.url), "utf8"),
).version as string;

test("shows independently built component versions in the top bar", async ({ page }) => {
  await page.route("**/api/v1/version", (route) => route.fulfill({
    json: { backend_version: "2.4.6" },
  }));
  await page.route("**/api/v1/sources", (route) => route.fulfill({
    json: {
      default_source_id: "victorialogs",
      sources: [{ id: "victorialogs", name: "VictoriaLogs" }],
    },
  }));
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/");

  const versions = page.locator(".build-versions");
  await expect(versions).toHaveText(`FE ${frontendVersion} · BE 2.4.6`);
  await expect(versions).toHaveAttribute(
    "aria-label",
    `Версии сборки: frontend ${frontendVersion}, backend 2.4.6`,
  );

  const source = await page.locator(".source-badge").boundingBox();
  const version = await versions.boundingBox();
  const share = await page.getByRole("button", { name: "Поделиться" }).boundingBox();
  if (!source || !version || !share) throw new Error("Top bar geometry is unavailable");
  expect(source.x + source.width).toBeLessThanOrEqual(version.x + 1);
  expect(version.x + version.width).toBeLessThanOrEqual(share.x + 1);

  await page.setViewportSize({ width: 360, height: 800 });
  await expect(versions).toBeVisible();
  const narrowVersion = await versions.boundingBox();
  const narrowShare = await page.getByRole("button", { name: "Поделиться" }).boundingBox();
  if (!narrowVersion || !narrowShare) throw new Error("Narrow top bar geometry is unavailable");
  expect(narrowVersion.x + narrowVersion.width).toBeLessThanOrEqual(narrowShare.x + 1);
});

test("keeps the UI available and marks the backend version when its endpoint fails", async ({ page }) => {
  await page.route("**/api/v1/version", (route) => route.fulfill({ status: 503, body: "" }));
  await page.route("**/api/v1/sources", (route) => route.fulfill({
    json: {
      default_source_id: "victorialogs",
      sources: [{ id: "victorialogs", name: "VictoriaLogs" }],
    },
  }));
  await page.goto("/");

  const versions = page.locator(".build-versions");
  await expect(versions).toHaveText(`FE ${frontendVersion} · BE —`);
  await expect(versions).toHaveAttribute(
    "aria-label",
    `Версии сборки: frontend ${frontendVersion}, backend недоступен`,
  );
  await expect(page.getByRole("heading", { name: "Log Explorer" })).toBeVisible();
});
