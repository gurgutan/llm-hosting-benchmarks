import { useContext, useImperativeHandle, useRef, useState, type CSSProperties, type ReactNode } from "react";

import { TableActionsContext } from "./TableActions";

const MAX_COLUMN_WIDTH = 10000;

export interface ResizableTableColumn {
  readonly id: string;
  readonly label: ReactNode;
  readonly ariaLabel?: string;
  readonly width: number;
  readonly minWidth: number;
}

interface ResizableTableProps {
  readonly ariaLabel: string;
  readonly columns: readonly ResizableTableColumn[];
  readonly children: ReactNode;
  readonly widths?: Readonly<Record<string, number>>;
  readonly onWidthsChange?: (widths: Readonly<Record<string, number>>) => void;
}

export function ResizableTable({ ariaLabel, columns, children, widths: controlledWidths, onWidthsChange }: ResizableTableProps) {
  const table = useRef<HTMLTableElement>(null);
  const [uncontrolledWidths, setUncontrolledWidths] = useState<Record<string, number>>(() => Object.fromEntries(columns.map((column) => [column.id, column.width])));
  const widths = controlledWidths ?? uncontrolledWidths;
  const [resized, setResized] = useState(false);
  const widthFor = (column: ResizableTableColumn) => {
    const width = Object.hasOwn(widths, column.id) ? widths[column.id] : column.width;
    return clampWidth(width, column.minWidth);
  };
  const totalWidth = columns.reduce((total, column) => total + widthFor(column), 0);
  const hasSavedWidths = controlledWidths !== undefined && columns.some((column) => Object.hasOwn(widths, column.id));
  const style: CSSProperties = { width: `${totalWidth}px`, minWidth: resized || hasSavedWidths ? undefined : "100%", tableLayout: "fixed" };

  function updateWidths(changes: Record<string, number>) {
    const next = { ...widths, ...changes };
    setResized(true);
    if (controlledWidths === undefined) setUncontrolledWidths(next);
    onWidthsChange?.(next);
  }

  function renderedWidths() {
    const cells = table.current?.tHead?.rows[0]?.cells;
    return Object.fromEntries(columns.map((item, position) => {
      const rendered = cells?.[position]?.getBoundingClientRect().width || widthFor(item);
      return [item.id, controlledWidths === undefined ? rendered : Math.round(rendered)];
    }));
  }

  function autosizeColumn(index: number) {
    const header = table.current?.tHead?.rows[0]?.cells[index];
    if (!header) return;
    const heading = header.querySelector<HTMLElement>(".resizable-table-heading") ?? header;
    const samples = [{ element: header, text: heading.textContent ?? "" }];
    for (const row of Array.from(table.current?.tBodies[0]?.rows ?? [])) {
      if (row.classList.contains("message-detail") || row.classList.contains("event-details")) continue;
      let columnIndex = 0;
      for (const cell of Array.from(row.cells)) {
        const span = cell.colSpan || 1;
        if (span === 1 && columnIndex === index) {
          samples.push({ element: cell, text: cell.textContent ?? "" });
          break;
        }
        columnIndex += span;
        if (columnIndex > index) break;
      }
    }
    const required = Math.ceil(Math.max(...samples.map(({ element, text }) => measureTextWidth(element, text)), 0));
    const current = renderedWidths();
    updateWidths({ ...current, [columns[index].id]: clampWidth(Math.max(current[columns[index].id], required), columns[index].minWidth) });
  }

  const actions = useContext(TableActionsContext);
  useImperativeHandle(actions, () => ({
    equalizeWidths() {
      const available = table.current?.parentElement?.clientWidth ?? 0;
      if (!available || !columns.length) return;
      const minimum = Math.max(...columns.map((column) => column.minWidth));
      const width = clampWidth(Math.floor(available / columns.length), minimum);
      updateWidths(Object.fromEntries(columns.map((column) => [column.id, width])));
    },
  }));

  function startResize(index: number) {
    const column = columns[index];
    // Freeze rendered widths, including extra space distributed by min-width: 100%.
    const cells = table.current?.tHead?.rows[0]?.cells;
    const initial = Object.fromEntries(columns.map((item, position) => {
      const rendered = cells?.[position]?.getBoundingClientRect().width || widthFor(item);
      // Persisted message-table widths use integer CSS pixels.
      return [item.id, controlledWidths === undefined ? rendered : Math.round(rendered)];
    }));
    return (delta: number) => {
      const width = initial[column.id] + (controlledWidths === undefined ? delta : Math.round(delta));
      updateWidths({ ...initial, [column.id]: clampWidth(width, column.minWidth) });
    };
  }

  return <table ref={table} className="resizable-table" aria-label={ariaLabel} style={style}>
    <colgroup>{columns.map((column) => <col key={column.id} style={{ width: `${widthFor(column)}px` }} />)}</colgroup>
    <thead><tr>{columns.map((column, index) => <th key={column.id} scope="col" aria-label={column.ariaLabel ?? (typeof column.label === "string" ? column.label : undefined)} onDoubleClick={(event) => { event.preventDefault(); autosizeColumn(index); }}>
      <span className="resizable-table-heading">{column.label}</span>
      <ColumnResizer column={column} width={widthFor(column)} onStart={() => startResize(index)} />
    </th>)}</tr></thead>
    <tbody>{children}</tbody>
  </table>;
}

function clampWidth(width: number, minimum: number) {
  return Math.min(MAX_COLUMN_WIDTH, Math.max(minimum, width));
}

function measureTextWidth(source: HTMLElement, text: string) {
  const style = getComputedStyle(source);
  const measure = document.createElement("span");
  measure.textContent = text.trim();
  Object.assign(measure.style, {
    position: "absolute",
    left: "-10000px",
    top: "-10000px",
    visibility: "hidden",
    display: "inline-block",
    width: "max-content",
    whiteSpace: "nowrap",
    font: style.font,
    textTransform: style.textTransform,
    letterSpacing: style.letterSpacing,
    wordSpacing: style.wordSpacing,
  });
  document.body.appendChild(measure);
  const measured = measure.getBoundingClientRect().width || measure.scrollWidth || text.trim().length * 8;
  const width = measured
    + pixels(style.paddingLeft) + pixels(style.paddingRight)
    + pixels(style.borderLeftWidth) + pixels(style.borderRightWidth) + 2;
  measure.remove();
  return width;
}

function pixels(value: string) {
  const parsed = Number.parseFloat(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

function ColumnResizer({ column, width, onStart }: { readonly column: ResizableTableColumn; readonly width: number; readonly onStart: () => (delta: number) => void }) {
  const start = useRef<{ x: number; resize: (delta: number) => void } | null>(null);
  const label = column.ariaLabel ?? (typeof column.label === "string" ? column.label : column.id);
  return <span className="table-column-resizer" role="separator" tabIndex={0} aria-orientation="vertical" aria-label={`Изменить ширину колонки ${label}`} aria-valuemin={column.minWidth} aria-valuemax={MAX_COLUMN_WIDTH} aria-valuenow={width}
    onPointerDown={(event) => { if (event.button !== 0) return; event.preventDefault(); event.currentTarget.focus({ preventScroll: true }); start.current = { x: event.clientX, resize: onStart() }; event.currentTarget.setPointerCapture(event.pointerId); }}
    onPointerMove={(event) => { if (start.current) start.current.resize(event.clientX - start.current.x); }}
    onPointerUp={(event) => { start.current = null; if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId); }}
    onPointerCancel={() => { start.current = null; }}
    onLostPointerCapture={() => { start.current = null; }}
    onDoubleClick={(event) => { event.stopPropagation(); }}
    onKeyDown={(event) => { const delta = event.key === "ArrowRight" ? 16 : event.key === "ArrowLeft" ? -16 : 0; if (delta) { event.preventDefault(); onStart()(delta); } }} />;
}
