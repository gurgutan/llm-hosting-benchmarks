# REQ-55: Повторяемые измерения query path

Дата: 1 октября 2026 года. Статус: реализовано и проверено в отдельной ветке.
[Ветки и результаты проверки](../reports/query-performance-implementation-2026-10-01.md).
Совместная приёмка с REQ-49–54 пройдена в
`codex/req-55-measurements-integration` от `e4cf62b`, версия 0.1.21.
[Execution plan](../../.archive/docs/exec-plans/completed/req-55-measurements-integration.md).
По последующему запросу пользователя изменения слиты fast-forward в
`codex/query-performance-p0-plan` (`56158e5`). Внешняя нагрузочная приёмка не выполнялась.

## Основание и независимость

[План P0](../exec-plans/active/query-performance-p0.md) и запрос пользователя
реализовать каждое требование отдельно. Ветка: `codex/req-55-performance-measurements`. Все ветки созданы
от общей базы `3841077` ветки `codex/query-performance-p0-plan`;
реализация не зависит от кода остальных требований. Совместная интеграция
и production deployment выполняются отдельно.

## Требования

1. Добавить безопасный opt-in сценарий измерений, который использует существующие API и не требует других веток. Синтетический/mock контур достаточен для проверки инструмента.
2. Фиксировать p50/p95/p99 latency, count операций, очередь, отмены, ошибки и byte/row counters без raw query, Log Events, credentials или query hash в labels.
3. Матрица manual/refresh, 15m/1h/6h/24h/96h, broad/stream/field scope, страницы и типовые агрегаторы, concurrency 1/5/20. Ограничить объём/длительность самого сценария.
4. Документировать явные stream selectors LogsQL; Streams UI скрыта и hidden saved selection не применяется. На API discovery не добавлять нагрузки ради оценки каждого запроса.
5. Результаты до/после сравнивать на одинаковых версии/данных/ресурсах. Без параметров целевого стенда не запускать production нагрузку и не обещать SLO.

## Приёмка

Контрактный smoke инструмента и mock нагрузка с безопасным JSON summary; тесты observability. Числа синтетической проверки отделяются от внешней нагрузочной приёмки, которая требует параметров стенда.

Полный `make check`, релевантные integration/contract checks, а для UI —
Playwright и build. Результаты и ограничения фиксируются в отдельном execution
plan требования. Численные defaults уточняются измерениями и не являются SLO.

## Совместная база REQ-49–54

Профиль API сохраняется явно: отдельные page/hits либо legacy combined search.
Все запросы run используют один absolute anchor. Для accepted grouping и
cardinality задаётся явный finite widget scope; expected budget refusals
имеют отдельные outcomes и latency. Отказ не является успешным ускорением.
Actual ranges/intervals и опубликованные budgets сохраняются в безопасной
provenance. Singleflight counts относятся к unique producer attempts,
HTTP metrics — к subscribers; saturation использует разные keys.
Deadline и user cancellation разделяются без изменения producer ownership.

[Порядок запуска и интерпретация](../query-performance-measurements.md),
[ADR-0048](../adr/0048-performance-measurements.md).
