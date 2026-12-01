# REQ-53: Бюджеты групп, серий и тяжёлых агрегаций

Дата: 1 октября 2026 года. Статус: совместная реализация REQ-49–53
подготовлена в `codex/req-53-budget-integration` от базы `4138d42` версии 0.1.21.
По запросу пользователя выполнен fast-forward merge `73d58d0` в
`codex/query-performance-p0-plan`; общая ветка содержит REQ-49–53.

## Основание и независимость

Актуальное изменение проверки группировок оформлено в
[REQ-60](../../specs/060-dynamic-field-grouping/spec.md): проверяется число
фактических групп; для cardinality поля группировки в каждой группе не более
одного непустого значения, а для другого поля метрики сохраняется отдельная
проверка области. Описание ниже сохраняет контракт REQ-53 версии 0.1.22
для истории и проверки совместимости.

Первоначальная самостоятельная реализация: [план P0](../exec-plans/active/query-performance-p0.md) и запрос пользователя
реализовать каждое требование отдельно. Ветка: `codex/req-53-group-series-budget`. Все ветки создаются
от одного зафиксированного коммита `codex/query-performance-p0-plan`;
реализация не зависит от кода остальных требований. Совместная интеграция
и production deployment выполняются отдельно.

## Требования

1. Технические бюджеты отделены от user row_limit. Предварительные defaults: 100 серий, 2000 выходных групп и 1h диапазона для percentile/cardinality; пределы конфигурируются и публикуются.
2. Превышение series budget даёт явную ошибку, без автоматического top-N и без успешного частичного графика.
3. Число серий нельзя вывести из имени поля. Выбранный bounded discovery должен доказать ограниченность внутренних групп, lifetime и семантику на mutable данных; малый результат сам по себе не доказывает ограниченности.
4. Если безопасную стоимость/полноту невозможно проверить, опасная комбинация отклоняется явно до основной агрегации. Допустимый конечный scope не должен скрывать новые категории.
5. Heavy workloads имеют отдельный конечный admission budget, используют существующие deadlines и оставляют capacity для page при включённом admission control. Политику отказов фиксировать в API и UI.

## Реализованный контракт

[ADR-0046](../adr/0046-finite-aggregation-scopes.md) закрепляет статическую
проверку конечной области до upstream. Выходной `limit` после `stats` не
ограничивает построение групп. Discovery с последующей маской значений не
используется: чтения mutable источника не образуют snapshot, новые категории
могли бы исчезнуть из результата.

Для каждого поля группировки нужен точный литеральный фильтр в исходном
workspace query или widget filter: `level:in("INFO","WARN")` либо
`service:="api"`. Доказательство распознаёт только целую конъюнкцию таких
фильтров (пробел или `AND`). OR/NOT, prefix, subquery, произвольное выражение
не доказывают конечность; фильтр другого уровня может независимо задать
достаточную область. Исходные фильтры сохраняются, значения не выбираются
автоматически.

Поддержаны строковые литералы, начинающиеся с ASCII-буквы, пустое значение
и строковые JSON-массивы. Missing/empty входят как одно `""`, JSON-массив —
одно значение. Numeric/IP/timestamp и остальные неподтверждённые формы
отклоняются: typed storage VictoriaLogs нормализует их и не позволяет считать
лексическое пересечение точным. Имена с завершающим `*`, включая quoted,
являются wildcard и не задают область. Это ограничивает ранее допустимые
произвольные группировки; старый виджет получает явную ошибку, пока фильтр
не задаст доказуемую область. Пример допустимого widget filter:
`service:in("api","worker") level:in("INFO","WARN")`.

Верхняя граница field-only групп — произведение областей полей. Для time×field
это число серий; группы дополнительно умножаются на число UTC buckets,
пересекающих HTTP окно `[start,end)`. Проверяется любой порядок группировок.
Число buckets берётся из фактического шага после укрупнения fixed/auto
по [REQ-52](req-52-time-bucket-budget.md). Если произведение серий и этих
buckets превышает бюджет групп, виджет получает явную ошибку; дополнительного
скрытого укрупнения ради бюджета групп нет. Пользовательский field-only `row_limit`
сохраняет усечение и дополнительную строку, но не разрешает дорогое построение
всех групп и не может превышать технический бюджет.

Каждая метрика `cardinality` требует такую же конечную область **поля метрики**
и не более `aggregate_max_groups` непустых различных литералов. `count_uniq`
сохраняет точный подсчёт, без approximation или capped-success. Bound действует
на каждую группу и метрику; общий объём distinct state зависит также от числа
групп, cardinality metrics и upstream shards. Это не общий лимит 2000 entries.
Percentile имеет предел диапазона, admission и deadline; предел памяти/CPU
его upstream реализации не подтверждён и не заявляется.

Все бюджеты — положительные целые числа; пустое значение и `None` недопустимы:

| Environment | `query_limits` | Предварительное значение |
| --- | --- | ---: |
| `VUI_AGGREGATE_MAX_SERIES` | `aggregate_max_series` | 100 |
| `VUI_AGGREGATE_MAX_GROUPS` | `aggregate_max_groups` | 2000 |
| `VUI_HEAVY_AGGREGATE_MAX_RANGE_SECONDS` | `heavy_aggregate_max_range_seconds` | 3600 |
| `VUI_HEAVY_AGGREGATE_MAX_CONCURRENT` | `heavy_aggregate_max_concurrent` | 1 |
| `VUI_HEAVY_AGGREGATE_MAX_QUEUED` | `heavy_aggregate_max_queued` | 4 |

Heavy budget действует отдельно на каждый Search/Source/worker. Ожидание входит
в существующий aggregate deadline. При включённом транспортном admission
тяжёлая работа оставляет последний concurrent slot и последнее место очереди
для остальных операций, включая page. `VUI_MAX_CONCURRENT=1` несовместим с
heavy: операция отклоняется до HTTP. При отключении прежних семафоров через
пустые/`None` значения их семантика сохраняется, новые heavy бюджеты конечны.
Резерв не гарантирует page SLO при занятости транспорта прочими операциями.

`POST /api/v1/search/aggregate` возвращает HTTP 200 с item error для отказанного
виджета; sibling widgets продолжают работу. Коды:
`AGGREGATION_SCOPE_REQUIRED`, `AGGREGATION_SERIES_EXCEEDED`,
`AGGREGATION_GROUPS_EXCEEDED`, `AGGREGATION_HEAVY_RANGE_EXCEEDED`,
`AGGREGATION_CARDINALITY_SCOPE_REQUIRED`, `AGGREGATION_CARDINALITY_EXCEEDED`,
`AGGREGATION_BUSY` (retryable), `AGGREGATION_CAPACITY_UNAVAILABLE` и
`AGGREGATION_SCOPE_VIOLATION`. Незакрытый фильтр или небезопасная композиция дают `INVALID_AGGREGATION_QUERY`.
Комментарии вне literals удаляются до композиции с выбранными Streams и до
проверки области; активные query options дают `UNSUPPORTED_AGGREGATION_QUERY`
по REQ-52. Quoted literals сохраняются.
Нарушение области/бюджета источником отбрасывает весь результат виджета.
Для cardinality проверяются точное значение, целочисленность и предел до
числовой нормализации: float rounding/underflow не превращают дробный ответ
в успешный целый count.
UI показывает причину и способ сузить выборку в canvas и preview; top-N
не выбирается и partial ready не публикуется.

## Приёмка

Высокая cardinality, изменяющиеся категории, missing/empty values, пределы row_limit и heavy metrics, item-level ошибки и отсутствие основной операции при preflight reject. Проверить page progress на mock очереди. Не объявлять P0 устранённым только по byte limit.

Полный `make check`, релевантные integration/contract checks, а для UI —
Playwright и build. Результаты и ограничения фиксируются в отдельном execution
plan требования. Численные defaults уточняются измерениями и не являются SLO.

[Завершённый план, проверки и ограничения](../../.archive/docs/exec-plans/completed/req-53-group-series-budget.md).

Совместная приёмка на базе REQ-49–52: [план и результаты](../../.archive/docs/exec-plans/completed/req-53-budget-integration.md).
