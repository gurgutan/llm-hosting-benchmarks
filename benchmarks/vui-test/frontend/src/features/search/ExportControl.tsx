import { useEffect, useRef, useState } from "react";

import type { SearchSnapshot } from "../../shared/api/client";
import { Icon } from "../../shared/ui/Icon";
import { OrderedFieldPicker, type OrderedFieldOption } from "../workspace/OrderedFieldPicker";
import { downloadExport, exportLimit, exportStatus, serializeExport, type ExportFormat } from "./export";
import "./export.css";

export interface ExportControlProps {
  readonly fields: readonly OrderedFieldOption[];
  readonly disabled: boolean;
  readonly contextKey: string;
  readonly load: (limit: number, signal: AbortSignal) => Promise<SearchSnapshot>;
}

export function ExportControl(props: ExportControlProps) {
  const [open, setOpen] = useState(false);
  const [status, setStatus] = useState("");
  const trigger = useRef<HTMLButtonElement>(null);
  const wasOpen = useRef(false);
  useEffect(() => { setOpen(false); setStatus(""); }, [props.contextKey]);
  useEffect(() => {
    if (open) wasOpen.current = true;
    else if (wasOpen.current && !props.disabled) { trigger.current?.focus(); wasOpen.current = false; }
  }, [open, props.disabled]);
  function close() { setOpen(false); }
  return <div className="search-export-control">
    <button ref={trigger} type="button" className="toolbar-button" aria-label="Экспорт сообщений" title="Экспорт сообщений"
      aria-haspopup="dialog" aria-expanded={open} disabled={props.disabled} onClick={() => { setStatus(""); setOpen(true); }}><Icon name="download" /></button>
    {status && <p className="search-export-status" role="status">{status}</p>}
    {open && <ExportDialog {...props} onClose={close} onComplete={(message) => { setStatus(message); close(); }} />}
  </div>;
}

function ExportDialog(props: ExportControlProps & { onClose: () => void; onComplete: (message: string) => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const active = useRef<AbortController | null>(null);
  const [columns, setColumns] = useState(["_time", "_msg"]);
  const [limit, setLimit] = useState("");
  const [format, setFormat] = useState<ExportFormat>("jsonl");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const fields = [...new Map([
    ...["_time", "_msg"].map((fieldName) => [fieldName, { fieldName, displayName: fieldName }] as const),
    ...props.fields.map((field) => [field.fieldName, field] as const),
  ]).values()];
  useEffect(() => {
    dialog.current?.showModal();
    return () => active.current?.abort();
  }, []);
  function close() { active.current?.abort(); props.onClose(); }
  async function start() {
    if (active.current || !columns.length) return;
    setError("");
    let rows: number;
    try { rows = exportLimit(limit); }
    catch (reason) { setError((reason as Error).message); return; }
    if (limit.trim()) setLimit(String(rows));
    const controller = new AbortController();
    active.current = controller;
    setBusy(true);
    try {
      const snapshot = await props.load(rows, controller.signal);
      if (controller.signal.aborted) return;
      downloadExport(serializeExport(snapshot.logs, columns, format), format);
      props.onComplete(exportStatus(snapshot, rows));
    } catch (reason) {
      if (!controller.signal.aborted) setError(reason instanceof Error ? reason.message : "Не удалось выгрузить сообщения");
    } finally {
      if (active.current === controller) active.current = null;
      if (!controller.signal.aborted) setBusy(false);
    }
  }
  return <dialog ref={dialog} className="search-export-dialog" aria-labelledby="search-export-title"
    onCancel={(event) => { event.preventDefault(); close(); }}>
    <form onSubmit={(event) => { event.preventDefault(); void start(); }}>
      <h2 id="search-export-title">Экспорт сообщений</h2>
      <fieldset disabled={busy} inert={busy} className="export-columns"><legend>Колонки</legend>
        <OrderedFieldPicker items={columns.map((fieldName) => ({ id: fieldName, fieldName, label: fieldName }))}
          fields={fields} searchLabel="Поиск поля экспорта" listLabel="Колонки экспорта" resultsLabel="Результаты поиска полей экспорта"
          onAdd={(field) => setColumns([...columns, field])}
          onReplace={(id, field) => setColumns(columns.map((column) => column === id ? field : column))}
          onRemove={(id) => setColumns(columns.filter((column) => column !== id))}
          canRemove={() => columns.length > 1}
          onMove={(id, target) => { const next = columns.filter((column) => column !== id); next.splice(target, 0, id); setColumns(next); }} />
      </fieldset>
      <div className="export-options">
        <label><span>Лимит сообщений</span><input inputMode="numeric" value={limit} disabled={busy} placeholder="Все, максимум 10000"
          onChange={(event) => setLimit(event.target.value)} onBlur={() => { try { if (limit.trim()) setLimit(String(exportLimit(limit))); } catch { /* Report validation on submit. */ } }} /></label>
        <label><span>Формат</span><select value={format} disabled={busy} onChange={(event) => setFormat(event.target.value as ExportFormat)}>
          <option value="jsonl">JSONL (JSON Lines)</option><option value="csv">CSV</option>
        </select></label>
      </div>
      <p>Перед загрузкой будет выполнен поиск с текущим запросом и диапазоном времени. Максимум — 10000 сообщений.</p>
      {busy && <p role="status">Подготовка выгрузки…</p>}
      {error && <p role="alert" className="validation-error">{error}</p>}
      <footer><button type="button" className="secondary" onClick={close}>Отмена</button>
        <button type="submit" disabled={busy || !columns.length || props.disabled}>Начать загрузку</button></footer>
    </form>
  </dialog>;
}
