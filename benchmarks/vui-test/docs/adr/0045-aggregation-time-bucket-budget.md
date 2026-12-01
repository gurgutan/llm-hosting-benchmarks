# ADR-0045: Серверный бюджет временных интервалов агрегации

Принято 1 октября 2026 года по [REQ-52](../specs/req-52-time-bucket-budget.md).
Уточняет [ADR-0016](0016-aggregation-result-limits.md) в части детализации
времени; сохранение полного диапазона и отсутствие временного row limit действуют.

## Контекст

Фиксированный шаг `1s` на 96 часах создаёт сотни тысяч временных интервалов.
Обычный `auto` выбирает около 100, но единый серверный предел отсутствовал.
Потолок строк обрезал бы начало или конец диапазона и противоречил REQ-24.
Пользователь согласовал автоматическое укрупнение шага.

## Решение и причины

Search передаёт компилятору разрешённый `[start,end)` и обязательный положительный
целочисленный `VUI_MAX_AGGREGATION_BUCKETS` (предварительно 1000). Его публикует
Sources в `query_limits.max_aggregation_buckets`. Aggregate и editor preview
используют один серверный путь; оба порядка time × field проверяются одинаково.

Resolver считает число пересечений UTC-сетки, привязанной к Unix epoch:
`ceil(end_us / step_us) - floor(start_us / step_us)`. Целые микросекунды
сохраняют точность дробных границ; ровно совпавший конец не добавляет bucket.
См. [LogsQL: временные интервалы и UTC](https://docs.victoriametrics.com/victorialogs/logsql/#stats-by-time-buckets-with-timezone-offset).

Если выбранный шаг не помещается в бюджет, resolver перебирает существующие
удобные шаги только в сторону увеличения, затем увеличивает целое число дней
удвоением. Auto сначала сохраняет прежний выбор около 100 интервалов. Более
высокий бюджет сам по себе не делает его более подробным. Коррекция не обязана
находить самый мелкий из всех математически возможных шагов.

Длительность ограничена 9223372036 секундами — максимальным целым числом
секунд в положительном int64 nanoseconds. При удвоении дней resolver
останавливается на 106751 днях, затем при необходимости проверяет максимальный
шаг в секундах. Переполняющий или неточно представимый в float64 nanoseconds
пользовательский шаг даёт `INVALID_AGGREGATION`. Потеря точности может сдвинуть
границу внутри одного микросекундного диапазона. Невозможный безопасный бюджет
даёт `AGGREGATION_BUCKET_BUDGET_EXCEEDED` до I/O.
Это защита от насыщения duration parser и последующего преобразования
переполненного bucket в 1ns, подтверждённого на синтетическом VictoriaLogs
v1.52.0; см. [duration parser](https://github.com/VictoriaMetrics/VictoriaLogs/blob/v1.52.0/lib/logstorage/values_encoder.go#L930-L1019).

Compiler нормализует filter expressions: удаляет комментарии вне строковых
литералов и запрещает активные `options(...)` с item-level
`UNSUPPORTED_AGGREGATION_QUERY`. Query options могут отменить или сдвинуть
HTTP time range, а комментарий — скрыть скомпилированный stats pipe. Quoted
strings и raw backticks сохраняются; текст `options` внутри них допустим.
См. [глобальный фильтр времени](https://docs.victoriametrics.com/victorialogs/logsql/#ignore_global_time_filter-query-option).

Ready response содержит `time_intervals`: `grouping_id`, `requested_interval`,
`resolved_interval`, `resolution_reason` (`auto`, `bucket_budget` или `null`) и
`bucket_count` — число потенциальных временных интервалов, а не строк результата.
Graph и preview показывают фактический шаг; график строит разрывы и LogsQL
preview по нему. Draft, URL и сохранённый workspace сохраняют пользовательский шаг.

## Последствия

Диапазон и строки ответа не обрезаются. Field-only/scalar лимиты, timeout,
ограничение размера ответа и REQ-44 сохраняются. Бюджет времени не ограничивает
число серий и не заменяет отдельное REQ-53. Прежние сохранения совместимы.
Ошибки нельзя выдавать за успешный график: невозможный бюджет 1 для диапазона
через начало Unix epoch возвращает item-level
`AGGREGATION_BUCKET_BUDGET_EXCEEDED`; непредставимые UTC-границы —
`INVALID_AGGREGATION`, до upstream I/O.

## Проверка

Compiler и HTTP→Search→VictoriaLogsClient tests проверяют оба порядка группировок,
fixed/auto, точные и дробные UTC-границы, исходные параметры HTTP и полный результат.
Vitest/Chromium подтверждают metadata, график и Save/Load исходного шага.
Численный default требует нагрузочных измерений REQ-55 и не является SLO.
