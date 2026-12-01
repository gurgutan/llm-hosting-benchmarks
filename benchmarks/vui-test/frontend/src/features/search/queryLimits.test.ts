import { describe, expect, it } from "vitest";

import { queryRangeError, queryRangeIssue, rangeSeconds } from "./queryLimits";

describe("query range protection", () => {
  const limits = { max_range_seconds: 3600, max_page_offset: 9900, max_aggregation_buckets: 1000, search_deadline_seconds: 10, aggregate_deadline_seconds: 8, count_deadline_seconds: 6 };

  it("uses the advertised backend maximum and accepts the exact boundary", () => {
    expect(rangeSeconds({ type: "relative", duration: "1h" })).toBe(3600);
    expect(queryRangeIssue({ type: "relative", duration: "1h" }, limits)).toBeNull();
    expect(queryRangeIssue({ type: "relative", duration: "2h" }, limits)).toMatchObject({ code: "QUERY_RANGE_EXCEEDED", maxRangeSeconds: 3600 });
    expect(rangeSeconds({ type: "relative", from: "5m", until: "2m" })).toBe(180);
    expect(queryRangeIssue({ type: "relative", from: "5m", until: "2m" }, limits)).toBeNull();
  });

  it("validates absolute intervals without silently changing them", () => {
    const range = { type: "absolute" as const, start: "2026-09-18T00:00:00Z", end: "2026-09-18T01:00:00Z" };
    expect(queryRangeIssue(range, limits)).toBeNull();
    expect(rangeSeconds(range)).toBe(3600);
    expect(queryRangeError({ ...range, end: "2026-09-18T02:00:00Z" }, limits)).toMatchObject({ code: "QUERY_RANGE_EXCEEDED", status: 400 });
    expect(queryRangeError({ ...range, start: "2026-09-18T02:00:00Z" }, limits)).toMatchObject({ code: "QUERY_RANGE_INVALID", retryable: false });
  });

  it("keeps backend authoritative when the capability is missing", () => {
    expect(queryRangeIssue({ type: "relative", duration: "100h" })).toBeNull();
  });
});
