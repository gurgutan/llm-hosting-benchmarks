# ADR-0048: ограниченные opt-in измерения query path

Дата: 1 октября 2026 года. Статус: принято для
[REQ-55](../specs/req-55-performance-measurements.md), с адаптацией к REQ-49–54.

## Контекст

Оценка P0 требует сравнимых чисел, но целевые ресурсы, версия VictoriaLogs,
данные и SLO неизвестны. Автоматический запрос реального источника создаёт
несогласованную нагрузку; raw query/события делают отчёт небезопасным.
Singleflight разделяет producer между HTTP subscribers, а finite scope и
heavy budgets отклоняют часть прежних workloads до upstream.

## Решение

Использовать opt-in integration test в существующем backend contour.
Ограничить calls/concurrency/deadline/response bytes. Mock использует production
ASGI stack над synthetic transport. Сетевой режим допускает только явно
выбранный literal loopback origin и Source с read-only opt-in. Каталог Streams
и записи не вызываются. API profile задаётся явно: split page/hits общей базы
либо legacy combined API для сравнения исходной реализации.

Все запросы run используют один absolute anchor. Accepted finite widget scopes,
ожидаемые policy refusals и faults разделяются. Summary сохраняет числовые
samples/counters и ограниченную provenance без query/identity; неизвестные
параметры целевого стенда обозначаются явно.

Process-local histograms измеряют transport queue и всю adapter attempt вместе
с shared/heavy transport admission. Labels имеют конечные allowlists, включая
page/hits routes. HTTP counters измеряют subscribers, adapter counters — unique
producer attempts с pre-HTTP refusals. Heavy/application queue до adapter
остаётся частью HTTP latency. Контекст существующего producer/request timeout
сообщает expiry adapter; таймеры, keys и cleanup ownership не меняются.
Без context elapsed время не доказывает причину CancelledError. Ранняя
singleflight cancellation с поздним cleanup не становится deadline.

## Причины и последствия

Helper является проверкой, а не management command или новым runtime capability.
API и пользовательский flow сохраняются. Faults используют разные keys для
saturation и одинаковые keys для deadline/sharing, поэтому deduplication не
прячет очередь. Mock закрывает Search до транспорта.
При локальной отмене mock dispatch передаёт ASGI `http.disconnect` и дожидается
обработчика: прямой task cancel HTTPX ASGITransport сам по себе не дренирует
дочерние задачи установленного Django handler. Это владение тестовой fixture;
runtime ASGI lifecycle и зависимости не меняются.

Output rows/bytes не означают scanned data. Mock проверяет инструмент, но не
скорость VictoriaLogs или SLO. Внешняя приёмка требует известного стенда и
одинаковых условий before/after. Скрытая Streams UI сохраняется, native
selectors документируются без discovery для каждого запроса.

## Проверка

Contract/integration tests проверяют bounded config, loopback gate, privacy,
malformed preflight, expected policy errors, sharing и deadline/cancel cleanup.
Opt-in smoke/matrix/faults выполняются на mock, `make check` и Chromium regressions
проверяют общую базу. [Инструкция](../query-performance-measurements.md),
[самостоятельная проверка](../../.archive/docs/exec-plans/completed/req-55-performance-measurements.md),
[совместная проверка](../../.archive/docs/exec-plans/completed/req-55-measurements-integration.md).
