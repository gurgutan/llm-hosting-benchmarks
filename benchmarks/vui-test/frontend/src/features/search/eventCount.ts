import type { EventPageSnapshot, SearchHitsSnapshot } from "../../shared/api/client";
import type { AggregationWidgetSpec } from "../workspace/model";
import type { SearchExecution } from "./execution";

export interface EventCountState {
  readonly status: "loading" | "ready" | "unavailable" | "stale";
  readonly hits?: SearchHitsSnapshot["hits"];
  readonly message?: string;
}

export function countFromResponse(response: SearchHitsSnapshot, page: EventPageSnapshot): EventCountState {
  if (response.source_id !== page.source_id
    || response.resolved_time_range.start !== page.resolved_time_range.start
    || response.resolved_time_range.end !== page.resolved_time_range.end) {
    return { status: "unavailable", message: "Область подсчёта не совпадает с выполненным поиском" };
  }
  return { status: "ready", hits: response.hits };
}

export function countFailure(reason: unknown): EventCountState {
  return { status: "unavailable", message: reason instanceof Error ? reason.message : "Не удалось подсчитать события" };
}

export function waitForEventCount(settled: Promise<EventCountState>, signal: AbortSignal): Promise<EventCountState> {
  if (signal.aborted) return Promise.resolve({ status: "stale" });
  return new Promise((resolve) => {
    const finish = (count: EventCountState) => { signal.removeEventListener("abort", abort); resolve(count); };
    const abort = () => finish({ status: "stale" });
    signal.addEventListener("abort", abort, { once: true });
    void settled.then(finish, (reason: unknown) => finish(countFailure(reason)));
  });
}

export function canReuseEventCount(widget: AggregationWidgetSpec, execution: SearchExecution): boolean {
  const { metrics, groupings, sort, rowLimit } = widget.data;
  const metric = metrics[0];
  return execution.count !== undefined && !hasUnquotedPipe(execution.request.query)
    && !execution.request.filter_clause?.trim() && !widget.query.filterClause.trim()
    && widget.query.limit === null && !groupings.length && !sort.length
    && (rowLimit === null || rowLimit === 1) && metrics.length === 1
    && metric.aggregator === "count" && metric.fieldName === null && metric.percentile === null;
}

function hasUnquotedPipe(value: string): boolean {
  let quote: string | null = null;
  let escaped = false;
  for (const character of value) {
    if (escaped) { escaped = false; continue; }
    if (character === "\\") { escaped = true; continue; }
    if (quote !== null) { if (character === quote) quote = null; continue; }
    if (["\"", "'", "`"].includes(character)) { quote = character; continue; }
    if (character === "|") return true;
  }
  return false;
}
