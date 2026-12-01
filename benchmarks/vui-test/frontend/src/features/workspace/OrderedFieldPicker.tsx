import { useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";

import { Icon } from "../../shared/ui/Icon";
import "./OrderedFieldPicker.css";

export interface OrderedFieldItem {
  readonly id: string;
  readonly fieldName: string;
  readonly label: string;
}

export interface OrderedFieldOption {
  readonly fieldName: string;
  readonly displayName: string;
}

export interface OrderedFieldPickerProps {
  readonly items: readonly OrderedFieldItem[];
  readonly fields: readonly OrderedFieldOption[];
  readonly onAdd: (fieldName: string) => void;
  readonly onReplace: (id: string, fieldName: string) => void;
  readonly onRemove: (id: string) => void;
  readonly onMove: (id: string, targetIndex: number) => void;
  readonly canRemove?: (item: OrderedFieldItem) => boolean;
  readonly addDisabledReason?: string;
  readonly renderExtra?: (item: OrderedFieldItem) => ReactNode;
  readonly searchLabel: string;
  readonly listLabel: string;
  readonly resultsLabel: string;
}

interface PickerState {
  query: string;
  editing: string | null;
  open: boolean;
  active: number;
}

const emptyState: PickerState = { query: "", editing: null, open: false, active: -1 };

function usePicker(props: OrderedFieldPickerProps) {
  const input = useRef<HTMLInputElement>(null);
  const focusRequested = useRef<string | null>(null);
  const editButtons = useRef(new Map<string, HTMLButtonElement>());
  const [state, setState] = useState(emptyState);
  const listId = useId();
  const editingItem = props.items.find((item) => item.id === state.editing);
  const available = props.fields.filter((field) => !props.items.some((item) => item.fieldName === field.fieldName));
  const reason = props.addDisabledReason ?? (!available.length ? "Нет доступных полей" : undefined);
  const disabled = Boolean(reason && !editingItem);
  const matches = available.filter((field) => `${field.fieldName} ${field.displayName}`.toLowerCase().includes(state.query.trim().toLowerCase()));
  const expanded = state.open && Boolean(state.query.trim()) && !disabled;
  useLayoutEffect(() => {
    if (focusRequested.current === null) return;
    const item = props.items.find((value) => value.id === focusRequested.current || value.fieldName === focusRequested.current);
    const fallback = editButtons.current.get(item?.id ?? props.items[0]?.id);
    (disabled ? fallback : input.current)?.focus();
    focusRequested.current = null;
  });
  const reset = (target = state.editing ?? "") => { focusRequested.current = target; setState(emptyState); };
  const choose = (field: string) => {
    if (editingItem) props.onReplace(editingItem.id, field);
    else props.onAdd(field);
    reset(editingItem?.id ?? field);
  };
  const edit = (id: string) => { focusRequested.current = id; setState({ ...emptyState, editing: id }); };
  const remove = (id: string) => { focusRequested.current = ""; props.onRemove(id); if (state.editing === id) setState(emptyState); };
  return { state, setState, input, editButtons, listId, editingItem, reason, disabled, matches, expanded, reset, choose, edit, remove };
}

type Picker = ReturnType<typeof usePicker>;

function searchKeyDown(event: KeyboardEvent<HTMLInputElement>, picker: Picker) {
  const { state, setState, matches, expanded, listId } = picker;
  if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); setState({ ...state, open: false, active: -1 }); }
  if ((event.key === "ArrowDown" || event.key === "ArrowUp") && state.query.trim()) {
    event.preventDefault();
    const next = event.key === "ArrowDown" ? (state.active + 1) % matches.length : (state.active <= 0 ? matches.length : state.active) - 1;
    setState({ ...state, open: true, active: matches.length ? next : -1 });
    document.getElementById(`${listId}-${next}`)?.scrollIntoView?.({ block: "nearest" });
  }
  if (event.key === "Enter" && expanded && matches[Math.max(0, state.active)]) { event.preventDefault(); event.stopPropagation(); picker.choose(matches[Math.max(0, state.active)].fieldName); }
}

function PickerSearch({ picker, props }: { picker: Picker; props: OrderedFieldPickerProps }) {
  const { state, setState, input, listId, editingItem, reason, disabled, matches, expanded } = picker;
  const selectedIndex = Math.max(0, state.active);
  const activeId = expanded && matches[selectedIndex] ? `${listId}-${selectedIndex}` : undefined;
  return <>
    <label><input ref={input} role="combobox" aria-autocomplete="list" aria-expanded={expanded} aria-controls={listId} aria-activedescendant={activeId}
      aria-label={props.searchLabel} aria-describedby={disabled ? `${listId}-reason` : undefined} disabled={disabled}
      placeholder={editingItem ? `Заменить поле ${editingItem.fieldName}` : "добавить поле"} value={state.query}
      onFocus={() => setState({ ...state, open: true })} onKeyDown={(event) => searchKeyDown(event, picker)}
      onChange={(event) => setState({ ...state, query: event.target.value, active: 0, open: true })} /></label>
    {reason && <p id={`${listId}-reason`} className="ordered-field-reason">{reason}</p>}
    {editingItem && <button type="button" className="text-button" onClick={() => picker.reset()}>Отменить замену</button>}
    {expanded && <div className="column-search-results" role="group" aria-label={props.resultsLabel}>
      <div id={listId} role="listbox" aria-label={props.resultsLabel}>{matches.map((field, index) => <div key={field.fieldName} id={`${listId}-${index}`} role="option" aria-selected={selectedIndex === index} onMouseEnter={() => setState({ ...state, active: index })}>
        <button type="button" tabIndex={-1} className="secondary" onMouseDown={(event) => event.preventDefault()} onClick={() => picker.choose(field.fieldName)}>{field.displayName}</button>
      </div>)}</div>
      {!matches.length && <p>Нет доступных полей</p>}
    </div>}
  </>;
}

interface PickerRowProps {
  item: OrderedFieldItem;
  index: number;
  props: OrderedFieldPickerProps;
  picker: Picker;
  dragged: { current: string | null };
}

function PickerRow({ item, index, props, picker, dragged }: PickerRowProps) {
  const extra = props.renderExtra?.(item);
  return <li
    onDragOver={(event) => { if (dragged.current) { event.preventDefault(); event.stopPropagation(); event.dataTransfer.dropEffect = "move"; } }}
    onDrop={(event) => { event.preventDefault(); event.stopPropagation(); if (dragged.current) props.onMove(dragged.current, index); dragged.current = null; }}>
    <span className="column-drag-handle" draggable aria-label={`Перетащить ${item.fieldName}`} title="Перетащите для изменения порядка"
      onDragStart={(event) => { event.stopPropagation(); event.dataTransfer.setData("text/plain", item.id); event.dataTransfer.effectAllowed = "move"; dragged.current = item.id; }}
      onDragEnd={(event) => { event.stopPropagation(); dragged.current = null; }}>⠿</span>
    <span className="selected-column-name">{item.label}</span>
    <button type="button" className="text-button" aria-label={`Переместить ${item.fieldName} вверх`} disabled={index === 0} onClick={() => props.onMove(item.id, index - 1)}>↑</button>
    <button type="button" className="text-button" aria-label={`Переместить ${item.fieldName} вниз`} disabled={index === props.items.length - 1} onClick={() => props.onMove(item.id, index + 1)}>↓</button>
    <button ref={(button) => { if (button) picker.editButtons.current.set(item.id, button); else picker.editButtons.current.delete(item.id); }}
      type="button" className="text-button" aria-label={`Заменить ${item.fieldName}`} onClick={() => picker.edit(item.id)}><Icon name="edit" size={16} /></button>
    <button type="button" className="text-button" aria-label={`Удалить ${item.fieldName}`} disabled={props.canRemove ? !props.canRemove(item) : false}
      onClick={() => picker.remove(item.id)}><Icon name="trash" size={16} /></button>
    {extra && <div className="ordered-field-extra">{extra}</div>}
  </li>;
}

export function OrderedFieldPicker(props: OrderedFieldPickerProps) {
  const picker = usePicker(props);
  const dragged = useRef<string | null>(null);
  return <div className="ordered-field-picker" onBlur={(event) => {
    if (!event.currentTarget.contains(event.relatedTarget)) picker.setState({ ...picker.state, open: false, active: -1 });
  }}>
    <ol className="selected-message-columns" aria-label={props.listLabel}>{props.items.map((item, index) =>
      <PickerRow key={item.id} item={item} index={index} props={props} picker={picker} dragged={dragged} />)}</ol>
    <PickerSearch picker={picker} props={props} />
  </div>;
}
