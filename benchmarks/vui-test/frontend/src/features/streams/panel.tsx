import { useId, useState, type KeyboardEvent } from "react";

import type { StreamCatalogState } from "./catalog";
import { streamLabel } from "./label";
import "./streams.css";

export interface StreamsPanelProps {
  readonly catalogState: StreamCatalogState;
  readonly selectedIds: readonly string[];
  readonly onChange: (ids: string[]) => void;
  readonly onSubmit: () => void;
  readonly validationError?: string | null;
}

export function StreamsPanel(props: StreamsPanelProps) {
  const picker = useStreamPicker(props);
  const { catalog, loading, reload } = props.catalogState;
  return <div className="streams-panel" onBlur={(event) => {
    if (!event.currentTarget.contains(event.relatedTarget)) picker.setOpen(false);
  }}>
    <div className="streams-control">
      <span className="streams-label">Streams</span>
      {props.selectedIds.map((id) => <StreamChip key={id} id={id} props={props} />)}
      <StreamPicker picker={picker} loading={loading} available={Boolean(catalog)} selected={props.selectedIds.length > 0} />
      {(props.selectedIds.length > 0 || props.validationError) && <button type="button" className="streams-clear" onClick={() => props.onChange([])}>Очистить стримы</button>}
      <button type="button" className="streams-reload" aria-label="Обновить каталог стримов" title="Обновить каталог стримов" disabled={loading} onClick={reload}>↻</button>
    </div>
    <StreamFeedback {...props} />
  </div>;
}

function StreamChip({ id, props }: { id: string; props: StreamsPanelProps }) {
  const item = props.catalogState.catalog?.streams.find((stream) => stream.id === id);
  const unknown = Boolean(props.catalogState.catalog && !item);
  const name = item ? streamLabel(item.name) : id;
  return <span className={`stream-chip${unknown ? " unknown" : ""}`} title={item?.name ?? id}>
    <span>{name}{unknown ? " (недоступен)" : ""}</span>
    <button type="button" aria-label={`Удалить стрим ${name}`} onClick={() => props.onChange(props.selectedIds.filter((value) => value !== id))}>×</button>
  </span>;
}

function useStreamPicker(props: StreamsPanelProps) {
  const [filter, setFilter] = useState("");
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const listId = useId();
  const options = (props.catalogState.catalog?.streams ?? []).filter(({ id, name }) =>
    !props.selectedIds.includes(id) && streamLabel(name).toLocaleLowerCase().includes(filter.toLocaleLowerCase()));
  const activeIndex = Math.min(active, Math.max(0, options.length - 1));
  const select = (id: string) => {
    props.onChange([...props.selectedIds, id]); setFilter(""); setActive(0); setOpen(false);
  };
  const keyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Escape") { setOpen(false); return; }
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault(); setOpen(true);
      setActive((index) => Math.max(0, Math.min(options.length - 1, index + (event.key === "ArrowDown" ? 1 : -1))));
    }
    if (event.key !== "Enter") return;
    event.preventDefault();
    if (open) { if (options[activeIndex]) select(options[activeIndex].id); }
    else props.onSubmit();
  };
  const changeFilter = (value: string) => { setFilter(value); setActive(0); setOpen(true); };
  const emptyMessage = props.catalogState.catalog?.streams.length ? "Стримы не найдены" : "Каталог стримов пуст";
  return { filter, open, listId, options, activeIndex, select, keyDown, changeFilter, setOpen, emptyMessage };
}

function StreamPicker({ picker, loading, available, selected }: {
  picker: ReturnType<typeof useStreamPicker>; loading: boolean; available: boolean; selected: boolean;
}) {
  const { open, listId, options, activeIndex } = picker;
  return <div className="streams-picker">
    <input role="combobox" aria-label="Streams" aria-autocomplete="list" aria-expanded={open}
      aria-controls={open ? listId : undefined} aria-activedescendant={open && options.length ? `${listId}-${activeIndex}` : undefined}
      placeholder={loading ? "Загрузка стримов…" : selected ? "Добавить стрим" : "Все стримы"}
      disabled={loading || !available} value={picker.filter} onFocus={() => picker.setOpen(true)}
      onClick={() => picker.setOpen(true)} onChange={(event) => picker.changeFilter(event.target.value)} onKeyDown={picker.keyDown} />
    {open && <div className="streams-options" id={listId} role="listbox" aria-label="Доступные стримы">
      {options.map(({ id, name }, index) => <button type="button" role="option" key={id} id={`${listId}-${index}`}
        aria-selected={index === activeIndex} title={name} onMouseDown={(event) => event.preventDefault()}
        onClick={() => picker.select(id)}>{streamLabel(name)}</button>)}
      {!options.length && <p>{picker.emptyMessage}</p>}
    </div>}
  </div>;
}

function StreamFeedback(props: StreamsPanelProps) {
  const { catalog, error, reload } = props.catalogState;
  return <>
    {error && <p className="validation-error" role="alert">{error}. <button type="button" onClick={reload}>Повторить загрузку</button></p>}
    {props.validationError && <p className="validation-error" role="alert">{props.validationError}
      {catalog && props.selectedIds.length > 0 && props.selectedIds.every((id) => catalog.streams.some((item) => item.id === id))
        && <button type="button" onClick={() => props.onChange([...props.selectedIds])}>Применить актуальные определения</button>}
    </p>}
  </>;
}
