import { createIdentifier } from "../../shared/identifiers";
import { AGGREGATION_GROUPING_LIMIT, type FieldProfile, type GroupingSpec } from "./model";
import { OrderedFieldPicker } from "./OrderedFieldPicker";
import "./AggregationGroupings.css";

interface AggregationGroupingsProps {
  readonly groupings: readonly GroupingSpec[];
  readonly fields: readonly FieldProfile[];
  readonly singleNumber: boolean;
  readonly onChange: (groupings: readonly GroupingSpec[]) => void;
}

function groupingForField(id: string, fieldName: string): GroupingSpec {
  return { id, fieldName, kind: fieldName === "_time" ? "time" : "field", interval: fieldName === "_time" ? "auto" : null };
}

function availableFields(fields: readonly FieldProfile[]) {
  return fields.filter((field) => field.fieldName === "_time"
    ? field.usageKind === "timestamp"
    : field.usageKind !== "timestamp" && field.usageKind !== "json");
}

export function AggregationGroupings({ groupings, fields, singleNumber, onChange }: AggregationGroupingsProps) {
  const options = availableFields(fields);
  const reason = singleNumber ? "Для группировки выберите таблицу или график"
    : groupings.length >= AGGREGATION_GROUPING_LIMIT ? "Допустимо не более двух группировок" : undefined;
  function move(id: string, target: number) {
    const grouping = groupings.find((item) => item.id === id);
    if (!grouping) return;
    const next = groupings.filter((item) => item.id !== id);
    next.splice(target, 0, grouping);
    onChange(next);
  }
  return <fieldset className="editor-section aggregation-groupings"><legend>Группировки</legend>
    {!groupings.length && <p className="editor-help">Без группировки метрики рассчитываются по всем найденным событиям.</p>}
    <OrderedFieldPicker items={groupings.map((group) => ({ id: group.id, fieldName: group.fieldName, label: fields.find((field) => field.fieldName === group.fieldName)?.displayName ?? group.fieldName }))}
      fields={options} searchLabel="Поиск поля группировки" listLabel="Выбранные группировки" resultsLabel="Результаты поиска группировок" addDisabledReason={reason}
      onAdd={(name) => onChange([...groupings, groupingForField(`group-${createIdentifier()}`, name)])}
      onReplace={(id, name) => onChange(groupings.map((group) => group.id === id ? groupingForField(id, name) : group))}
      onRemove={(id) => onChange(groupings.filter((group) => group.id !== id))} onMove={move}
      renderExtra={(item) => { const group = groupings.find((grouping) => grouping.id === item.id)!; return group.kind === "time" && <GroupingInterval grouping={group} index={groupings.indexOf(group)} onChange={(interval) => onChange(groupings.map((entry) => entry.id === group.id ? { ...entry, interval } : entry))} />; }} />
  </fieldset>;
}

function GroupingInterval({ grouping, index, onChange }: { readonly grouping: GroupingSpec; readonly index: number; readonly onChange: (interval: string) => void }) {
  return <div className="interval-selector" role="group" aria-label={`Интервал ${index + 1}`}>
    {["auto", "10s", "30s", "1m", "5m", "15m", "1h"].map((interval) => <button type="button" key={interval} className={grouping.interval === interval ? "selected" : ""} aria-pressed={grouping.interval === interval} onClick={() => onChange(interval)}>{interval === "auto" ? "Авто" : interval}</button>)}
  </div>;
}
