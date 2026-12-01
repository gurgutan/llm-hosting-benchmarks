import { describe, expect, it } from "vitest";

import { decodeSearchState, encodeSearchState } from "./urlState";

describe("search URL state", () => {
  it("preserves stream selection and revision without a count limit", () => {
    const streamIds = Array.from({ length: 25 }, (_, index) => `stream-${index}`);
    const fragment = encodeSearchState({ query: "", timeRange: { type: "relative", duration: "15m" }, refreshSeconds: 0, limit: 200, fields: [], streamIds, streamRevision: "rev-1" });
    expect(decodeSearchState(fragment)).toMatchObject({ streamIds, streamRevision: "rev-1" });
  });

  it.each(["not-json", '["a","a"]', '[1]', '[""]'])("blocks malformed stream selection %s", (streams) => {
    expect(decodeSearchState(`#v=1&streams=${encodeURIComponent(streams)}`).streamError).toBeTruthy();
  });

  it("blocks oversized fragments instead of broadening the search", () => {
    expect(decodeSearchState(`#v=1&q=${"x".repeat(17000)}`).streamError).toBeTruthy();
  });
  it("round-trips query, time, refresh, limit, and selected fields", () => {
    const state = {
      query: "container_service: api AND elapsed_time:>200",
      timeRange: { type: "relative" as const, duration: "1h" },
      refreshSeconds: 15,
      limit: 500,
      fields: ["level", "elapsed_time"],
    };

    const fragment = encodeSearchState(state);

    expect(fragment).not.toContain("VICTORIA_PASSWORD");
    expect(fragment).not.toContain("VUI_VICTORIA_PASSWORD");
    expect(decodeSearchState(fragment)).toEqual(state);
  });

  it("round-trips a historical relative window with both boundaries", () => {
    const state = {
      query: "service:api",
      timeRange: { type: "relative" as const, from: "5m", until: "2m" },
      refreshSeconds: 0,
      limit: 200,
      fields: [],
    };

    const fragment = encodeSearchState(state);

    expect(fragment).toContain("range=relative");
    expect(fragment).toContain("from=5m");
    expect(fragment).toContain("until=2m");
    expect(decodeSearchState(fragment)).toEqual(state);
  });

  it.each([0, 5, 15, 120, 300])("restores allowed refresh %s", (refreshSeconds) => {
    const fragment = encodeSearchState({
      query: "*",
      timeRange: { type: "relative", duration: "15m" },
      refreshSeconds,
      limit: 200,
      fields: [],
    });

    expect(decodeSearchState(fragment).refreshSeconds).toBe(refreshSeconds);
  });
});
