import type { FieldProfile, WidgetSpec } from "./model";
import { OrderedFieldPicker } from "./OrderedFieldPicker";

type MessageTable = Extract<WidgetSpec, { kind: "message_table" }>;
interface MessageTableFieldsProps {
  readonly draft: MessageTable;
  readonly fields: readonly FieldProfile[];
  readonly onChange: (widget: MessageTable) => void;
}

export function MessageTableFields({ draft, fields, onChange }: MessageTableFieldsProps) {
  function setColumns(columns: readonly string[]) {
    const next = { ...draft, columns };
    if (columns.includes("_msg")) return onChange({ ...next, messageColumnSelected: true });
    delete next.messageColumnSelected;
    onChange(next);
  }

  function move(field: string, target: number) {
    const columns = draft.columns.filter((column) => column !== field);
    columns.splice(target, 0, field);
    setColumns(columns);
  }

  return <>
    <fieldset className="editor-section message-table-columns"><legend>Колонки</legend>
      <OrderedFieldPicker items={draft.columns.map((fieldName) => ({ id: fieldName, fieldName, label: fields.find((field) => field.fieldName === fieldName)?.displayName ?? fieldName }))}
        fields={fields} searchLabel="Поиск поля колонки" listLabel="Выбранные колонки" resultsLabel="Результаты поиска колонок"
        onAdd={(field) => setColumns([...draft.columns, field])}
        onReplace={(id, field) => setColumns(draft.columns.map((column) => column === id ? field : column))}
        onRemove={(id) => setColumns(draft.columns.filter((column) => column !== id))}
        onMove={move} canRemove={() => draft.showMessageInNewRow || draft.columns.length > 1} />
    </fieldset>
    <fieldset className="editor-section"><legend>Предпросмотр сообщения</legend><label className="workspace-check"><input type="checkbox" checked={draft.showMessageInNewRow} disabled={!draft.columns.length} onChange={(event) => onChange({ ...draft, showMessageInNewRow: event.target.checked })} />Показывать сообщение отдельной строкой</label></fieldset>
    <fieldset className="editor-section"><legend>Сортировка</legend><div className="workspace-editor-row">
      <label><span>Поле сортировки</span><select value={draft.sortField} onChange={(event) => onChange({ ...draft, sortField: event.target.value })}>{fields.map((field) => <option key={field.fieldName} value={field.fieldName}>{field.displayName}</option>)}</select></label>
      <label><span>Направление</span><select value={draft.sortDirection} onChange={(event) => onChange({ ...draft, sortDirection: event.target.value as "ascending" | "descending" })}><option value="descending">По убыванию</option><option value="ascending">По возрастанию</option></select></label>
    </div></fieldset>
  </>;
}
