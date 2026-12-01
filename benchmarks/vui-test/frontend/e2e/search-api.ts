import type { BrowserContext, Page } from "@playwright/test";

type SearchFixture = {
  request_id: string;
  source_id: string;
  resolved_time_range: { start: string; end: string };
  hits: { timestamps: string[]; values: number[]; total: number };
  logs?: Record<string, unknown>[];
  has_next?: boolean;
  warnings?: unknown[];
  timings_ms?: { total: number; logs: number; hits: number };
};

export function pageFixture(fixture: SearchFixture) {
  return {
    request_id: fixture.request_id,
    source_id: fixture.source_id,
    resolved_time_range: { start: fixture.resolved_time_range.start, end: fixture.resolved_time_range.end },
    logs: fixture.logs ?? [],
    has_next: fixture.has_next ?? false,
    warnings: fixture.warnings ?? [],
    timings_ms: { total: fixture.timings_ms?.logs ?? 1, logs: fixture.timings_ms?.logs ?? 1, hits: 0 },
  };
}

export function hitsFixture(fixture: SearchFixture) {
  return {
    request_id: `${fixture.request_id}-hits`,
    source_id: fixture.source_id,
    resolved_time_range: { start: fixture.resolved_time_range.start, end: fixture.resolved_time_range.end },
    hits: fixture.hits,
    timings_ms: { total: fixture.timings_ms?.hits ?? 1, hits: fixture.timings_ms?.hits ?? 1 },
  };
}

export function searchResponse(path: string, fixture: object) {
  if (!("hits" in fixture)) return fixture;
  if (path.endsWith("/page")) return pageFixture(fixture as SearchFixture);
  if (path.endsWith("/hits")) return hitsFixture(fixture as SearchFixture);
  return fixture;
}

export async function mockHits(surface: Page | BrowserContext, fixture: SearchFixture) {
  await surface.route("**/api/v1/search/hits", (route) => {
    const request = route.request().postDataJSON();
    const resolved = request.time_range?.type === "absolute"
      ? { start: request.time_range.start, end: request.time_range.end }
      : fixture.resolved_time_range;
    return route.fulfill({ json: hitsFixture({ ...fixture, source_id: request.source_id ?? fixture.source_id, resolved_time_range: resolved }) });
  });
}
