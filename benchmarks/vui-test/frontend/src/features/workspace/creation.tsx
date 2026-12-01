import { useEffect, useRef, useState, type ReactNode, type DragEvent, type RefObject } from "react";
import { widgetPresets, type WidgetPresetKind } from "./presets";
import { Icon } from "../../shared/ui/Icon";

interface Region { left: number; top: number; width: number; height: number }
interface CanvasProps {
  readonly children: ReactNode;
  readonly focused: boolean;
  readonly fillInitialMessageTable: boolean;
  readonly layoutKey: string;
  readonly onRequestCreate: () => void;
  readonly canvasRef: RefObject<HTMLDivElement | null>;
  readonly onDrop: (event: DragEvent<HTMLDivElement>) => void;
  readonly readOnly?: boolean;
}

function emptyRegion(canvas: HTMLDivElement, x: number, y: number): Region | null {
  const bounds = canvas.getBoundingClientRect();
  const cards = [...canvas.querySelectorAll(":scope > .widget-card")].map((card) => card.getBoundingClientRect());
  if (cards.some((card) => x >= card.left && x <= card.right && y >= card.top && y <= card.bottom)) return null;
  const top = Math.max(bounds.top, ...cards.filter((card) => card.bottom <= y).map((card) => card.bottom + 6));
  const bottom = Math.min(bounds.bottom, ...cards.filter((card) => card.top >= y).map((card) => card.top - 6));
  const neighbors = cards.filter((card) => card.top < bottom && card.bottom > top);
  const left = Math.max(bounds.left, ...neighbors.filter((card) => card.right <= x).map((card) => card.right + 6));
  const right = Math.min(bounds.right, ...neighbors.filter((card) => card.left >= x).map((card) => card.left - 6));
  return right - left >= 160 && bottom - top >= 100
    ? { left: left - bounds.left, top: top - bounds.top, width: right - left, height: bottom - top } : null;
}

export function WidgetCanvas({ children, focused, fillInitialMessageTable, layoutKey, onRequestCreate, canvasRef: canvas, onDrop, readOnly = false }: CanvasProps) {
  const dragging = useRef(false);
  const [region, setRegion] = useState<Region | null>(null);
  useEffect(() => { setRegion(null); }, [layoutKey, focused]);
  useEffect(() => {
    const clear = () => setRegion(null);
    if (typeof ResizeObserver === "undefined") {
      window.addEventListener("resize", clear);
      return () => window.removeEventListener("resize", clear);
    }
    const observer = new ResizeObserver(clear);
    if (canvas.current) observer.observe(canvas.current);
    return () => observer.disconnect();
  }, []);
  function open() { setRegion(null); onRequestCreate(); }
  return <div ref={canvas} className={`widget-canvas${focused ? " is-focused" : ""}${fillInitialMessageTable ? " initial-message-table" : ""}`} aria-label="Canvas виджетов" aria-description={readOnly ? undefined : "Нажмите Enter, чтобы создать виджет"}
    tabIndex={focused || readOnly ? undefined : 0} aria-haspopup={focused || readOnly ? undefined : "dialog"}
    onKeyDown={(event) => { if (!readOnly && !focused && event.target === event.currentTarget && event.key === "Enter") { event.preventDefault(); open(); } }}
    onPointerMove={(event) => {
      if (readOnly || focused || dragging.current || event.buttons) return;
      if ((event.target as Element).closest(".widget-create-box")) return;
      setRegion(emptyRegion(event.currentTarget, event.clientX, event.clientY));
    }}
    onPointerLeave={() => setRegion(null)}
    onClick={(event) => { if (!readOnly && !focused && !dragging.current && event.target === event.currentTarget && emptyRegion(event.currentTarget, event.clientX, event.clientY)) open(); }}
    onDragStartCapture={() => { dragging.current = true; setRegion(null); }}
    onDragEndCapture={() => { dragging.current = false; }}
    onDragOver={(event) => { if (!readOnly) event.preventDefault(); }}
    onDrop={(event) => { dragging.current = false; setRegion(null); if (!readOnly) onDrop(event); }}>
    {children}
    {!readOnly && !focused && region && <button type="button" className="widget-create-box" style={region}
      onClick={() => open()}><Icon name="add" size={36} /><span>Создать виджет</span></button>}
  </div>;
}

export function CreationDialog({ onClose, onCreate }: { readonly onClose: () => void; readonly onCreate: (kind: WidgetPresetKind) => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => { dialog.current?.showModal(); dialog.current?.querySelector<HTMLButtonElement>(".widget-type-tiles button")?.focus(); }, []);
  function close() { dialog.current?.close(); onClose(); }
  return <dialog ref={dialog} className="widget-creation-dialog" aria-labelledby="widget-creation-title"
    onCancel={(event) => { event.preventDefault(); close(); }}>
    <header><h2 id="widget-creation-title">Добавить виджет</h2><button type="button" className="secondary" aria-label="Закрыть создание виджета" onClick={close}>×</button></header>
    <div className="widget-type-tiles">{widgetPresets.map((preset, index) => <button autoFocus={index === 0} type="button" key={preset.kind}
      onClick={() => { dialog.current?.close(); onCreate(preset.kind); }}><Icon name="add" size={28} /><span>{preset.label}</span></button>)}</div>
    <footer><button type="button" className="secondary" onClick={close}>Отмена</button></footer>
  </dialog>;
}
