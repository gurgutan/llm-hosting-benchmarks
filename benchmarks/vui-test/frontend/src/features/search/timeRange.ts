import { parseZonedInput, resolveTimezone, toZonedInput } from "../../shared/timezone";
import type { SearchRequest } from "../../shared/api/client";

type RequestedTimeRange = SearchRequest["time_range"];
type AbsoluteTimeRange = Extract<RequestedTimeRange, { type: "absolute" }>;
type RelativeTimeRange = Extract<RequestedTimeRange, { type: "relative" }>;

export type RelativeTimeUnit = "s" | "m" | "h";

export interface RelativeRangeDraft {
  fromValue: string;
  fromUnit: RelativeTimeUnit;
  untilValue: string;
  untilUnit: RelativeTimeUnit;
  untilNow: boolean;
}

export interface RelativeRangeValidation {
  range: RelativeTimeRange | null;
  error: string | null;
}

export interface AbsoluteRangeDraft {
  start: string;
  end: string;
}

export interface AbsoluteRangeValidation {
  range: AbsoluteTimeRange | null;
  error: string | null;
}

export function createAbsoluteRange(now = new Date(), zone = resolveTimezone().zone) {
  const end = now;
  const start = new Date(end.getTime() - 15 * 60 * 1000);
  const range: AbsoluteTimeRange = {
    type: "absolute",
    start: start.toISOString(),
    end: end.toISOString(),
  };
  return { range, draft: absoluteDraftFromRange(range, zone) };
}

export function absoluteDraftFromRange(range: RequestedTimeRange, zone = resolveTimezone().zone): AbsoluteRangeDraft {
  if (range.type !== "absolute") return { start: "", end: "" };
  return { start: toZonedInput(range.start, zone), end: toZonedInput(range.end, zone) };
}

export function validateAbsoluteDraft(
  draft: AbsoluteRangeDraft,
  zone = resolveTimezone().zone,
): AbsoluteRangeValidation {
  if (!draft.start || !draft.end) return invalidRange();
  const start = parseZonedInput(draft.start, zone);
  const end = parseZonedInput(draft.end, zone);
  if (!start.iso || !end.iso) return { range: null, error: start.error ?? end.error };
  if (Date.parse(start.iso) >= Date.parse(end.iso)) return invalidRange();
  return { range: { type: "absolute", start: start.iso, end: end.iso }, error: null };
}

export function relativeDraftFromRange(range: RequestedTimeRange): RelativeRangeDraft {
  if (range.type !== "relative") return defaultRelativeDraft();
  const from = typeof range.from === "string" ? range.from : range.duration;
  const until = typeof range.until === "string" ? range.until : "now";
  const fromPart = splitCompactDuration(from ?? "15m") ?? { value: 15, unit: "m" as const };
  const untilNow = until === "now";
  const untilPart = splitCompactDuration(untilNow ? "0s" : until) ?? { value: 0, unit: "s" as const };
  return {
    fromValue: String(fromPart.value),
    fromUnit: fromPart.unit,
    untilValue: String(untilPart.value),
    untilUnit: untilPart.unit,
    untilNow,
  };
}

export function relativeRangeFromDraft(draft: RelativeRangeDraft): RelativeRangeValidation {
  const from = readDraftSeconds(draft.fromValue, draft.fromUnit, true);
  const until = draft.untilNow ? 0 : readDraftSeconds(draft.untilValue, draft.untilUnit, false);
  if (from === null || until === null) {
    return { range: null, error: "Укажите целое неотрицательное время в допустимых единицах" };
  }
  if (from <= until) {
    return { range: null, error: "From должен быть больше Until" };
  }
  return {
    range: {
      type: "relative",
      from: compactDuration(from),
      until: draft.untilNow ? "now" : compactDuration(until),
    },
    error: null,
  };
}

export function relativeRangeSeconds(range: RequestedTimeRange): number | null {
  if (range.type !== "relative") return null;
  const hasBoundary = range.from !== undefined || range.until !== undefined;
  if (hasBoundary) {
    if (typeof range.from !== "string" || typeof range.until !== "string") return null;
    const from = parseCompactDuration(range.from, true);
    const until = range.until === "now" ? 0 : parseCompactDuration(range.until, false);
    if (from === null || until === null || from <= until) return null;
    return from - until;
  }
  return typeof range.duration === "string" ? parseCompactDuration(range.duration, true) : null;
}

export function splitCompactDuration(value: string): { value: number; unit: RelativeTimeUnit } | null {
  const match = /^(\d+)([smh])$/.exec(value);
  if (!match) return null;
  const amount = Number(match[1]);
  if (!Number.isSafeInteger(amount)) return null;
  return { value: amount, unit: match[2] as RelativeTimeUnit };
}

function defaultRelativeDraft(): RelativeRangeDraft {
  return { fromValue: "15", fromUnit: "m", untilValue: "0", untilUnit: "s", untilNow: true };
}

function parseCompactDuration(value: string, positive: boolean): number | null {
  const part = splitCompactDuration(value);
  if (!part || (!positive && part.value < 0) || (positive && part.value <= 0)) return null;
  const multiplier = part.unit === "h" ? 3600 : part.unit === "m" ? 60 : 1;
  const seconds = part.value * multiplier;
  return Number.isSafeInteger(seconds) ? seconds : null;
}

function readDraftSeconds(value: string, unit: RelativeTimeUnit, positive: boolean): number | null {
  if (!/^\d+$/.test(value.trim())) return null;
  const amount = Number(value);
  if (!Number.isSafeInteger(amount) || (positive ? amount <= 0 : amount < 0)) return null;
  const multiplier = unit === "h" ? 3600 : unit === "m" ? 60 : 1;
  const seconds = amount * multiplier;
  return Number.isSafeInteger(seconds) ? seconds : null;
}

function compactDuration(seconds: number): string {
  if (seconds % 3600 === 0) return `${seconds / 3600}h`;
  if (seconds % 60 === 0) return `${seconds / 60}m`;
  return `${seconds}s`;
}

function invalidRange(): AbsoluteRangeValidation {
  return { range: null, error: "Укажите корректный интервал: начало раньше конца" };
}
