import { expect, test } from "./workspace-api";
import { type Page } from "@playwright/test";
import { searchResponse } from "./search-api";

test.beforeEach(async ({ page }) => {
  await page.route("**/api/v1/sources", (route) => route.fulfill({ json: { sources: [{ id: "victorialogs", name: "VictoriaLogs" }], default_source_id: "victorialogs" } }));
  await page.route("**/api/v1/streams", (route) => route.fulfill({ json: { source_id: "victorialogs", revision: "fixture-v1", streams: [] } }));
});

test.use({ timezoneId: "UTC" });

const range = { start: "2026-01-01T00:00:00Z", end: "2026-01-01T00:15:00Z" };
function workspace(kind: "bar" | "line") {
  return { schemaVersion: 1, workspaceId: "chart-fixture", title: "Графики", sourceId: "victorialogs", query: "*", timeRange: { preset: "15m", startIso: null, endIso: null }, refreshPolicy: "manual",
    fieldProfiles: ["_time", "status", "duration"].map((fieldName, order) => ({ fieldName, displayName: fieldName, observedKind: order ? "float" : "timestamp", usageKind: order ? "float" : "timestamp", formatterHint: null, unit: null, visible: true, order, allowedAggregators: order ? ["count", "min", "max"] : ["count", "min", "max", "cardinality"] })),
    widgets: [{ id: "chart", kind: "aggregation", title: "Проверка", layout: { x: 0, y: 0, w: 12, h: 5 }, query: { filterClause: "", limit: null }, visualization: { kind, unit: null }, data: {
      groupings: [{ id: "group", kind: kind === "line" ? "time" : "field", fieldName: kind === "line" ? "_time" : "status", interval: kind === "line" ? "1m" : null }],
      metrics: [{ id: "low", aggregator: "min", fieldName: "duration", percentile: null, displayName: "Минимум" }, { id: "high", aggregator: "max", fieldName: "duration", percentile: null, displayName: "Максимум" }], sort: [], rowLimit: null,
    } }],
  };
}

async function openChart(page: Page, kind: "bar" | "line", rows: object[], truncated = false) {
  await page.addInitScript((value) => localStorage.setItem("vui.search-workspaces", JSON.stringify({ schemaVersion: 1, workspaces: [value] })), workspace(kind));
  await page.route("**/api/v1/search**", (route) => {
    const path = new URL(route.request().url()).pathname;
    const common = { request_id: "fixture", source_id: "victorialogs", resolved_time_range: range };
    const json = path.endsWith("/aggregate") ? { ...common, results: [{ widget_id: "chart", status: "ready", truncated, rows: rows.map((values) => ({ values })) }] } : path.endsWith("/fields") ? { ...common, fields: ["_time", "status", "duration"] } : { ...common, logs: [{ _time: range.start, _msg: "fixture", status: 500, duration: .04 }], hits: { timestamps: [range.start], values: [1], total: 1 }, warnings: [], timings_ms: { total: 1, logs: 1, hits: 1 } };
    return route.fulfill({ json: searchResponse(path, json) });
  });
  await page.goto("/");
  await page.getByRole("button", { name: "Load", exact: true }).click();
  await page.getByRole("button", { name: "Импортировать Графики", exact: true }).click();
  await page.getByRole("button", { name: "Графики", exact: true }).click();
  await page.getByRole("button", { name: "Найти", exact: true }).click();
  await expect(page.getByRole("img", { name: "Проверка", exact: true })).toBeVisible();
}

test("renders signed adjacent metric bars without treating numeric groups or nulls as metrics", async ({ page }) => {
  await openChart(page, "bar", [{ group: 500, low: -.02, high: .04 }, { group: 200, low: null, high: .01 }]);
  const bars = page.locator(".chart-bar-column");
  await expect(bars).toHaveCount(3);
  await expect(page.getByLabel("Серии Проверка")).toContainText("Минимум");
  await expect(page.getByLabel("Вертикальная шкала Проверка")).not.toContainText("500");
  const geometry = await bars.evaluateAll((nodes) => nodes.map((node) => ({ x: Number(node.getAttribute("x")), y: Number(node.getAttribute("y")) })));
  expect(geometry[0].x).not.toBe(geometry[1].x);
  expect(geometry[0].y).toBeGreaterThan(geometry[1].y);
  await bars.first().focus();
  await expect(page.getByRole("tooltip")).toContainText("-0,02");
  await bars.last().hover();
  await expect(page.getByRole("tooltip")).toContainText("0,01");
});

test("positions line points by elapsed time and leaves null gaps with keyboard details", async ({ page }) => {
  await openChart(page, "line", [{ group: "2026-01-01T00:10:00Z", low: 1, high: 2 }, { group: "2026-01-01T00:00:00Z", low: 1, high: 2 }, { group: "2026-01-01T00:01:00Z", low: null, high: 2 }]);
  await expect(page.locator("polyline")).toHaveCount(4);
  const points = page.locator(".chart-series").nth(1).locator("circle");
  const xs = await points.evaluateAll((nodes) => nodes.map((node) => Number(node.getAttribute("cx"))));
  expect((xs[1] - xs[0]) / (xs[2] - xs[0])).toBeCloseTo(.1);
  await points.nth(1).focus();
  await expect(page.getByRole("tooltip")).toContainText("Максимум");
  await expect(page.getByRole("tooltip")).toContainText("01.01.2026, 00:01:00,000");
});


test("identifies truncated charts instead of presenting them as complete", async ({ page }) => {
  await openChart(page, "line", [{ group: "2026-01-01T00:00:00Z", low: 1, high: 2 }, { group: "2026-01-01T00:01:00Z", low: 2, high: 3 }], true);
  await expect(page.getByRole("status").filter({ hasText: "Показана только часть результата" })).toBeVisible();
  await expect(page.getByRole("img", { name: "Проверка", exact: true })).toBeVisible();
});
