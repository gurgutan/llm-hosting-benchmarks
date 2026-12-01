import { useId, useState, type FormEvent, type ReactNode } from "react";

import { searchAdminApi, type SearchAdminSnapshot, type SearchLimits } from "./searchAdminApi";
import type { WriteSearchSettings } from "./SourceDetails";
import { SettingsError, SettingsFormActions } from "./SettingsUi";

type LimitKey = keyof SearchLimits;
type LimitField = { key: LimitKey; label: string; optional?: boolean; decimal?: boolean; zero?: boolean };
type Settings = NonNullable<SearchAdminSnapshot["settings"]>;
type Draft = Record<LimitKey, string>;

const limitGroups: { label: string; fields: LimitField[] }[] = [
  { label: "Время и диапазон", fields: [
    { key: "timeout_seconds", label: "Тайм-аут источника, с" },
    { key: "max_query_range_seconds", label: "Максимальный диапазон запроса, с" },
    { key: "search_deadline_seconds", label: "Предельное время поиска, с", decimal: true },
    { key: "count_deadline_seconds", label: "Предельное время подсчёта, с", decimal: true },
    { key: "aggregate_deadline_seconds", label: "Предельное время агрегации, с", decimal: true },
  ] },
  { label: "Объём результатов", fields: [
    { key: "max_page_offset", label: "Максимальное смещение страницы", zero: true },
    { key: "max_aggregation_buckets", label: "Максимум интервалов агрегации" },
    { key: "max_response_bytes", label: "Максимальный размер ответа, байт" },
    { key: "aggregate_max_series", label: "Максимум рядов агрегации" },
    { key: "aggregate_max_groups", label: "Максимум групп агрегации" },
  ] },
  { label: "Одновременные запросы", fields: [
    { key: "max_concurrent", label: "Одновременных запросов к источнику", optional: true },
    { key: "max_queued", label: "Запросов в очереди источника", optional: true },
    { key: "max_concurrent_aggregates", label: "Одновременных агрегаций", optional: true },
    { key: "heavy_aggregate_max_range_seconds", label: "Диапазон тяжёлой агрегации, с" },
    { key: "heavy_aggregate_max_concurrent", label: "Одновременных тяжёлых агрегаций" },
    { key: "heavy_aggregate_max_queued", label: "Тяжёлых агрегаций в очереди" },
  ] },
];

const fields = limitGroups.flatMap((group) => group.fields);
const queueFields: LimitKey[] = ["max_concurrent", "max_queued"];

function asDraft(limits: SearchLimits): Draft {
  return Object.fromEntries(fields.map(({ key }) => [key, String(limits[key] ?? "")])) as Draft;
}

function sameValue(left: string, right: string) {
  return left === right || (left !== "" && right !== "" && Number(left) === Number(right));
}

function readableValue(key: LimitKey, raw: string) {
  const value = Number(raw);
  if (!Number.isFinite(value) || value <= 0) return "";
  if (key === "max_response_bytes") {
    if (value >= 1024 ** 2 && value % (1024 ** 2) === 0) return `${value / (1024 ** 2)} МиБ`;
    if (value >= 1024 && value % 1024 === 0) return `${value / 1024} КиБ`;
  }
  if (key.endsWith("_seconds")) {
    const units = [{ length: 86400, unit: "day" }, { length: 3600, unit: "hour" }, { length: 60, unit: "minute" }];
    const match = units.find(({ length }) => value >= length && value % length === 0);
    if (match) return new Intl.NumberFormat("ru-RU", { style: "unit", unit: match.unit, unitDisplay: "long" }).format(value / match.length);
  }
  return "";
}

export function SearchSettingsForm({ settings, busy, blocked, conflict, mutate, onReview, feedback }: {
  settings: Settings;
  busy: boolean;
  blocked: boolean;
  conflict: boolean;
  mutate: WriteSearchSettings;
  onReview: () => void;
  feedback: ReactNode;
}) {
  const [base, setBase] = useState(settings);
  const [values, setValues] = useState(() => asDraft(settings.values));
  const [latest, setLatest] = useState<Settings | null>(null);
  const [comparing, setComparing] = useState(false);
  const [comparisonError, setComparisonError] = useState("");
  const [invalid, setInvalid] = useState<{ keys: LimitKey[]; message: string } | null>(null);
  const [reviewed, setReviewed] = useState(false);
  const prefix = useId();
  const baseValues = asDraft(base.values);
  const latestValues = latest && asDraft(latest.values);

  async function compare() {
    setComparing(true);
    setComparisonError("");
    try {
      const current = (await searchAdminApi.get()).settings;
      if (!current) throw new Error("Параметры недоступны.");
      setLatest(current);
    } catch {
      setComparisonError("Не удалось загрузить актуальные параметры. Черновик сохранён.");
    } finally {
      setComparing(false);
    }
  }

  function review() {
    if (!latest || !latestValues) return;
    const merged = { ...latestValues };
    for (const { key } of fields) {
      if (!sameValue(values[key], baseValues[key])) merged[key] = values[key];
    }
    setValues(merged);
    setBase(latest);
    setLatest(null);
    setReviewed(true);
    onReview();
  }

  function reject(keys: LimitKey[], message: string) {
    setInvalid({ keys, message });
    document.getElementById(`${prefix}-${keys[0]}`)?.focus();
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || blocked || conflict) return;
    if ((values.max_concurrent === "") !== (values.max_queued === "")) {
      reject(queueFields, "Лимит одновременных запросов и размер очереди источника задаются вместе или оба остаются пустыми.");
      return;
    }
    const parsed = {} as Record<LimitKey, number | null>;
    for (const { key, label, optional, zero, decimal } of fields) {
      const raw = values[key];
      const value = raw === "" && optional ? null : Number(raw);
      if (value !== null && (raw === "" || !Number.isFinite(value) || (zero ? value < 0 : value <= 0) || (!decimal && !Number.isInteger(value)))) {
        reject([key], `Проверьте поле «${label}».`);
        return;
      }
      parsed[key] = value;
    }
    setInvalid(null);
    setReviewed(false);
    void mutate({ entity: "settings", operation: "update", revision: base.revision, payload: parsed }, () => {});
  }

  return <div className="search-settings-shell">
    <header className="settings-section-heading"><div>
      <h2>Параметры поиска и лимиты</h2>
      <p>Параметры вступают в силу после сохранения. Версия настроек: {base.revision}.</p>
    </div></header>
    {feedback}
    {reviewed && <p className="settings-feedback" role="status">Черновик перенесён на версию {base.revision}. Проверьте его и сохраните параметры.</p>}
    {conflict && <SettingsError>
      <p>Параметры изменились в другом сеансе. Черновик сохранён.</p>
      <button className="settings-secondary" type="button" disabled={comparing} onClick={() => void compare()}>
        {comparing ? "Загрузка…" : "Загрузить актуальные параметры"}
      </button>
    </SettingsError>}
    {conflict && comparisonError && <p className="settings-feedback" role="alert">{comparisonError}</p>}
    {conflict && latest && latestValues && <section className="search-settings-comparison">
      <h3>Сравнение с версией {latest.revision}</h3>
      <table>
        <caption>Поля, изменённые в черновике или на сервере</caption>
        <thead><tr><th scope="col">Поле</th><th scope="col">Актуально</th><th scope="col">Черновик</th></tr></thead>
        <tbody>{fields.filter(({ key }) => !sameValue(values[key], baseValues[key]) || !sameValue(latestValues[key], baseValues[key]))
          .map(({ key, label }) => {
            const overlap = !sameValue(latestValues[key], baseValues[key]) && !sameValue(values[key], baseValues[key])
              && !sameValue(values[key], latestValues[key]);
            return <tr key={key}><th scope="row">{label}{overlap && <small>Изменено в обеих версиях</small>}</th>
              <td>{latestValues[key] || "Без ограничения"}</td><td>{values[key] || "Без ограничения"}</td></tr>;
          })}</tbody>
      </table>
      <p className="settings-muted">Перенос применит ваши правки к актуальной версии. Поля, которые вы не меняли, сохранят актуальные значения.</p>
      <button className="settings-secondary" type="button" onClick={review}>Перенести правки на актуальную версию</button>
    </section>}
    <form className="search-admin-settings" onSubmit={submit}>
      <fieldset className="search-settings-controls" disabled={busy || blocked}>
        {limitGroups.map((group) => <fieldset className="search-settings-group" key={group.label}>
          <legend>{group.label}</legend>
          {group.fields[0].key === "max_concurrent" && <p id={`${prefix}-queue`} className="settings-muted">
            Лимит одновременных запросов и очередь источника задаются вместе.
          </p>}
          <div className="search-settings-grid">{group.fields.map((field) => {
            const id = `${prefix}-${field.key}`;
            const help = field.optional ? "Пусто — без ограничения" : readableValue(field.key, values[field.key]);
            const isInvalid = invalid?.keys.includes(field.key) ?? false;
            const description = [
              queueFields.includes(field.key) ? `${prefix}-queue` : "",
              help ? `${id}-hint` : "",
              isInvalid ? `${prefix}-error` : "",
            ].filter(Boolean).join(" ");
            return <div className="search-limit-field" key={field.key}>
              <label htmlFor={id}>{field.label}</label>
              <input id={id} type="number" min={field.zero || field.decimal ? 0 : 1} step={field.decimal ? "any" : 1}
                required={!field.optional} value={values[field.key]} aria-invalid={isInvalid || undefined}
                aria-describedby={description || undefined} onChange={(event) => {
                  setValues({ ...values, [field.key]: event.target.value });
                  if (isInvalid) setInvalid(null);
                }} />
              {help && <small id={`${id}-hint`}>{help}</small>}
            </div>;
          })}</div>
        </fieldset>)}
        {invalid && <p id={`${prefix}-error`} className="settings-feedback" role="alert">{invalid.message}</p>}
      </fieldset>
      <SettingsFormActions busy={busy} disabled={blocked || conflict} submit="Сохранить параметры" />
    </form>
  </div>;
}
