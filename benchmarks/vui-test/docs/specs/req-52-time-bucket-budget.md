# REQ-52: Бюджет временных интервалов агрегации

Дата: 1 октября 2026 года. Статус: реализовано и совместно проверено
с REQ-49–51; слито fast-forward в `codex/query-performance-p0-plan` (`e6c00f1`).
[Ветки и результаты проверки](../reports/query-performance-implementation-2026-10-01.md).

## Основание и независимость

[План P0](../exec-plans/active/query-performance-p0.md) и запрос пользователя
реализовать каждое требование отдельно. Ветка: `codex/req-52-time-bucket-budget`. Все ветки созданы
от общей базы `3841077` ветки `codex/query-performance-p0-plan`;
реализация не зависит от кода остальных требований. Совместная интеграция
и production deployment выполняются отдельно.

Текущая совместная реализация основана на `e5b6761` общей ветки и сохраняет
REQ-49–51; исходная самостоятельная ветка не изменяется.
[План и совместные проверки](../../.archive/docs/exec-plans/completed/req-52-bucket-integration.md).

## Требования

1. Единый серверный предел buckets применяется к auto и фиксированному шагу, aggregate и preview. Предварительный default: VUI_MAX_AGGREGATION_BUCKETS=1000.
2. При превышении шага сервер автоматически укрупняет interval с учётом UTC alignment и полного [start,end); края диапазона не обрезаются.
3. В response доступны requested/resolved interval и причина коррекции; editor/graph показывают фактический шаг. Сохранённое пользовательское значение не перезаписывается.
4. Предел опубликован через query_limits. Обе позиции time grouping поддержаны; budget проверяется и для прямого API.
5. Compiler сохраняет только filter expressions: `options(...)`, включая
   вложенные query options, возвращают item-level `UNSUPPORTED_AGGREGATION_QUERY`
   до upstream. Комментарии вне строк удаляются перед компиляцией, текст
   строковых литералов сохраняется. Это исключает обход HTTP time range и
   комментарии, скрывающие добавленную агрегацию.
6. Шаг должен укладываться в длительность upstream: не более 9223372036 секунд.
   Слишком большой запрошенный шаг даёт `INVALID_AGGREGATION`; укрупнение
   не генерирует переполняющий шаг. Если безопасный шаг не найден, возвращается
   `AGGREGATION_BUCKET_BUDGET_EXCEEDED` без изменения диапазона и upstream I/O.
   Длительность также должна точно представляться в используемом upstream
   float64 nanoseconds; потеря точности отклоняется с `INVALID_AGGREGATION`.

## Приёмка

Compiler/API/contract tests на границах UTC, fixed/auto и обоих порядках time×field; browser показывает изменённый шаг. REQ-24/ADR-0016 уточняются только для данного требования.

Полный `make check`, релевантные integration/contract checks, а для UI —
Playwright и build. Результаты и ограничения фиксируются в отдельном execution
plan требования. Численные defaults уточняются измерениями и не являются SLO.
