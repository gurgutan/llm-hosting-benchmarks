# ADR-0046: Конечная область группировок и тяжёлых агрегаций

Принято 1 октября 2026 года в [REQ-53](../specs/req-53-group-series-budget.md).
Уточняет технические ограничения [ADR-0016](0016-aggregation-result-limits.md)
и дополняет независимые семафоры [ADR-0038](0038-independent-aggregate-concurrency.md).

[ADR-0054](0054-dynamic-field-grouping.md) заменяет обязательное перечисление
значений полей группировки проверкой числа фактических групп результата.
Ниже сохранено описание поведения версии 0.1.22 и исходного решения;
ограничения тяжёлых метрик и admission действуют с уточнениями REQ-60.

## Контекст

Выходной `limit` после `stats` не ограничивает построение всех групп.
VictoriaLogs документирует bounded `uniq ... limit`, но discovery и последующая
агрегация на mutable источнике не имеют общего snapshot. Маска найденных
значений может скрыть новые категории. Целевая версия и нагрузочный стенд
неизвестны; безопасная произвольная группировка не подтверждена.

## Решение

Search допускает группировку только при доказуемой конечной области каждого
поля, заданной пользователем exact/in литералами LogsQL. Поддержанный subset —
полная конъюнкция фильтров с ASCII-letter-leading строками, empty и строковыми
JSON-массивами. Numeric/IP/time literals и wildcard field names не используются
в доказательстве из-за typed canonicalization и расширения имён VictoriaLogs.
Фильтры workspace и widget сохраняют свою область; общая normalization REQ-52
удаляет комментарии вне literals до композиции с Streams и scope proof.
Discovery/remasking отсутствует.

До HTTP проверяются произведение областей (серии для time×field), количество
UTC buckets окна `[start,end)` по фактическому шагу REQ-52, технический
бюджет групп, пользовательский
row_limit и heavy range. `cardinality` дополнительно требует конечную область
поля метрики; непустые различные значения ограничены group budget на каждую
группу/метрику. Общий distinct state умножается на группы, метрики и upstream
shards. Percentile memory bound не подтверждён; range/admission/deadline
ограничивают окно и lifetime, но не гарантируют память, CPU или SLO.

Предварительные конфигурируемые/public limits: 100 серий, 2000 групп, 1h heavy
range, 1 heavy concurrent и 4 queued. Heavy admission конечен всегда. При
включённом транспортном admission сохраняются последний слот и последнее
место очереди для остальных операций, включая страницы событий; при одном
слоте heavy отклоняется. Прежнее отключение общих/aggregate семафоров через
empty/`None` не отменяет новый heavy budget.

## Последствия и проверка

Прежняя произвольная группировка и неограниченный `cardinality` дают явный
item error до основной операции. Пользователь может задать, например,
`service:in("api","worker")`; UI показывает причину и пример. Серии не
выбираются автоматически, нарушение области источником не превращается в
partial ready. Scalar sibling и события остаются доступны.

Contract/mock tests проверяют preflight без HTTP, typed/wildcard proof,
mutable/missing/empty/JSON категории, UTC edges, queue/deadline/cancellation,
page progress и response violations; Playwright — item error и исправление
фильтра. Стендовые пределы и нагрузочная приёмка выполняются отдельно.

Основание upstream: [uniq](https://docs.victoriametrics.com/victorialogs/logsql/#uniq-pipe),
[exact/in](https://docs.victoriametrics.com/victorialogs/logsql/#multi-exact-filter),
[count_uniq](https://docs.victoriametrics.com/victorialogs/logsql/#count_uniq-stats),
[quantile](https://docs.victoriametrics.com/victorialogs/logsql/#quantile-stats),
[typed encoder](https://raw.githubusercontent.com/VictoriaMetrics/VictoriaLogs/master/lib/logstorage/values_encoder.go),
[wildcard field semantics](https://raw.githubusercontent.com/VictoriaMetrics/VictoriaLogs/master/lib/logstorage/filter_generic.go).
