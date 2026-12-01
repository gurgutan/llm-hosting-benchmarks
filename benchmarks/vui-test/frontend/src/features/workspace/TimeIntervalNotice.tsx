import type { AggregateRenderResult } from "./renderers";

export function TimeIntervalNotice({ result }: { readonly result?: AggregateRenderResult | null }) {
  return result?.timeIntervals?.map((interval) => <p className="editor-help" role="status" key={interval.grouping_id}>
    Фактический шаг времени: {interval.resolved_interval}.
    {interval.resolution_reason === "bucket_budget" && ` Укрупнён по серверному пределу временных интервалов; запрошен ${interval.requested_interval === "auto" ? "автоматический шаг" : interval.requested_interval}.`}
    {interval.resolution_reason === "auto" && " Автоматический выбор."}
  </p>);
}
