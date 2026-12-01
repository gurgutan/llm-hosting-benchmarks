# REQ-54: Объединение одинаковых незавершённых операций

Дата: 1 октября 2026 года. Статус: совместная реализация и проверки завершены на базе REQ-49–53
в `codex/req-54-singleflight-integration`, база `6c00c92`, версия 0.1.21.
[Ветки и результаты проверки](../reports/query-performance-implementation-2026-10-01.md).

## Основание и независимость

Первоначальная самостоятельная реализация: [план P0](../exec-plans/active/query-performance-p0.md) и запрос пользователя
реализовать каждое требование отдельно. Ветка: `codex/req-54-singleflight`. Все ветки созданы
от общей базы `3841077` ветки `codex/query-performance-p0-plan`;
реализация не зависит от кода остальных требований. Совместная интеграция
и production deployment выполняются отдельно.

## Требования

1. Дедупликация page/query, hits и compiled aggregate внутри одного Source/worker, без completed cache и межпроцессного состояния.
2. Ключ содержит operation, source/tenant scope, точный query/filter/streams, absolute range и параметры сортировки/лимита/interval/compiled spec. Request IDs отделены от общего payload.
3. Фиксированный producer deadline включает очередь, не продлевается поздними подписчиками. Subscriber имеет свой deadline; отмена одного не отменяет остальных.
4. Отмена всех подписчиков, deadline и shutdown освобождают producer/запись. Число записей ограничено; недостаточный бюджет late join не создаёт параллельный дубликат.

## Приёмка

Async mock tests доказывают одну upstream-операцию одной активной записи, ключевую изоляцию, отмены первого/всех, late join, deadline/overflow/shutdown и отсутствие утечек.

Полный `make check`, релевантные integration/contract checks, а для UI —
Playwright и build. Результаты и ограничения фиксируются в отдельном execution
plan требования. Численные defaults уточняются измерениями и не являются SLO.

## Реализация и ограничения

`Search` объединяет typed query/hits/compiled aggregate до очередей и собирает
ответы с независимыми request IDs. Абсолютные моменты в ключах сравниваются
в UTC, сохраняя различие DST fold. Source/tenant scope задаётся composition
root. Producer имеет фиксированный срок: Search deadline для query,
count deadline для hits и aggregate deadline для агрегаций; первый subscriber
не ограничивает его своим deadline. Timeout
producer hits сохраняет готовые события позднего Search как partial result.

Максимум — 64 записи на Source/worker, включая очередь и cleanup.
Переполнение возвращает `UPSTREAM_QUEUE_FULL`; join истёкшей или отменяемой
операции не создаёт дубликат. Shutdown дожидается cleanup до закрытия HTTP
client. Численные defaults не подтверждены целевой нагрузкой. Discovery,
completed cache и обмен между workers не входят в требование.

Решение: [ADR-0047](../adr/0047-source-singleflight.md).
Проверки: [завершённый план](../../.archive/docs/exec-plans/completed/req-54-singleflight.md).

По запросу пользователя REQ-54 слит fast-forward в
`codex/query-performance-p0-plan` коммитом `0fc722a`; общая ветка содержит REQ-49–54.

Совместная приёмка: [план и результаты](../../.archive/docs/exec-plans/completed/req-54-singleflight-integration.md).
