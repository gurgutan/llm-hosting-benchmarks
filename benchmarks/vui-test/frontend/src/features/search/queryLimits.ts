import type { QueryLimits, SearchRequest } from "../../shared/api/client";
import { ApiRequestError } from "../../shared/api/client";
import { relativeRangeSeconds } from "./timeRange";

export type QueryRangeCode = "QUERY_RANGE_INVALID" | "QUERY_RANGE_EXCEEDED";
export type RequestedTimeRange = SearchRequest["time_range"];

export interface QueryRangeIssue {
  readonly code: QueryRangeCode;
  readonly message: string;
  readonly maxRangeSeconds?: number;
}

/**
 * Validate one requested interval against the limits advertised by the backend.
 * An absent limit is intentional: the backend still validates every request.
 */
export function queryRangeIssue(
  range: RequestedTimeRange,
  limits?: QueryLimits,
): QueryRangeIssue | null {
  const seconds = rangeSeconds(range);
  if (seconds === null || seconds <= 0) {
    return {
      code: "QUERY_RANGE_INVALID",
      message: "Диапазон времени некорректен: начало должно быть раньше конца.",
    };
  }

  const maximum = limits?.max_range_seconds;
  if (typeof maximum === "number" && Number.isFinite(maximum) && maximum > 0 && seconds > maximum) {
    return {
      code: "QUERY_RANGE_EXCEEDED",
      maxRangeSeconds: maximum,
      message: `Диапазон времени превышает допустимый максимум (${formatDuration(maximum)}). Сузьте интервал и повторите запрос.`,
    };
  }
  return null;
}

export function queryRangeError(
  range: RequestedTimeRange,
  limits?: QueryLimits,
): ApiRequestError | null {
  const issue = queryRangeIssue(range, limits);
  return issue ? new ApiRequestError(issue.message, {
    status: 400,
    code: issue.code,
    retryable: false,
    details: { code: issue.code, retryable: false, max_range_seconds: issue.maxRangeSeconds },
  }) : null;
}

export function rangeSeconds(range: RequestedTimeRange): number | null {
  if (range.type === "absolute") {
    const start = Date.parse(range.start);
    const end = Date.parse(range.end);
    if (!Number.isFinite(start) || !Number.isFinite(end)) return null;
    return (end - start) / 1000;
  }
  return relativeRangeSeconds(range);
}

export function formatDuration(seconds: number): string {
  if (seconds >= 3600 && seconds % 3600 === 0) return `${seconds / 3600} ч`;
  if (seconds >= 60 && seconds % 60 === 0) return `${seconds / 60} мин`;
  return `${seconds} с`;
}
