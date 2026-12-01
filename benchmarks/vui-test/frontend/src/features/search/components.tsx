import { OpenEventButton } from "../event/OpenEventButton";
import { Fragment, useEffect, useState } from "react";
import { formatTimestamp } from "../../shared/timezone";
import { useTimezone } from "../../shared/timezoneContext";

import type { ContextSnapshot, SearchSnapshot } from "../../shared/api/client";
import { ExpandedMessage } from "./ExpandedMessage";
import { exactFieldQuery } from "./drilldown";
import { eventWindow } from "./tableTransfer";
import { ResizableTable, type ResizableTableColumn } from "../../shared/ui/ResizableTable";

export function HitsChart({ snapshot }: { snapshot: SearchSnapshot }) {
  const timezone = useTimezone();
  const maximum = Math.max(1, ...snapshot.hits.values);
  const intervalCount = snapshot.hits.values.length;
  return (
    <section className="card chart-card">
      <h2>События во времени</h2>
      <p className="sr-only">
        Гистограмма: {formatEventCount(snapshot.hits.total)}, {formatIntervalCount(intervalCount)}
      </p>
      <svg role="img" aria-label="Гистограмма событий" viewBox="0 0 600 160">
        {snapshot.hits.values.map((value, index) => {
          const width = 580 / Math.max(snapshot.hits.values.length, 1);
          const height = (value / maximum) * 120;
          return (
            <rect
              key={`${snapshot.hits.timestamps[index]}-${index}`}
              x={10 + index * width}
              y={140 - height}
              width={Math.max(2, width - 2)}
              height={height}
              rx={2}
            >
              <title>{`${formatTimestamp(snapshot.hits.timestamps[index], timezone)}: ${formatEventCount(value)}`}</title>
            </rect>
          );
        })}
      </svg>
      {intervalCount > 0 && (
        <div className="chart-axis" aria-hidden="true">
          <time>{formatTimestamp(snapshot.hits.timestamps[0], timezone)}</time>
          <time>{formatTimestamp(snapshot.hits.timestamps.at(-1), timezone)}</time>
        </div>
      )}
    </section>
  );
}

interface LogTableProps {
  logs: SearchSnapshot["logs"];
  previewOnly?: boolean;
  selectedFields: string[];
  showMessageInNewRow?: boolean;
  sortField?: string;
  sortDirection?: "ascending" | "descending";
  columnLabels?: Readonly<Record<string, string>>;
  formatField?: (field: string, value: unknown) => string;
  onContext: (event: Record<string, unknown>) => Promise<void>;
  onShare: (event: Record<string, unknown>) => void;
  onDrilldown?: (field: string, value: unknown) => void;
  onAppendFilter?: (field: string, value: unknown, exclude: boolean) => void;
  onEventExpand?: () => void;
  refreshSeconds?: number;
  columnWidths?: Readonly<Record<string, number>>;
  onColumnWidthsChange?: (widths: Readonly<Record<string, number>>) => void;
  contextLoading: boolean;
}

export function LogTable({
  logs,
  previewOnly = false,
  selectedFields,
  showMessageInNewRow = true,
  sortField,
  sortDirection = "descending",
  columnLabels = {},
  formatField = (_field, value) => formatValue(value),
  onContext,
  onShare,
  contextLoading,
  onDrilldown,
  onAppendFilter,
  onEventExpand,
  refreshSeconds,
  columnWidths,
  onColumnWidthsChange,
}: LogTableProps) {
  const timezone = useTimezone();
  const orderedLogs = sortField ? [...logs].sort((left, right) => compareValues(left[sortField], right[sortField], sortDirection)) : logs;
  const columns = [...new Set(selectedFields)];
  const tableColumns: readonly ResizableTableColumn[] = [
    ...columns.map((field) => ({ id: field, label: field === "_time" ? "timestamp" : columnLabels[field] ?? field, width: field === "_time" ? 190 : 160, minWidth: field === "_time" ? 145 : field === "_msg" ? 160 : 88 })),

  ];
  const [expanded, setExpanded] = useState<number | null>(null);
  useEffect(() => {
    if (refreshSeconds && refreshSeconds > 0) setExpanded(null);
  }, [refreshSeconds]);
  function toggleExpanded(index: number) {
    if (expanded === index) {
      setExpanded(null);
      return;
    }
    onEventExpand?.();
    setExpanded(index);
  }
  return (
    <section className="card logs-card">
      <h2>Логи</h2>
      <div className="table-wrap">
        <ResizableTable ariaLabel="Логи" columns={tableColumns} widths={onColumnWidthsChange ? columnWidths ?? {} : columnWidths} onWidthsChange={onColumnWidthsChange}>{orderedLogs.map((event, index) => (
            <Fragment key={`${String(event._time)}-${index}`}>
                <tr className="message-values">
                  {columns.map((field) => {
                    const value = field === "_time" ? formatTimestamp(event[field], timezone) : formatField(field, event[field]);
                    return <td key={field} className={field === "_time" ? "time-cell" : undefined}><MessageToggle value={value} expanded={expanded === index} truncate onToggle={() => toggleExpanded(index)} /></td>;
                  })}
                </tr>
                {showMessageInNewRow && <tr className="message-detail"><td colSpan={Math.max(1, columns.length)}><MessageToggle value={formatValue(event._msg)} expanded={expanded === index} onToggle={() => toggleExpanded(index)} /></td></tr>}
                {expanded === index && (
                  <tr className="event-details">
                    <td colSpan={Math.max(1, columns.length)}>
                      <div className="event-details-panel">
                        <div className="details-toolbar">
                          <strong>Все поля события</strong>
                          {!previewOnly && <div className="details-actions">
                            <button
                              type="button"
                              className="secondary"
                              disabled={!eventWindow(event._time)}
                              onClick={() => onShare(event)}
                            >
                              Контекст ±5 секунд в новой вкладке
                            </button>
                            <button
                              type="button"
                              className="secondary"
                              disabled={contextLoading}
                              onClick={() => void onContext(event)}
                            >
                              {contextLoading ? "Загрузка…" : "Показать контекст"}
                            </button>
                            <OpenEventButton event={event} />
                          </div>}
                        </div>
                        <EventFields event={event} index={index} onDrilldown={onDrilldown} onAppendFilter={onAppendFilter} />
                      </div>
                    </td>
                  </tr>
                )}
              </Fragment>
            ))}</ResizableTable>
      </div>
    </section>
  );
}

interface MessageToggleProps {
  readonly value: string;
  readonly expanded: boolean;
  readonly truncate?: boolean;
  readonly onToggle: () => void;
}

function MessageToggle({ value, expanded, truncate = false, onToggle }: MessageToggleProps) {
  return (
    <button type="button" className={`message-expand-button${truncate ? " field-value" : ""}`} aria-expanded={expanded}
      title={expanded ? "Свернуть сообщение" : "Раскрыть сообщение"} onClick={(event) => {
        if (event.detail > 0 && window.getSelection()?.toString()) return;
        onToggle();
      }}>
      {truncate ? <TableCellValue value={value} /> : value}
    </button>
  );
}

interface EventFieldsProps {
  readonly event: Record<string, unknown>;
  readonly index: number;
  readonly onDrilldown?: LogTableProps["onDrilldown"];
  readonly onAppendFilter?: LogTableProps["onAppendFilter"];
}

function EventFields({ event, index, onDrilldown, onAppendFilter }: EventFieldsProps) {
  const fields = Object.entries(event).sort(([left], [right]) => compareFieldNames(left, right));
  return (
    <dl className="event-fields" aria-label={`Поля события ${index + 1}`}>
      {fields.map(([field, value]) => (
        <div className="event-field" key={field}>
          <dt><span className="event-field-name">{field}</span>{onDrilldown && <button type="button" className="field-drilldown" aria-label={`Искать только ${field} в новой вкладке`}
            title={field === "_stream" ? "Для _stream нужен фильтр потока LogsQL" : exactFieldQuery(field, value) === null ? "Поиск доступен для строк, чисел и boolean" : value === "" ? "Искать пустое или отсутствующее значение в новой вкладке" : "Искать только это значение в новой вкладке"}
            disabled={exactFieldQuery(field, value) === null} onClick={() => onDrilldown(field, value)}>↗</button>}
            {onAppendFilter && <FieldFilterButtons field={field} value={value} onAppendFilter={onAppendFilter} />}
          </dt>
          <dd>
            <EventFieldValue field={field} value={value} />
          </dd>
        </div>
      ))}
    </dl>
  );
}

function FieldFilterButtons({ field, value, onAppendFilter }: {
  readonly field: string;
  readonly value: unknown;
  readonly onAppendFilter: NonNullable<LogTableProps["onAppendFilter"]>;
}) {
  const disabled = exactFieldQuery(field, value) === null;
  const reason = field === "_stream" ? "Для _stream нужен фильтр потока LogsQL"
    : disabled ? "Поиск доступен для строк, чисел и boolean" : null;
  return <>{[false, true].map((exclude) => {
    const label = exclude ? "Исключить из выборки" : "Добавить в выборку";
    const title = reason ? `${label}: ${reason}` : value === ""
      ? `${label}: пустое или отсутствующее значение` : label;
    return <button key={String(exclude)} type="button" className="field-drilldown"
      aria-label={`${label}: ${field}`} title={title} disabled={disabled}
      onClick={() => onAppendFilter(field, value, exclude)}>
      <span aria-hidden="true">{exclude ? "−" : "+"}</span>
    </button>;
  })}</>;
}

function EventFieldValue({ field, value }: { readonly field: string; readonly value: unknown }) {
  const timezone = useTimezone();
  if (field === "_msg" && typeof value === "string") return <ExpandedMessage value={value} />;
  const formatted = field === "_time" ? formatTimestamp(value, timezone) : formatDetailedValue(value);
  if (typeof value === "object" && value !== null) {
    return <pre className="event-field-json">{formatted}</pre>;
  }
  return <span className="event-field-value">{formatted}</span>;
}

function compareFieldNames(left: string, right: string) {
  const preferred = ["_time", "_msg"];
  const leftIndex = preferred.indexOf(left);
  const rightIndex = preferred.indexOf(right);
  if (leftIndex >= 0 || rightIndex >= 0) {
    return (leftIndex < 0 ? preferred.length : leftIndex) - (rightIndex < 0 ? preferred.length : rightIndex);
  }
  return left.localeCompare(right, "ru");
}

function TableCellValue({ value }: { readonly value: string }) {
  return <span className="table-cell-value" title={value}>{value}</span>;
}

function compareValues(left: unknown, right: unknown, direction: "ascending" | "descending") {
  const factor = direction === "ascending" ? 1 : -1;
  if (left === right) return 0;
  if (left === null || left === undefined) return factor;
  if (right === null || right === undefined) return -factor;
  const leftNumber = typeof left === "number" ? left : Number(left);
  const rightNumber = typeof right === "number" ? right : Number(right);
  if (Number.isFinite(leftNumber) && Number.isFinite(rightNumber)) return (leftNumber - rightNumber) * factor;
  return String(left).localeCompare(String(right), "ru") * factor;
}

export function ContextPanel({
  context,
  onClose,
}: {
  context: ContextSnapshot;
  onClose: () => void;
}) {
  const timezone = useTimezone();
  return (
    <aside className="card context-panel" aria-label="Контекст события">
      <div className="card-heading">
        <div>
          <p className="eyebrow">±5 секунд</p>
          <h2>Контекст события</h2>
        </div>
        <button type="button" className="text-button" onClick={onClose}>
          Закрыть
        </button>
      </div>
      <ol>
        {context.logs.map((event, index) => (
          <li key={`${String(event._time)}-${index}`}>
            <time>{formatTimestamp(event._time, timezone)}</time>
            <span>{formatValue(event._msg)}</span>
          </li>
        ))}
      </ol>
    </aside>
  );
}

export function formatEventCount(count: number) {
  if (count % 10 === 1 && count % 100 !== 11) return `${count} событие`;
  if ([2, 3, 4].includes(count % 10) && ![12, 13, 14].includes(count % 100)) {
    return `${count} события`;
  }
  return `${count} событий`;
}

function formatIntervalCount(count: number) {
  if (count % 10 === 1 && count % 100 !== 11) return `${count} интервал`;
  if ([2, 3, 4].includes(count % 10) && ![12, 13, 14].includes(count % 100)) {
    return `${count} интервала`;
  }
  return `${count} интервалов`;
}

function formatValue(value: unknown) {
  if (value === null || value === undefined) return "—";
  return typeof value === "string" ? value : JSON.stringify(value);
}

function formatDetailedValue(value: unknown) {
  if (value === null || value === undefined) return "—";
  if (typeof value === "string") return value;
  return JSON.stringify(value, null, 2);
}
