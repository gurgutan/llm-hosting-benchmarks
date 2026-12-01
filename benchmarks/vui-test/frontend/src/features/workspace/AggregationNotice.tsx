import type { AggregateRenderResult } from "./renderers";

export function AggregationNotice({ result }: { readonly result: AggregateRenderResult }) {
  if (!result.truncated && result.status !== "partial") return null;
  const text = result.totalGroups != null
    ? `Показано ${result.rows.length} из ${result.totalGroups}`
    : "Показана только часть результата: достигнут лимит строк.";
  return <p role="status" className="validation-error">{text}</p>;
}
