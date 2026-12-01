import { useEffect, useRef, useState, type MouseEvent } from "react";

import type { AbsoluteRangeDraft, RelativeRangeDraft } from "./timeRange";
import {
  createAbsoluteRange,
  relativeDraftFromRange,
  relativeRangeFromDraft,
  validateAbsoluteDraft,
  type RelativeTimeUnit,
} from "./timeRange";
import type { SearchUiState } from "./urlState";
import { Icon } from "../../shared/ui/Icon";
import { toZonedInput } from "../../shared/timezone";
import { useTimezone } from "../../shared/timezoneContext";
import "./timeRangePicker.css";

type TimeRange = SearchUiState["timeRange"];
type PickerTab = "relative" | "absolute";
type AbsoluteField = "start" | "end";
type ClockPart = "hours" | "minutes" | "seconds";

const relativePresets = [
  { label: "5 минут", compactLabel: "5 мин", value: "5m", fromValue: "5", fromUnit: "m" },
  { label: "15 минут", compactLabel: "15 мин", value: "15m", fromValue: "15", fromUnit: "m" },
  { label: "30 минут", compactLabel: "30 мин", value: "30m", fromValue: "30", fromUnit: "m" },
  { label: "1 час", compactLabel: "1 ч", value: "1h", fromValue: "1", fromUnit: "h" },
  { label: "2 часа", compactLabel: "2 ч", value: "2h", fromValue: "2", fromUnit: "h" },
  { label: "6 часов", compactLabel: "6 ч", value: "6h", fromValue: "6", fromUnit: "h" },
  { label: "8 часов", compactLabel: "8 ч", value: "8h", fromValue: "8", fromUnit: "h" },
  { label: "1 день", compactLabel: "1 дн", value: "24h", fromValue: "24", fromUnit: "h" },
  { label: "2 дня", compactLabel: "2 дн", value: "48h", fromValue: "48", fromUnit: "h" },
  { label: "5 дней", compactLabel: "5 дн", value: "120h", fromValue: "120", fromUnit: "h" },
  { label: "7 дней", compactLabel: "7 дн", value: "168h", fromValue: "168", fromUnit: "h" },
  { label: "14 дней", compactLabel: "14 дн", value: "336h", fromValue: "336", fromUnit: "h" },
  { label: "30 дней", compactLabel: "30 дн", value: "720h", fromValue: "720", fromUnit: "h" },
] as const;

interface TimeRangePickerProps {
  readonly range: TimeRange;
  readonly absoluteDraft: AbsoluteRangeDraft;
  readonly onApply: (range: TimeRange) => void;
  readonly disabled?: boolean;
}

export function TimeRangePicker({ range, absoluteDraft, onApply, disabled }: TimeRangePickerProps) {
  const [open, setOpen] = useState(false);
  const returnFocus = useRef<HTMLButtonElement | null>(null);
  const zone = useTimezone();

  useEffect(() => {
    if (!open) returnFocus.current?.focus();
  }, [open]);

  function openDialog(event: MouseEvent<HTMLButtonElement>) {
    returnFocus.current = event.currentTarget;
    setOpen(true);
  }

  function applyQuickPreset(value: string) {
    const preset = relativePresets.find((item) => item.value === value);
    if (!preset) return;
    onApply({ type: "relative", from: preset.value, until: "now" });
  }

  return (
    <>
      <div className="time-range-control">
        <button
          type="button"
          className="time-range-clock"
          aria-label="Уточнить диапазон времени"
          aria-haspopup="dialog"
          aria-expanded={open}
          disabled={disabled}
          onClick={openDialog}
        >
          <Icon name="clock" size={15} />
        </button>
        <div className="time-range-quick">
          <select
            className="time-range-quick-select"
            aria-label="Быстрый выбор диапазона"
            value=""
            disabled={disabled}
            onChange={(event) => applyQuickPreset(event.target.value)}
          >
            <option value="" hidden>Быстрый выбор</option>
            {relativePresets.map((preset) => <option key={preset.value} value={preset.value}>{preset.label}</option>)}
          </select>
          <Icon name="chevron" size={13} />
        </div>
        <button
          type="button"
          className="time-range-summary"
          aria-label="Диапазон времени"
          aria-haspopup="dialog"
          aria-expanded={open}
          disabled={disabled}
          title={formatTimeRangeSummary(range, zone)}
          onClick={openDialog}
        >
          <span>{formatTimeRangeSummary(range, zone)}</span>
        </button>
      </div>
      {open && !disabled && <TimeRangeDialog
        range={range}
        absoluteDraft={absoluteDraft}
        zone={zone}
        onApply={(next) => {
          onApply(next);
          setOpen(false);
        }}
        onClose={() => setOpen(false)}
      />}
    </>
  );
}

interface TimeRangeDialogProps {
  readonly range: TimeRange;
  readonly absoluteDraft: AbsoluteRangeDraft;
  readonly zone: string;
  readonly onApply: (range: TimeRange) => void;
  readonly onClose: () => void;
}

function TimeRangeDialog({ range, absoluteDraft, zone, onApply, onClose }: TimeRangeDialogProps) {
  const dialog = useRef<HTMLDialogElement | null>(null);
  const [tab, setTab] = useState<PickerTab>(range.type === "absolute" ? "absolute" : "relative");
  const [relativeDraft, setRelativeDraft] = useState<RelativeRangeDraft>(() => relativeDraftFromRange(range));
  const [absolute, setAbsolute] = useState<AbsoluteRangeDraft>(() => {
    if (range.type === "absolute") return absoluteDraft;
    return createAbsoluteRange(new Date(), zone).draft;
  });
  const [error, setError] = useState<string | null>(null);
  const currentCivilDate = toZonedInput(new Date().toISOString(), zone).slice(0, 10);
  const [startMonth, setStartMonth] = useState(() => monthFromDate(datePart(absolute.start) || currentCivilDate));
  const [endMonth, setEndMonth] = useState(() => monthFromDate(datePart(absolute.end) || currentCivilDate));

  useEffect(() => {
    const node = dialog.current;
    if (!node) return undefined;
    if (typeof node.showModal === "function") node.showModal();
    else node.setAttribute("open", "");
    return () => {
      if (node.open && typeof node.close === "function") node.close();
    };
  }, []);

  function selectTab(next: PickerTab) {
    setTab(next);
    setError(null);
  }

  function apply() {
    if (tab === "relative") {
      const validation = relativeRangeFromDraft(relativeDraft);
      if (!validation.range) {
        setError(validation.error);
        return;
      }
      onApply(validation.range);
      return;
    }
    const validation = validateAbsoluteDraft(absolute, zone);
    if (!validation.range) {
      setError(validation.error);
      return;
    }
    onApply(validation.range);
  }

  return (
    <dialog
      ref={dialog}
      className="time-range-dialog"
      aria-label="Диапазон времени"
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <form method="dialog" onSubmit={(event) => { event.preventDefault(); apply(); }}>
        <div className="time-range-dialog-header">
          <h2>Выбор диапазона времени</h2>
          <button type="button" className="panel-close" aria-label="Закрыть диапазон времени" onClick={onClose}>
            <Icon name="close" />
          </button>
        </div>
        <div className="time-range-tabs" role="tablist" aria-label="Тип диапазона">
          <button type="button" role="tab" aria-selected={tab === "relative"} className={tab === "relative" ? "active" : ""} onClick={() => selectTab("relative")}>
            Relative
          </button>
          <button type="button" role="tab" aria-selected={tab === "absolute"} className={tab === "absolute" ? "active" : ""} onClick={() => selectTab("absolute")}>
            Absolute
          </button>
        </div>
        {tab === "relative" ? (
          <RelativePane draft={relativeDraft} setDraft={setRelativeDraft} />
        ) : (
          <AbsolutePane
            draft={absolute}
            zone={zone}
            startMonth={startMonth}
            endMonth={endMonth}
            onStartMonthChange={setStartMonth}
            onEndMonthChange={setEndMonth}
            setDraft={setAbsolute}
          />
        )}
        <p className="time-range-timezone">Часовые пояса: <strong>{zone}</strong></p>
        {error && <p className="validation-error" role="alert">{error}</p>}
        <div className="time-range-dialog-footer">
          <button type="button" className="secondary" onClick={onClose}>Отмена</button>
          <button type="submit" className="primary">Обновить диапазон</button>
        </div>
      </form>
    </dialog>
  );
}

function RelativePane({ draft, setDraft }: {
  readonly draft: RelativeRangeDraft;
  readonly setDraft: (draft: RelativeRangeDraft) => void;
}) {
  return (
    <section className="time-range-pane" aria-label="Relative диапазон">
      <div className="time-range-presets" aria-label="Быстрые диапазоны">
        {relativePresets.map(({ label, compactLabel, value, fromValue, fromUnit }) => (
          <button key={value} type="button" className="time-range-preset" aria-label={label} title={label} onClick={() => setDraft({
            ...draft,
            fromValue,
            fromUnit,
            untilValue: "0",
            untilUnit: "s",
            untilNow: true,
          })}>{compactLabel}</button>
        ))}
      </div>
      <div className="relative-range-editor">
        <RelativeBoundary
          label="From"
          value={draft.fromValue}
          unit={draft.fromUnit}
          min={1}
          onValueChange={(fromValue) => setDraft({ ...draft, fromValue })}
          onUnitChange={(fromUnit) => setDraft({ ...draft, fromUnit })}
        />
        <span className="relative-ago" aria-hidden="true">ago →</span>
        <RelativeBoundary
          label="Until"
          value={draft.untilValue}
          unit={draft.untilUnit}
          min={0}
          onValueChange={(untilValue) => setDraft({ ...draft, untilValue, untilNow: false })}
          onUnitChange={(untilUnit) => setDraft({ ...draft, untilUnit, untilNow: false })}
        />
      </div>
      <p className="time-range-hint">Интервал задаётся относительно момента выполнения запроса и поддерживает секунды.</p>
    </section>
  );
}

function RelativeBoundary({ label, value, unit, min, onValueChange, onUnitChange }: {
  readonly label: string;
  readonly value: string;
  readonly unit: RelativeTimeUnit;
  readonly min: number;
  readonly onValueChange: (value: string) => void;
  readonly onUnitChange: (unit: RelativeTimeUnit) => void;
}) {
  return (
    <label className="relative-boundary">
      <span>{label}:</span>
      <span className="relative-boundary-controls">
        <input aria-label={`${label} значение`} type="number" min={min} step="1" value={value} onChange={(event) => onValueChange(event.target.value)} />
        <select aria-label={`${label} единица`} value={unit} onChange={(event) => onUnitChange(event.target.value as RelativeTimeUnit)}>
          <option value="s">Seconds</option>
          <option value="m">Minutes</option>
          <option value="h">Hours</option>
        </select>
      </span>
    </label>
  );
}

function AbsolutePane({ draft, zone, startMonth, endMonth, onStartMonthChange, onEndMonthChange, setDraft }: {
  readonly draft: AbsoluteRangeDraft;
  readonly zone: string;
  readonly startMonth: string;
  readonly endMonth: string;
  readonly onStartMonthChange: (month: string) => void;
  readonly onEndMonthChange: (month: string) => void;
  readonly setDraft: (draft: AbsoluteRangeDraft) => void;
}) {
  function setDate(field: AbsoluteField, date: string) {
    if (field === "end" && date < datePart(draft.start)) return;
    const next = { ...draft, [field]: replaceDate(draft[field], date) };
    if (field === "start" && date > datePart(draft.end)) {
      next.end = replaceDate(draft.end, date);
      onEndMonthChange(monthFromDate(date));
    }
    setDraft(next);
  }

  function setClock(field: AbsoluteField, part: ClockPart, value: string) {
    setDraft({ ...draft, [field]: replaceClock(draft[field], part, value) });
  }

  return (
    <section className="time-range-pane absolute-pane" aria-label="Absolute диапазон">
      <div className="calendar-pair">
        <Calendar
          label="Начало интервала"
          value={datePart(draft.start)}
          month={startMonth}
          onMonthChange={onStartMonthChange}
          onDateChange={(date) => setDate("start", date)}
        />
        <span className="calendar-arrow" aria-hidden="true">→</span>
        <Calendar
          label="Конец интервала"
          value={datePart(draft.end)}
          month={endMonth}
          minimum={datePart(draft.start)}
          onMonthChange={onEndMonthChange}
          onDateChange={(date) => setDate("end", date)}
        />
      </div>
      <div className="absolute-clock-pair">
        <ClockEditor label="Начало" value={draft.start} onChange={(part, value) => setClock("start", part, value)} />
        <ClockEditor label="Конец" value={draft.end} onChange={(part, value) => setClock("end", part, value)} />
      </div>
      <div className="absolute-zone-note">Время календаря и полей интерпретируется в зоне {zone}.</div>
    </section>
  );
}

function Calendar({ label, value, month, minimum, onMonthChange, onDateChange }: {
  readonly label: string;
  readonly value: string;
  readonly month: string;
  readonly minimum?: string;
  readonly onMonthChange: (month: string) => void;
  readonly onDateChange: (date: string) => void;
}) {
  const days = monthDays(month);
  return (
    <section className="calendar" aria-label={label}>
      <div className="calendar-heading">
        <strong>{label}</strong>
        <span>{monthLabel(month)}</span>
        <div>
          <button type="button" aria-label={`${label}: предыдущий месяц`} onClick={() => onMonthChange(shiftMonth(month, -1))}>‹</button>
          <button type="button" aria-label={`${label}: следующий месяц`} onClick={() => onMonthChange(shiftMonth(month, 1))}>›</button>
        </div>
      </div>
      <input className="calendar-date-input" type="date" aria-label={`${label}: дата`} value={value} onChange={(event) => {
        onMonthChange(monthFromDate(event.target.value));
        onDateChange(event.target.value);
      }} />
      <div className="calendar-weekdays" aria-hidden="true">{["Пн", "Вт", "Ср", "Чт", "Пт", "Сб", "Вс"].map((day) => <span key={day}>{day}</span>)}</div>
      <div className="calendar-grid">
        {days.map((day, index) => day ? <button
          key={day}
          type="button"
          className={day === value ? "selected" : ""}
          aria-label={`${label}: ${day}`}
          aria-pressed={day === value}
          disabled={Boolean(minimum && day < minimum)}
          onClick={() => onDateChange(day)}
        >{Number(day.slice(-2))}</button> : <span key={`empty-${index}`} aria-hidden="true" />)}
      </div>
    </section>
  );
}

function ClockEditor({ label, value, onChange }: {
  readonly label: string;
  readonly value: string;
  readonly onChange: (part: ClockPart, value: string) => void;
}) {
  return (
    <fieldset className="clock-editor">
      <legend>{label}</legend>
      {(["hours", "minutes", "seconds"] as const).map((part, index) => <label key={part}>
        <span>{index === 0 ? "HH" : index === 1 ? "mm" : "ss"}</span>
        <input aria-label={`${label} ${index === 0 ? "HH" : index === 1 ? "mm" : "ss"}`} type="number" min={0} max={index === 0 ? 23 : 59} step={1} value={clockPart(value, part)} onChange={(event) => onChange(part, event.target.value)} />
      </label>)}
    </fieldset>
  );
}

function formatTimeRangeSummary(range: TimeRange, zone: string): string {
  if (range.type === "relative") {
    const from = formatRelativeOffset(typeof range.from === "string" ? range.from : range.duration ?? "15m");
    const until = range.until === "now" || typeof range.until !== "string"
      ? "Сейчас"
      : formatRelativeOffset(range.until);
    return `От: ${from} · До: ${until}`;
  }
  return `От: ${formatAbsoluteSummary(range.start, zone)} · До: ${formatAbsoluteSummary(range.end, zone)}`;
}

function formatRelativeOffset(value: string): string {
  const match = /^(\d+)([smh])$/.exec(value);
  if (!match) return value;
  if (match[2] === "h") {
    const days = Number(match[1]) / 24;
    if (days > 0 && Number.isSafeInteger(days)) return `${days} ${formatDays(days)} назад`;
  }
  const unit = match[2] === "h" ? "ч" : match[2] === "m" ? "мин" : "с";
  return `${match[1]} ${unit} назад`;
}

function formatDays(value: number): string {
  const remainder = value % 100;
  if (remainder >= 11 && remainder <= 14) return "дней";
  if (value % 10 === 1) return "день";
  if (value % 10 >= 2 && value % 10 <= 4) return "дня";
  return "дней";
}

function formatAbsoluteSummary(value: string, zone: string): string {
  return toZonedInput(value, zone).replace("T", " ").slice(0, 19);
}

function datePart(value: string): string {
  return /^\d{4}-\d{2}-\d{2}/.test(value) ? value.slice(0, 10) : "";
}

function replaceDate(value: string, date: string): string {
  const time = value.match(/T(\d{2}:\d{2}:\d{2}(?:\.\d{3})?)/)?.[1] ?? "00:00:00.000";
  return `${date}T${time}`;
}

function clockPart(value: string, part: ClockPart): string {
  const match = value.match(/T(\d{2}):(\d{2}):(\d{2})/);
  if (!match) return "00";
  return match[part === "hours" ? 1 : part === "minutes" ? 2 : 3];
}

function replaceClock(value: string, part: ClockPart, next: string): string {
  const date = datePart(value) || "";
  const current = [clockPart(value, "hours"), clockPart(value, "minutes"), clockPart(value, "seconds")];
  current[part === "hours" ? 0 : part === "minutes" ? 1 : 2] = next === "" ? "" : next.padStart(2, "0");
  return `${date}T${current[0]}:${current[1]}:${current[2]}.000`;
}

function monthFromDate(value: string): string {
  return value.slice(0, 7) || "2026-01";
}

function shiftMonth(value: string, amount: number): string {
  const [year, month] = value.split("-").map(Number);
  const date = new Date(Date.UTC(year, month - 1 + amount, 1));
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, "0")}`;
}

function monthLabel(value: string): string {
  const [year, month] = value.split("-").map(Number);
  return new Intl.DateTimeFormat("ru-RU", { month: "long", year: "numeric", timeZone: "UTC" }).format(new Date(Date.UTC(year, month - 1, 1)));
}

function monthDays(value: string): Array<string | null> {
  const [year, month] = value.split("-").map(Number);
  const first = new Date(Date.UTC(year, month - 1, 1));
  const offset = (first.getUTCDay() + 6) % 7;
  const count = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return [...Array(offset).fill(null), ...Array.from({ length: count }, (_, index) => `${value}-${String(index + 1).padStart(2, "0")}`)];
}
