import { useEffect, useRef, useState } from "react";

import "./editor.css";

import type { SearchSnapshot } from "../../shared/api/client";
import { LogTable } from "../search/components";

import { Icon } from "../../shared/ui/Icon";
import { createIdentifier } from "../../shared/identifiers";
import {
  AGGREGATION_METRIC_LIMIT,
  assertValidWidget,
  type AggregatorKind,
  type FieldProfile,
  type MetricSpec,
  type WidgetSpec,
} from "./model";
import { rendererFor, visualizations } from "./registry";
import type { AggregateRenderResult } from "./renderers";
import { resolveExecutedAggregation } from "./autoInterval";
import { TimeIntervalNotice } from "./TimeIntervalNotice";
import { AggregationGroupings } from "./AggregationGroupings";
import { MessageTableFields } from "./MessageTableFields";
import { normalizeMessageTableColumns } from "./store";
import { useEditorHeight } from "./editorHeight";

export type WidgetPreviewResult = AggregateRenderResult & { readonly logs?: SearchSnapshot["logs"] };

interface WidgetEditorProps {
  readonly widget: WidgetSpec;
  readonly previewContextKey?: string;
  readonly aggregateMaxGroups?: number;
  readonly executedTimeRange?: { readonly start: string; readonly end: string };
  readonly baseQuery: string;
  readonly fields: readonly FieldProfile[];
  readonly onPreview: (widget: WidgetSpec) => Promise<WidgetPreviewResult>;
  readonly onCancel: () => void;
  readonly onApply: (widget: WidgetSpec) => void;
  readonly onEventExpand?: () => void;
  readonly refreshSeconds?: number;
}

const aggregatorLabels: Readonly<Record<AggregatorKind, string>> = {
  count: "Количество",
  sum: "Сумма",
  avg: "Среднее",
  min: "Минимум",
  max: "Максимум",
  percentile: "Процентиль",
  cardinality: "Уникальные",
};

export function WidgetEditor(props: WidgetEditorProps) {
  const editorRef = useEditorHeight();
  const previewGeneration = useRef(0);
  const [draft, setDraft] = useState(() => normalizeWidgetDraft(structuredClone(props.widget), props.fields));
  const [preview, setPreview] = useState<WidgetPreviewResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const previewQueryKey = JSON.stringify([draft.query, draft.kind === "aggregation" ? draft.data : [draft.sortField, draft.sortDirection]]);

  useEffect(() => {
    setDraft(normalizeWidgetDraft(structuredClone(props.widget), props.fields));
    setPreview(null);
    setError(null);
  }, [props.widget]);

  useEffect(() => {
    previewGeneration.current += 1;
    setPreview(null);
  }, [previewQueryKey, props.widget, props.previewContextKey]);

  useEffect(() => {
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") props.onCancel();
    };
    document.addEventListener("keydown", closeOnEscape);
    return () => document.removeEventListener("keydown", closeOnEscape);
  }, [props.onCancel]);

  async function runPreview() {
    const generation = ++previewGeneration.current;
    try {
      const validDraft = normalizeWidgetDraft(draft, props.fields);
      assertCompleteMetrics(validDraft);
      assertValidWidget(validDraft, props.fields);
      setDraft(validDraft);
      setError(null);
      setPreview({ status: "loading", rows: [] });
      const result = await props.onPreview(validDraft);
      if (generation === previewGeneration.current) setPreview(result);
    } catch (reason) {
      if (generation === previewGeneration.current) {
        setPreview(null);
        setError(reason instanceof Error ? reason.message : "Некорректная конфигурация");
      }
    }
  }

  function apply() {
    try {
      const validDraft = normalizeWidgetDraft(draft, props.fields);
      assertCompleteMetrics(validDraft);
      assertValidWidget(validDraft, props.fields);
      props.onApply(validDraft.kind === "aggregation" && validDraft.titleMode === "auto"
        ? { ...validDraft, title: aggregationTitle(validDraft, props.fields) } : validDraft);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Некорректная конфигурация");
    }
  }

  return (
    <section ref={editorRef} className="workspace-editor" aria-label={`Редактор: ${props.widget.title}`}>
      <header className="workspace-editor-header">
        <div><span>{draft.kind === "aggregation" ? "Агрегация" : "Таблица сообщений"}</span><h2>{draft.title}</h2></div>
        <button type="button" className="icon-button" aria-label={`Закрыть редактор ${props.widget.title}`} onClick={props.onCancel}><Icon name="close" /></button>
      </header>
      <div className="workspace-editor-layout">
        <div className="workspace-editor-form">
          <fieldset className="editor-section editor-search-criteria"><legend>Основные настройки</legend>
            <label><span>Название</span><input autoFocus value={draft.title} onChange={(event) => setDraft(draft.kind === "aggregation" ? { ...draft, title: event.target.value, titleMode: "custom" } : { ...draft, title: event.target.value })} /></label>
            <label><span>Дополнительный фильтр</span><input value={draft.query.filterClause} onChange={(event) => setDraft({ ...draft, query: { ...draft.query, filterClause: event.target.value } })} placeholder="level:error" /></label>
            <p>Фильтр добавляется к общему LogsQL и влияет только на этот виджет.</p>
          </fieldset>
          {draft.kind === "aggregation"
            ? <AggregationFields draft={draft} fields={props.fields} onChange={setDraft} />
            : <MessageTableFields draft={draft} fields={props.fields} onChange={setDraft} />}
          {props.widget.kind === "aggregation" && props.widget.data.metrics.some((metric) => metric.aggregator === "percentile" && metric.excludeEmpty === undefined) && <p role="status">Фильтрация перцентиля изменена: вместо числового диапазона исключаются только пустые значения. Проверьте настройку и нажмите «Применить», чтобы подтвердить изменение.</p>}
          {error && <p role="alert" className="validation-error">{error}</p>}
        </div>
        <div className="workspace-preview" aria-live="polite">
          <h3>Предпросмотр виджета</h3>
          {!preview && <p className="editor-help">Настройте виджет и обновите предпросмотр, чтобы проверить результат перед применением.</p>}
          {draft.kind === "aggregation" && <details className="editor-query-details"><summary>Запрос LogsQL</summary><code>{describePipeline(props.baseQuery, { ...draft, data: resolveExecutedAggregation(draft.data, props.executedTimeRange, preview?.timeIntervals) }, props.aggregateMaxGroups)}</code></details>}
          {draft.kind === "aggregation" && <TimeIntervalNotice result={preview} />}
          {draft.kind === "aggregation" && preview && (() => {
            const Renderer = rendererFor(draft.visualization.kind);
            return Renderer({ title: `Предпросмотр: ${draft.title}`, result: preview, unit: draft.visualization.unit, hideRepeatedGroupings: draft.visualization.hideRepeatedGroupings, aggregation: resolveExecutedAggregation(draft.data, props.executedTimeRange, preview.timeIntervals) });
          })()}
          {draft.kind === "message_table" && preview && <>
            {preview.status === "loading" && <p role="status">Загрузка…</p>}
            {preview.status === "error" && <p role="alert">{preview.message}</p>}
            {preview.logs?.length === 0 && <p>События не найдены</p>}
            {preview.logs && preview.logs.length > 0 && <LogTable previewOnly logs={preview.logs} selectedFields={[...draft.columns]} showMessageInNewRow={draft.showMessageInNewRow} contextLoading={false} onContext={async () => {}} onShare={() => {}} onEventExpand={props.onEventExpand} refreshSeconds={props.refreshSeconds} />}
          </>}
        </div>
      </div>
      <footer className="workspace-editor-actions">
        <button type="button" className="secondary" onClick={() => void runPreview()} disabled={preview?.status === "loading"}>Обновить предпросмотр</button>
        <div><button type="button" className="text-button" onClick={props.onCancel}>Отмена</button>
        <button type="button" onClick={apply}>Применить</button></div>
      </footer>
    </section>
  );
}

function normalizeWidgetDraft(widget: WidgetSpec, fields: readonly FieldProfile[]): WidgetSpec {
  if (widget.kind !== "aggregation") {
    const normalized = normalizeMessageTableColumns(widget);
    return normalized.columns.length || normalized.showMessageInNewRow ? normalized : { ...normalized, columns: ["_time"] };
  }
  return {
    ...widget,
    data: {
      ...widget.data,
      rowLimit: widget.data.groupings.some((group) => group.kind === "time") ? null : widget.data.rowLimit,
      metrics: widget.data.metrics.map((metric) => normalizeMetric(metric, fields)),
    },
  };
}

export function normalizeMetric(
  metric: MetricSpec,
  _fields: readonly FieldProfile[],
): MetricSpec {
  if (metric.aggregator === "count") return { ...metric, fieldName: null, percentile: null };
  return { ...metric, ...(metric.aggregator === "percentile" ? { excludeEmpty: metric.excludeEmpty ?? true } : {}), percentile: metric.aggregator === "percentile" ? metric.percentile ?? .95 : null };

}

function compatibleMetricFields(aggregator: AggregatorKind, fields: readonly FieldProfile[]) {
  return fields.filter((field) => field.allowedAggregators.includes(aggregator));
}

interface AggregationFieldsProps {
  readonly draft: Extract<WidgetSpec, { kind: "aggregation" }>;
  readonly fields: readonly FieldProfile[];
  readonly onChange: (widget: Extract<WidgetSpec, { kind: "aggregation" }>) => void;
}

function AggregationFields({ draft, fields, onChange }: AggregationFieldsProps) {
  const aggregators = Object.entries(aggregatorLabels);
  const hasTime = draft.data.groupings.some((group) => group.kind === "time");
  const sortTargets = [
    ...draft.data.groupings.map((grouping) => ({ id: grouping.id, label: `Группировка: ${grouping.fieldName}` })),
    ...draft.data.metrics.map((metric, index) => ({ id: metric.id, label: `Метрика ${index + 1}: ${aggregatorLabels[metric.aggregator]}` })),
  ];

  function updateData(patch: Partial<typeof draft.data>) {
    const data = { ...draft.data, ...patch };
    const targets = new Set([...data.groupings, ...data.metrics].map((item) => item.id));
    const nextHasTime = data.groupings.some((group) => group.kind === "time");
    const rowLimit = !data.groupings.length || nextHasTime ? null : data.rowLimit ?? 50;
    onChange({ ...draft, data: { ...data, rowLimit, sort: data.sort.filter((item) => targets.has(item.targetId)) } });
  }

  return (
    <>
      <fieldset className="editor-section visualization-selector"><legend>Визуализация</legend><div role="group" aria-label="Визуализация">
        {visualizations.map((item) => <button type="button" key={item.kind} className={draft.visualization.kind === item.kind ? "selected" : ""} aria-pressed={draft.visualization.kind === item.kind} disabled={item.kind === "single_number" && draft.data.groupings.length > 0} onClick={() => onChange({ ...draft, visualization: { ...draft.visualization, kind: item.kind } })}>{item.label}</button>)}
      </div>
      <label><span>Единица измерения</span><input value={draft.visualization.unit ?? ""} onChange={(event) => onChange({ ...draft, visualization: { ...draft.visualization, unit: event.target.value || null } })} placeholder="Например, мс или запросов/с" /></label>
      {draft.visualization.kind === "data_table" && <label className="workspace-check"><input type="checkbox" checked={draft.visualization.hideRepeatedGroupings ?? true} onChange={(event) => onChange({ ...draft, visualization: { ...draft.visualization, hideRepeatedGroupings: event.target.checked } })} />Скрывать повторяющиеся значения группировок</label>}
      </fieldset>
      <AggregationGroupings groupings={draft.data.groupings} fields={fields} singleNumber={draft.visualization.kind === "single_number"} onChange={(groupings) => updateData({ groupings })} />
      <fieldset className="editor-section"><legend>Метрики</legend>
        {draft.data.metrics.map((metric, index) => <div className="metric-row" key={metric.id}>
          <label><select aria-label={`Агрегатор ${index + 1}`} value={metric.aggregator} onChange={(event) => {
            const aggregator = event.target.value as AggregatorKind;
            const compatible = compatibleMetricFields(aggregator, fields);
            const fieldName = aggregator === "count" ? null : compatible.find((field) => field.fieldName === metric.fieldName)?.fieldName ?? null;
            updateData({ metrics: draft.data.metrics.map((item) => item.id === metric.id ? { ...item, aggregator, fieldName, excludeEmpty: item.excludeEmpty ?? true, percentile: aggregator === "percentile" ? item.percentile ?? 0.95 : null } : item) });
          }}>
            {aggregators.map(([kind, label]) => <option key={kind} value={kind}>{label}</option>)}
          </select></label>
          {metric.aggregator !== "count" && <label><select aria-label={`Поле метрики ${index + 1}`} value={metric.fieldName ?? ""} onChange={(event) => updateData({ metrics: draft.data.metrics.map((item) => item.id === metric.id ? { ...item, fieldName: event.target.value || null } : item) })}>
            <option value="">Выберите поле</option>
            {compatibleMetricFields(metric.aggregator, fields).map((field) => <option key={field.fieldName} value={field.fieldName}>{field.displayName}</option>)}
          </select></label>}
          {metric.aggregator === "percentile" && <label className="workspace-check" title="Не учитывать события, в которых поле отсутствует или пустое. Непустые значения не фильтруются"><input type="checkbox" checked={metric.excludeEmpty ?? true} onChange={(event) => updateData({ metrics: draft.data.metrics.map((item) => item.id === metric.id ? { ...item, excludeEmpty: event.target.checked } : item) })} />Исключать пустые значения</label>}
          {metric.aggregator === "count" && <div className="metric-count-scope"><p>Все события</p></div>}
          {metric.aggregator === "percentile" && <PercentileInput index={index} value={metric.percentile ?? 0.95} onChange={(percentile) => updateData({ metrics: draft.data.metrics.map((item) => item.id === metric.id ? { ...item, percentile } : item) })} />}
          <label className="metric-column-name"><span>Имя метрики</span><input aria-label={`Имя метрики ${index + 1}`} value={metric.displayName ?? ""} placeholder="Автоматически" onChange={(event) => updateData({ metrics: draft.data.metrics.map((item) => item.id === metric.id ? { ...item, displayName: event.target.value || null } : item) })} /></label>
          <button type="button" className="icon-button editor-remove" aria-label={`Удалить метрику ${index + 1}`} title="Удалить метрику" disabled={draft.data.metrics.length === 1} onClick={() => updateData({ metrics: draft.data.metrics.filter((item) => item.id !== metric.id) })}><Icon name="trash" /></button>
        </div>)}
        <button type="button" className="secondary" disabled={draft.data.metrics.length >= AGGREGATION_METRIC_LIMIT} onClick={() => updateData({ metrics: [...draft.data.metrics, { id: `metric-${createIdentifier()}`, aggregator: "count", fieldName: null, percentile: null, displayName: null }] })}>Добавить метрику</button>
      </fieldset>
      <fieldset className="editor-section editor-query-controls"><legend>{hasTime ? "Сортировка" : "Сортировка и лимит"}</legend><div className="workspace-editor-row">
        <label><select aria-label="Сортировка" value={draft.data.sort[0]?.targetId ?? ""} onChange={(event) => updateData({ sort: event.target.value ? [{ targetId: event.target.value, direction: draft.data.sort[0]?.direction ?? "descending" }] : [] })}><option value="">Без сортировки</option>{sortTargets.map((target) => <option key={target.id} value={target.id}>{target.label}</option>)}</select></label>
        <label><select aria-label="Направление" disabled={!draft.data.sort.length} value={draft.data.sort[0]?.direction ?? "descending"} onChange={(event) => updateData({ sort: draft.data.sort.length ? [{ ...draft.data.sort[0], direction: event.target.value as "ascending" | "descending" }] : [] })}><option value="descending">По убыванию</option><option value="ascending">По возрастанию</option></select></label>
        {!hasTime && <label className="row-limit"><span>Количество строк</span><input aria-label="Лимит строк" type="number" min="1" step="1" value={draft.data.rowLimit ?? (draft.data.groupings.length ? 50 : 1)} onChange={(event) => updateData({ rowLimit: Number(event.target.value) })} /></label>}
      </div></fieldset>
    </>
  );
}

function PercentileInput({ index, value, onChange }: {
  readonly index: number;
  readonly value: number;
  readonly onChange: (value: number) => void;
}) {
  const percent = Number.isFinite(value) ? Number((value * 100).toPrecision(12)) : "";
  return <div className="percentile-control">
    <div className="interval-selector" role="group" aria-label={`Быстрый процентиль ${index + 1}`}>
      {[50, 90, 95, 99].map((preset) => <button type="button" key={preset} aria-pressed={percent === preset} className={percent === preset ? "selected" : ""} onClick={() => onChange(preset / 100)}>P{preset}</button>)}
    </div>
    <label><input aria-label={`Процентиль ${index + 1}`} title="Процентиль, %" type="number" min="0" max="100" step="any" value={percent} onChange={(event) => onChange(event.target.value === "" ? Number.NaN : Number((Number(event.target.value) / 100).toPrecision(15)))} /></label>
    <small>Больше 0 и меньше 100, например 99.9</small>
  </div>;
}

export function describePipeline(baseQuery: string, widget: Extract<WidgetSpec, { kind: "aggregation" }>, maxGroups?: number) {
  const aliases = new Map<string, string>();
  const groupFields = new Set(widget.data.groupings.map((group) => group.fieldName));
  let aliasIndex = 0;
  const metrics = widget.data.metrics.map((metric) => {
    while (groupFields.has(`metric_${aliasIndex}`)) aliasIndex += 1;
    const alias = `metric_${aliasIndex++}`;
    aliases.set(metric.id, alias);
    const field = metric.fieldName ? JSON.stringify(metric.fieldName) : "";
    if (metric.aggregator === "count") return `count(${field}) as ${alias}`;
    if (metric.aggregator === "percentile") return `quantile(${metric.percentile}, ${field}) ${metric.excludeEmpty === false ? "" : `if (${field}:*) `}as ${alias}`;
    const name = metric.aggregator === "cardinality" ? "count_uniq" : metric.aggregator;
    return `${name}(${field}) as ${alias}`;
  }).join(", ");
  const groupingNames = new Map(widget.data.groupings.map((grouping) => [grouping.id, JSON.stringify(grouping.fieldName)]));
  const groups = widget.data.groupings.map((grouping) => grouping.kind === "time" ? `_time:${grouping.interval}` : JSON.stringify(grouping.fieldName)).join(", ");
  const filter = widget.query.filterClause.trim() ? `(${baseQuery.trim()}) AND (${widget.query.filterClause.trim()})` : baseQuery.trim();
  const sort = widget.data.sort.map((item) => `${groupingNames.get(item.targetId) ?? aliases.get(item.targetId) ?? item.targetId} ${item.direction === "descending" ? "desc" : "asc"}`).join(", ");
  const defaultTimeSort = !sort && widget.data.groupings.some((group) => group.kind === "time") ? `${JSON.stringify("_time")} asc` : "";
  const ordering = sort || defaultTimeSort;
  const fetchLimit = widget.data.groupings.length ? (maxGroups ?? 2000) + 1 : 2;
  const limit = `${ordering ? "" : " |"} limit ${fetchLimit}`;
  return `${filter} | stats${groups ? ` by (${groups})` : ""} ${metrics}${ordering ? ` | sort by (${ordering})` : ""}${limit}`;
}

export function moveColumn(columns: readonly string[], index: number, direction: -1 | 1) {
  const result = [...columns];
  const target = index + direction;
  if (target < 0 || target >= result.length) return result;
  [result[index], result[target]] = [result[target], result[index]];
  return result;
}

function assertCompleteMetrics(widget: WidgetSpec) {
  if (widget.kind === "aggregation" && widget.data.metrics.some((metric) => metric.aggregator !== "count" && !metric.fieldName)) {
    throw new Error("Выберите поле для каждой метрики или функцию «Количество».");
  }
}

export function aggregationTitle(widget: Extract<WidgetSpec, { kind: "aggregation" }>, fields: readonly FieldProfile[]) {
  return widget.data.metrics.map((metric) => {
    const label = metric.aggregator === "percentile" ? `P${Number(((metric.percentile ?? .95) * 100).toPrecision(12))}` : aggregatorLabels[metric.aggregator];
    const field = fields.find((item) => item.fieldName === metric.fieldName)?.displayName ?? metric.fieldName;
    return field ? `${label} · ${field}` : metric.aggregator === "count" ? "Количество сообщений" : label;
  }).join(" / ");
}
