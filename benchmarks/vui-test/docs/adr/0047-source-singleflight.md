# ADR-0047: Source-scoped singleflight без кэша результатов

Дата: 01.10.2026. Статус: принято в рамках самостоятельной реализации
[REQ-54](../specs/req-54-singleflight.md).
Уточняет отмену и deadlines [ADR-0039](0039-query-range-protection.md),
дополняет [ADR-0038](0038-independent-aggregate-concurrency.md).

## Контекст

Одновременные запросы одного абсолютного окна повторно выполняют одинаковые
query/page, hits и compiled aggregate. Дедупликация только внутри batch не
охватывает соседние HTTP-запросы. Первый подписчик не должен владеть общей
операцией: его отмена и короткий deadline не определяют срок остальных.

## Решение

Каждый `Search` владеет одним `SingleFlight` внутри worker event loop. Ключ
содержит тип операции, Source ID, AccountID/ProjectID и полный typed spec:
точный составленный query/filter/streams, абсолютные `start/end`, offset,
sort, limit, hits step либо compiled aggregation query и execution timeout.
Границы ключа приводятся к UTC, включая два разных момента повторяющегося часа
DST. Request ID и subscriber deadline исключены из ключа. Эквивалентность
произвольного LogsQL не предполагается.

Producer создаётся с фиксированным deadline из действующих настроек:
`VUI_SEARCH_DEADLINE_SECONDS` для query,
`VUI_COUNT_DEADLINE_SECONDS` для hits (совместная база REQ-50),
`VUI_AGGREGATE_DEADLINE_SECONDS` для aggregate. Этот срок включает ожидание
application semaphore и transport queue. Каждый subscriber имеет собственный
deadline и ждёт через `asyncio.shield`; новые подписчики срок producer не
продлевают. Объединение aggregate выполняется до heavy admission и application semaphore;
один producer занимает один heavy permit. Scope/budget preflight выполняется
до join, а response validation и metadata mappings сохраняются у subscriber.

Общий результат — upstream domain payload. Search отдельно собирает
request-scoped snapshot, warnings, widget IDs и metric mappings. Истечение
producer hits нормализуется в recoverable `UPSTREAM_TIMEOUT`: поздний
подписчик с готовыми событиями сохраняет partial result. Истечение срока
самого Search сохраняет `SEARCH_TIMEOUT`.

Завершённая запись удаляется; completed cache и межпроцессного состояния нет.
Уход всех подписчиков отменяет producer. Ключ сохраняется до окончания
cleanup, предотвращая параллельный дубликат. Late join после истечения срока
получает timeout; во время отмены до срока — retryable `UPSTREAM_OVERLOADED`.
Retirement отключает armed timer перед единственной отменой producer,
не изменяя исходный срок и не продлевая активную работу. Повторная отмена
subscriber или shutdown откладывается до окончания resource cleanup, затем
сохраняет CancelledError. Shutdown ждёт cleanup без повторного cancel;
lifespan закрывает Search перед его HTTP client.

Одновременно сохраняются максимум 64 producer-записи на Source/worker,
включая ожидающие и освобождающие ресурсы. Новая отличающаяся операция при
переполнении получает retryable `UPSTREAM_QUEUE_FULL`; существующая активная
запись допускает join. Этот cap действует также при отключённых семафорах.
Default задан в composition API `Search(max_inflight_operations=64)` и не
публикуется как SLO или новая environment-настройка.

## Последствия и проверка

Свежесть сохраняется: следующий завершённый поиск читает Source заново.
Разные workers, Source, tenants и абсолютные окна не разделяют операции.
Отмена HTTP не доказывает остановку вычисления на удалённой VictoriaLogs.
Discovery остаётся вне scope. Публичные request/response модели неизменны.

Async tests проверяют одну upstream-операцию, ключевую изоляцию, отмены,
deadlines, очередь, поздних подписчиков, overflow и shutdown. HTTP contract
test подтверждает независимые request IDs combined search; aggregate test
подтверждает собственные widget/metric IDs. Результаты:
[execution plan](../../.archive/docs/exec-plans/completed/req-54-singleflight.md).
