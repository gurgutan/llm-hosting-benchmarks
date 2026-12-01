import { describe, expect, it, vi } from "vitest";
import { formatTimestamp, parseZonedInput, resolveTimezone, timezoneOptions, toZonedInput } from "./timezone";

describe("workspace timezone", () => {
  it("resolves browser, UTC and named zones", () => {
    expect(resolveTimezone("browser", true)).toEqual({ zone: Intl.DateTimeFormat().resolvedOptions().timeZone, warning: null });
    expect(resolveTimezone("UTC", true)).toEqual({ zone: "UTC", warning: null });
    expect(resolveTimezone("Europe/Moscow", true)).toEqual({ zone: "Europe/Moscow", warning: null });
  });

  it("falls back for invalid persisted selections and ignores them when disabled", () => {
    expect(resolveTimezone("invalid/zone", true)).toEqual({ zone: "UTC", warning: expect.any(String) });
    expect(resolveTimezone("", true).zone).toBe("UTC");
    expect(resolveTimezone("Europe/Moscow", false)).toEqual({ zone: "UTC", warning: null });
    expect(resolveTimezone("invalid/zone", false)).toEqual({ zone: "UTC", warning: null });
  });

  it("falls back when the browser cannot report its zone", () => {
    const spy = vi.spyOn(Intl.DateTimeFormat.prototype, "resolvedOptions").mockReturnValue({ timeZone: undefined } as unknown as Intl.ResolvedDateTimeFormatOptions);
    expect(resolveTimezone("browser", true)).toEqual({ zone: "UTC", warning: expect.any(String) });
    spy.mockRestore();
  });

  it("formats dates and times in the selected zone", () => {
    expect(formatTimestamp("2026-09-10T22:15:30Z", "UTC")).toBe("10.09.2026, 22:15:30,000");
    expect(formatTimestamp("2026-09-10T22:15:30Z", "Europe/Moscow")).toBe("11.09.2026, 01:15:30,000");
    expect(formatTimestamp("2026-09-10T22:15:30Z", "Europe/Moscow", true)).toBe("01:15:30");
    expect(formatTimestamp("2026-09-10T22:15:30.123Z", "UTC")).toBe("10.09.2026, 22:15:30,123");
    expect(formatTimestamp("invalid", "UTC")).toBe("invalid");
    expect(formatTimestamp(null, "UTC")).toBe("—");
    expect(toZonedInput("invalid", "UTC")).toBe("");
  });

  it.each(["UTC", "Europe/Moscow", "Asia/Yekaterinburg", "America/New_York"])("roundtrips precise instants in %s", (zone) => {
    const iso = "2026-09-10T22:15:30.123Z";
    expect(parseZonedInput(toZonedInput(iso, zone), zone)).toEqual({ iso, error: null });
  });

  it("converts civil dates without using the browser zone", () => {
    expect(parseZonedInput("2026-09-11T01:15", "Europe/Moscow")).toEqual({ iso: "2026-09-10T22:15:00.000Z", error: null });
    expect(parseZonedInput("2026-09-11T01:15:30.1", "UTC").iso).toBe("2026-09-11T01:15:30.100Z");
  });

  it("rejects nonexistent and ambiguous DST times", () => {
    expect(parseZonedInput("2026-03-08T02:30", "America/New_York")).toEqual({ iso: null, error: expect.stringContaining("не существует") });
    expect(parseZonedInput("2026-11-01T01:30", "America/New_York")).toEqual({ iso: null, error: expect.stringContaining("неоднозначно") });
    expect(parseZonedInput("2026-03-08T03:30", "America/New_York").iso).toBe("2026-03-08T07:30:00.000Z");
  });

  it.each(["", "invalid", "2026-02-30T10:00", "2026-13-01T10:00", "2026-09-10T24:00", "2026-09-10T10:00:60"])("rejects invalid civil input %s", (value) => {
    expect(parseZonedInput(value, "UTC")).toEqual({ iso: null, error: expect.any(String) });
  });

  it("offers required zones even without the supportedValuesOf API", () => {
    expect(timezoneOptions()).toEqual(expect.arrayContaining(["UTC", "Europe/Moscow", "Asia/Yekaterinburg"]));
    const spy = vi.spyOn(Intl, "supportedValuesOf").mockReturnValue([]);
    expect(timezoneOptions()).toEqual(["UTC", "Europe/Moscow", "Asia/Yekaterinburg"]);
    spy.mockRestore();
  });
});
