import { describe, expect, it } from "vitest";

import { relativeDraftFromRange, relativeRangeFromDraft, relativeRangeSeconds } from "./timeRange";

describe("precise relative time ranges", () => {
  it("converts a historical draft to compact from/until boundaries", () => {
    const result = relativeRangeFromDraft({
      fromValue: "5",
      fromUnit: "m",
      untilValue: "2",
      untilUnit: "m",
      untilNow: false,
    });
    expect(result).toEqual({ range: { type: "relative", from: "5m", until: "2m" }, error: null });
    expect(relativeRangeSeconds(result.range!)).toBe(180);
  });

  it("restores seconds and the moving now boundary into editable fields", () => {
    expect(relativeDraftFromRange({ type: "relative", from: "75s", until: "now" })).toEqual({
      fromValue: "75",
      fromUnit: "s",
      untilValue: "0",
      untilUnit: "s",
      untilNow: true,
    });
  });

  it("rejects an until boundary that is not before from", () => {
    expect(relativeRangeFromDraft({
      fromValue: "2",
      fromUnit: "m",
      untilValue: "2",
      untilUnit: "m",
      untilNow: false,
    })).toMatchObject({ range: null, error: "From должен быть больше Until" });
  });
});
