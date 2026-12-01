# Спецификация: POC расширяемого search workspace в стиле Graylog

## Статус

Принято к реализации 4 сентября 2026 года.
Требования ниже к локальному Save/Load и исключению auth/PostgreSQL описывают
исходный POC. Они заменены [REQ-30](req-30-workspace-storage.md) и
[ADR-0022](../adr/0022-shared-workspace-catalog.md): общий каталог PostgreSQL,
внешний контроль доступа и явный импорт старых локальных записей. Остальные положения
действуют с учётом последующих REQ; Source CRUD и роли этим этапом не вводятся.

## Цель

Проверить, можно ли поверх API VictoriaLogs построить расширяемый UX поиска и
исследования логов, сопоставимый по удобству с экраном Graylog Search для
согласованных сценариев discovery. Речь идёт о демонстрации архитектурной и UX
возможности, а не о надёжном универсальном продукте или о полном MVP.

## Основание

- [Проблема расследования логов](../../.archive/docs/reports/log-investigation-ui-problem.md)
  фиксирует, что основной разрыв находится в discovery UX: интерактивное
  сужение выборки, чтение полей, статистика и передача точки расследования.
- [Протокол совещания от 3 сентября 2026 года](../../.archive/docs/reports/meeting-protocol-2026-09-03.md)
  закрепляет ориентир на собственный интерфейс поверх VictoriaLogs и экран,
  сопоставимый с Graylog Search.
- Локальный скриншот Graylog Search показывает целевую композицию: общий
  query/time bar, несколько виджетов и развернутую таблицу сообщений. Оригинал
  не версионируется, потому что содержит внутренний hostname, запрос и фрагменты
  логов; безопасное описание композиции находится в
  [дополнении к целям POC](../../.archive/docs/reports/graylog-ux-poc-scope-addendum-2026-09-04.md).
- Официальная документация Graylog подтверждает, что widget configuration
  включает query/filter, grouping, metrics, sorting, visualization и units, а
  saved search восстанавливает полную конфигурацию поиска:
  [Widgets](https://go2docs.graylog.org/current/interacting_with_your_log_data/widgets.html),
  [Saved Searches](https://go2docs.graylog.org/current/making_sense_of_your_log_data/saved_searches.html).
- [Live-сверка Graylog Search 6.2.4](../../.archive/docs/reports/graylog-search-live-baseline-2026-09-04.md)
  подтвердила generic Aggregation с независимыми data и visualization
  настройками, пресеты Message Count/Message Table и отдельный editor таблицы.

## Что должен доказать POC

1. Один search workspace может объединять общий query/time state и несколько
   независимых виджетов без жёстко зашитого fixed layout.
2. Один и тот же поток данных можно использовать для таблицы, top-N, метрик и
   time series; типы полей определяются автоматически из полученных данных.
3. Пользователь может быстро собрать удобное рабочее окно: добавить виджеты,
   настроить агрегаторы, переупорядочить layout и сохранить композицию локально.
4. Ошибка или долгий ответ одного виджета не должен ломать весь workspace.

## Входит в POC

- общий `query`, `time range` и `refresh policy` для workspace;
- общий выбор именованных streams по [REQ-11](req-11-streams-panel.md);
- внутренние `field profiles` с автоматически определённым наблюдаемым типом и
  разрешёнными применениями в агрегаторах и графиках; они не имеют отдельной
  пользовательской панели;
- виджеты: гистограмма сообщений, single metric, terms/table aggregation,
  time series aggregation и развернутая таблица событий;
- widget-level filters поверх общего запроса;
- действия `add`, `edit`, `delete`, `duplicate`, `drag`, `resize`;
- локальное сохранение и восстановление настроенного окна поиска в браузере;
- безопасная деградация: partial loading, widget-level errors, bounded fan-out.

## Не входит в POC

- серверное сохранение, совместное редактирование и share links;
- auth, пользователи, роли, PostgreSQL и source CRUD;
- универсальный dashboard builder за пределами одного search workspace;
- контекстные автоподсказки по синтаксису, полям и значениям: они вынесены в
  отдельный [план исследования](../exec-plans/active/search-autocomplete-research.md);
- ingestion, хранение логов и переписывание VictoriaLogs query engine.

## Канонические доменные сущности

Ниже приведён минимальный typed contract, от которого должны отталкиваться
frontend state, backend API и тесты.

```python
from dataclasses import dataclass
from typing import Literal

FieldValueKind = Literal[
    "string",
    "integer",
    "float",
    "duration_ms",
    "boolean",
    "timestamp",
    "json",
]

WidgetKind = Literal["aggregation", "message_table"]

WidgetPresetKind = Literal[
    "message_count",
    "single_metric",
    "grouped_table",
    "time_series",
    "message_table",
]

VisualizationKind = Literal[
    "single_number",
    "data_table",
    "bar",
    "line",
    "area",
]

AggregatorKind = Literal[
    "count",
    "sum",
    "avg",
    "min",
    "max",
    "percentile",
    "cardinality",
]

@dataclass(frozen=True, slots=True)
class TimeRange:
    preset: str | None
    start_iso: str | None
    end_iso: str | None
    relative_from: str | None
    relative_until: str | None

@dataclass(frozen=True, slots=True)
class FieldProfile:
    field_name: str
    display_name: str
    observed_kind: FieldValueKind
    usage_kind: FieldValueKind
    formatter_hint: str | None
    unit: str | None
    visible: bool
    order: int
    allowed_aggregators: tuple[AggregatorKind, ...]

@dataclass(frozen=True, slots=True)
class WidgetLayout:
    x: int
    y: int
    w: int
    h: int

@dataclass(frozen=True, slots=True)
class WidgetQuery:
    filter_clause: str
    limit: int | None

@dataclass(frozen=True, slots=True)
class MetricSpec:
    id: str
    aggregator: AggregatorKind
    field_name: str | None
    percentile: float | None
    display_name: str | None

@dataclass(frozen=True, slots=True)
class GroupingSpec:
    id: str
    kind: Literal["field", "time"]
    field_name: str
    interval: str | None

@dataclass(frozen=True, slots=True)
class SortSpec:
    target_id: str
    direction: Literal["ascending", "descending"]

@dataclass(frozen=True, slots=True)
class AggregationSpec:
    groupings: tuple[GroupingSpec, ...]
    metrics: tuple[MetricSpec, ...]
    sort: tuple[SortSpec, ...]
    row_limit: int | None

@dataclass(frozen=True, slots=True)
class VisualizationSpec:
    kind: VisualizationKind
    unit: str | None

@dataclass(frozen=True, slots=True)
class AggregationWidgetSpec:
    id: str
    kind: Literal["aggregation"]
    title: str
    layout: WidgetLayout
    query: WidgetQuery
    data: AggregationSpec
    visualization: VisualizationSpec

@dataclass(frozen=True, slots=True)
class MessageTableWidgetSpec:
    id: str
    kind: Literal["message_table"]
    title: str
    layout: WidgetLayout
    query: WidgetQuery
    columns: tuple[str, ...]
    show_message_in_new_row: bool
    sort_field: str
    sort_direction: Literal["ascending", "descending"]

WidgetSpec = AggregationWidgetSpec | MessageTableWidgetSpec

@dataclass(frozen=True, slots=True)
class SearchWorkspace:
    schema_version: int
    workspace_id: str
    title: str
    source_id: str
    query: str
    time_range: TimeRange
    refresh_policy: str
    field_profiles: tuple[FieldProfile, ...]
    widgets: tuple[WidgetSpec, ...]
    stream_ids: tuple[str, ...] = ()
    stream_revision: str | None = None
```

## Семантика модели

- `SearchWorkspace` владеет общим состоянием поиска; виджет может только
  сузить его своим `filter_clause`, но не заменить целиком.
- `observed_kind` отражает фактически наблюдаемый тип и не редактируется.
  `usage_kind` — локальная семантика поля для представления и выбора операций;
  она не меняет ingestion или schema VictoriaLogs. Несовместимую агрегацию
  нельзя разрешить без проверенного преобразования в LogsQL.
- `allowed_aggregators` может только сужать набор операций, допустимых для
  `usage_kind`; `count` не требует поля, `percentile` требует числового поля и
  значение в диапазоне `(0, 1)`.
- `WidgetSpec` неизменяем: UI редактирует черновик и потом заменяет весь spec,
  а не мутирует его произвольными словарями. Preview исполняет черновик с теми
  же caps, но `cancel` не меняет активный spec.
- `AggregationSpec` описывает группировки, метрики и сортировку независимо от
  `VisualizationSpec`. Message Count, scalar, grouped table и time series —
  фабричные presets этих двух contracts, а не отдельные executor kinds.
- По [REQ-24](req-24-aggregation-limit-relaxation-2026-09-08.md) `row_limit`
  ограничивает общий результат группировок только по полям (по умолчанию 50).
  При наличии времени он не применяется; технические ограничения выполнения
  возвращают ошибку, а не усечённый успешный график.
- [REQ-53](req-53-group-series-budget.md) проверяет до HTTP конечную exact/in
  область каждого grouped field и cardinality metric field, бюджеты групп,
  серий и heavy range/admission. Произвольная неподтверждённая область даёт
  item error с предложением точного фильтра; автоматический top-N не применяется.
- `WidgetPresetKind` используется только командой создания и не сохраняется в
  workspace: после выбора preset остаётся обычный редактируемый `WidgetSpec`.
- `MessageTableWidgetSpec` является быстрым способом получить развёрнутую
  таблицу событий, а не запасной формой fixed-screen из ADR-0003.

## UI/UX ограничения

- Workspace открывается с presets `message_table` и `message_count`, после чего
  пользователь добавляет generic Aggregation или другие готовые presets.
- Новый `message_table` содержит только `_time` и `_msg`: `_time` отображается
  колонкой `timestamp`, `_msg` — отдельной строкой сообщения. Остальные поля
  добавляются явно в редакторе виджета. По [REQ-61](../../specs/061-message-column/spec.md)
  `_msg` также можно явно добавить как колонку.
- Свёрнутая строка `_msg` является trigger раскрытия полей события и поддерживает
  мышь и клавиатуру; отдельная служебная колонка с кнопкой «+» не используется.
- В раскрытых полях кнопки «Добавить в выборку» и «Исключить из выборки»
  дописывают точный фильтр в конец текста без запуска поиска:
  [REQ-39](req-39-field-query-actions.md).
- Заголовки колонок Message Table отображаются полужирным, значения полей —
  белым полужирным, а сырое сообщение — синим обычным начертанием. Строка
  значений и сообщение имеют общую подсветку наведения и фокуса:
  [REQ-34](req-34-table-values-highlight.md).
- Локальное сохранение и загрузка доступны через соседние кнопки `Save` и
  `Load`: `Save` открывает компактный dialog с полем `Enter title`, а `Load` —
  dialog со списком сохранённых поисков; постоянные title input и select в
  toolbar не используются.
- Field Profiles формируются автоматически; отдельная панель изменения
  семантики, unit/format и операций удалена согласно [ADR-0006](../adr/0006-automatic-field-profiles.md).
  Пользователь выбирает и упорядочивает колонки в редакторе Message Table.
- Создание нового виджета не требует ручного ввода LogsQL для базового случая:
  пользователь выбирает preset или generic Aggregation, поля, группировки,
  метрики, сортировку и способ визуализации.
- Таблица должна быстро переключаться между компактным raw-представлением и
  колонками из `FieldProfile`, поддерживать порядок колонок, поле/направление
  сортировки и отдельную строку сообщения.

## Архитектурные ограничения

- Registry разделяется по ответственности: data executor выбирается по
  `WidgetKind`, renderer — по `VisualizationKind`, а presets только создают
  валидные specs. Новый способ отображения aggregation result не должен
  требовать нового backend executor или ветви в корневом `App`.
- Frontend хранит полный `SearchWorkspace`, но backend получает только его
  исполняемую проекцию: общий query/time, limit таблицы и data-specs видимых
  виджетов. Layout, labels, units и browser persistence не входят в backend
  contract.
- Один message query обслуживает общую таблицу. Эквивалентные
  `AggregationSpec` дедуплицируются независимо от visualization; fan-out
  ограничен числом виджетов, общим deadline, concurrency cap и cancellation.
- Общий query и дополнительный filter виджета трактуются как filter-stage
  LogsQL. Если произвольный query уже содержит pipeline, UI не дописывает к
  нему aggregation pipes молча, а блокирует несовместимую композицию с явным
  объяснением.
- У каждого виджета собственные `loading`, `ready`, `partial`, `error` state.
- Сохранение происходит только в browser storage; сервер не хранит layout,
  widget specs и field attribution.

## Риски и критерий реализуемости

Серьёзного архитектурного блокера сейчас не видно. Основные риски не в том, что
такой UX невозможен, а в двух точках:

1. Типы полей в VictoriaLogs неполны и местами приходят строками, поэтому нужна
   локальная модель `FieldProfile`, а не слепая вера в upstream schema.
2. Fan-out по виджетам может быстро сделать workspace дорогим, поэтому registry
   должен исполнять виджеты независимо, но в bounded режиме.

## Приёмочные сценарии

### Сценарий A: композиция визуального референса

Из пустого workspace на прикладных логах пользователь без изменения кода и без
ручного написания aggregation pipes собирает:

- message-count histogram;
- scalar message count;
- grouped table по URL/status с count и p95 времени ответа;
- line/area series p50/p95 времени ответа;
- развернутую таблицу сообщений.

Каждый виджет добавляется, редактируется, дублируется, удаляется, перемещается
и меняет размер. Все виджеты наследуют общий query/time; дополнительный filter
меняет только выбранный виджет.

### Сценарий B: переносимость композиции

Тем же registry, editor и query compiler пользователь строит вторую композицию
на логах NGINX или PostgreSQL. Для нового набора полей не меняются исходный код,
центральный reducer или renderer shell.

### Общие критерии

- несовместимые field/aggregator combinations блокируются до запроса;
- ошибка одного виджета не скрывает таблицу и успешные виджеты;
- workspace сохраняется локально, после reload восстанавливает query, Time
  Range, table, widgets и layout;
- browser storage не содержит Log Events, credentials и upstream bodies;
- все проверки завершённого fixed-screen prototype остаются зелёными;
- фиксируются число действий, объём ручного LogsQL, latency и выявленные
  препятствия; pixel-perfect совпадение с Graylog не требуется.

Решение `go` принимается, если обе композиции собираются настройками,
агрегации корректны, состояние восстанавливается и поддержанная новая
visualization подключается через registry без изменения Search shell или
aggregation executor. `Go with
constraints` фиксирует локальные ограничения VictoriaLogs или UX. `No-go`
принимается, если нужные данные нельзя получить bounded-запросами, второй
сценарий требует специального кода или widget/state model вынуждает
переписывать основной экран.

Autocomplete не является gate этого POC: его объём принимается отдельно после
исследования синтаксических, field-name и field-value suggestions.
