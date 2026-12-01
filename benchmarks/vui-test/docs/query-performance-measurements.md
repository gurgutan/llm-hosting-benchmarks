# Измерение query path

Инструмент [REQ-55](specs/req-55-performance-measurements.md) запускается как
opt-in integration test. На общей базе профиль `split` измеряет page и hits
отдельно; профиль `legacy` использует combined search и aggregate API, доступные
на исходной базе. Он читает version/sources/metrics и сохраняет безопасный JSON
summary. Каталог Streams, ingestion и изменение workspace не вызываются.
Решение: [ADR-0048](adr/0048-performance-measurements.md).

## Синтетическая проверка инструмента

Из корня репозитория, используя установленную среду:

```bash
VUI_PERFORMANCE_MODE=mock VUI_PERFORMANCE_OUTPUT=/tmp/vui-performance-smoke.json UV_NO_SYNC=1 UV_CACHE_DIR=/tmp/uv-cache uv run --directory backend pytest tests/integration/test_performance_measurements.py -q --tb=short --show-capture=no
VUI_PERFORMANCE_MODE=mock VUI_PERFORMANCE_PROFILE=matrix VUI_PERFORMANCE_OUTPUT=/tmp/vui-performance-matrix.json UV_NO_SYNC=1 UV_CACHE_DIR=/tmp/uv-cache uv run --directory backend pytest tests/integration/test_performance_measurements.py -q --tb=short --show-capture=no
VUI_PERFORMANCE_MODE=mock VUI_PERFORMANCE_FAULTS=1 VUI_PERFORMANCE_OUTPUT=/tmp/vui-performance-faults.json UV_NO_SYNC=1 UV_CACHE_DIR=/tmp/uv-cache uv run --directory backend pytest tests/integration/test_performance_measurements.py -q --tb=short --show-capture=no
```

Без `VUI_PERFORMANCE_MODE` тест пропускается. Mock использует настоящий ASGI
stack, Pydantic validation, Search, компилятор, singleflight, VictoriaLogsClient
и metrics. Внешний transport выдаёт синтетические формы ответа с ограниченной
задержкой. Fault profile отдельно создаёт очередь разных producer keys,
совместный deadline одинаковых keys и HTTP overload. Он допускает ошибки,
partial и локальную отмену; healthy profile допускает только принятые результаты
и заранее заданные policy refusals.

Mock проверяет инструмент и lifecycle. Он не исполняет поиск и сортировку
VictoriaLogs, не измеряет сканирование данных и не доказывает ускорение stream
filter относительно field filter. Числа каждого прогона фиксируются в
[плане проверки](../.archive/docs/exec-plans/completed/req-55-measurements-integration.md),
а summary сохраняется вне Git.

## Матрица и область нагрузки

Smoke проверяет представительные сочетания; matrix последовательно покрывает
факторы, сохраняя жёсткий бюджет. Это не полное декартово произведение.

| Фактор | Значения |
|---|---|
| Range | 15m / 1h / 6h / 24h / 96h |
| Workspace scope | broad / stream selector / stream ID / field / phrase / negative |
| Operation | page / hits либо legacy search, scalar count / percentile / cardinality / field / time × field |
| Page | 1 / 10 / 100, по 20 строк |
| Trigger | manual / paced refresh |
| Concurrency | 1 / 5 / 20 |

Для grouping/cardinality есть явный finite widget scope по синтетическому полю
`container_service` со значениями `api` и `worker`. Он пересекается с workspace
scope; broad workspace с этим фильтром не является произвольной broad grouping.
Heavy workloads длиннее опубликованного range budget и policy cases проверяются
отдельно. Такой finite scope не измеряет стоимость группировки по произвольным
фактическим значениям; для REQ-60 отдельно проверяйте высокую кардинальность
и влияние на параллельный поиск на целевой версии VictoriaLogs. Отказы имеют собственные outcomes
и latency samples и не засчитываются как ускорившиеся успешные запросы.
Если ожидаемый отказ не получен, healthy проверка завершается ошибкой.

Страница 100 проверяет допустимый offset 1980 при лимите 20. В stream ID
используется фиктивное значение; совпадающий stream ID должен быть частью
отдельно подготовленного синтетического источника. Каталог для этого не читается.
`split` требует REQ-50 endpoints и бюджеты общей базы; `legacy` позволяет
запускать тот же helper на исходном API. Профиль API записывается в summary.
Для сравнения выбирайте один профиль, одинаковые payloads и конфигурацию.
Legacy time × field использует одинаковый fixed шаг `1d` на обеих базах;
split проверяет `1s`/`auto` и укрупнение REQ-52. Старый API может не возвращать
interval metadata: это обозначается `interval_metadata_available: false`,
actual step не угадывается. Mock исполняет текущий Python stack; проверка
старого сервера тем же helper предполагает явно выбранный loopback контур.

Refresh означает повторную HTTP-волну после завершения предыдущей с небольшой
паузой. Сценарий не исполняет browser scheduler, generation, retry/backoff или
полный sealed widget cycle. Одинаковые запросы внутри волны могут разделять
singleflight producer; после завершения следующая волна читает источник заново.
Fault saturation использует разные keys и поэтому не исчезает от дедупликации.

## Пределы и provenance

Конфигурация проверяется до первого вызова: конечны calls, concurrency, число
волн, общий deadline, timeout отдельного HTTP и размер ответа. По умолчанию:
2 волны, 2000 HTTP calls, 30 s на run, 2 s на HTTP и 512 KiB на response;
concurrency сценариев не превышает 20. Программный
helper допускает потолки 120 s / 10 s / 2 MiB / 5000 calls и 1–5 волн;
матрица, не помещающаяся в call budget, отклоняется до нагрузки. Deadline
прекращает запуск работы, отменяет текущие задачи и дожидается локального
cleanup. Mock закрывает Search producers до transport. Отмена локального HTTP
не доказывает остановку вычислений удалённого VictoriaLogs.
В mock отмена клиента передаётся как ASGI `http.disconnect`, а fixture ожидает
завершения handler. Простая отмена task в HTTPX ASGITransport не обеспечивает
cleanup дочерних Django tasks; real network transport этим wrapper не меняется.

Все запросы run используют один absolute UTC anchor: фиксированный в mock,
выбранный один раз при запуске либо явно заданный для loopback. Summary
сохраняет anchor, фактические диапазоны и interval metadata, query limits,
API profile, configuration, fixture identity, версию VUI, Git revision/tree
state и SHA256 runtime/helper/ASGI composition. Для сравнения до/после нужен
одинаковый явно выбранный anchor; один freeze внутри каждого запуска сам по
себе не делает два отдельных запуска одинаковыми.

`VUI_PERFORMANCE_API_PROFILE=legacy` выбирает исходный API contour;
по умолчанию используется `split`. `VUI_PERFORMANCE_ANCHOR=2026-10-01T00:00:00Z`
задаёт пример фиксированного anchor для заранее подготовленных данных.
`VUI_PERFORMANCE_WAVES` меняет число волн, сохраняя общий call budget.

Summary включает p50/p95/p99 nearest-rank и число samples, HTTP outcomes,
accepted/refused/failed latency, byte/row counters и дельты ограниченных metrics.
Request ID, Source ID/URL, raw query, события, credentials и query hash не
сохраняются. Release-версия и все сохраняемые enum/числа проверяются;
неподдерживаемые или malformed preflight responses отклоняются без тел ответа.

Для page `time_to_page` — время полного ответа `/search/page`; hits измеряется
независимо. Для legacy search это время combined ответа, который ждёт logs/hits.
`server_logs` и `server_hits` — серверные durations из `timings_ms`, включая их
очереди. `settled_cycle` — время завершения HTTP-волны при указанном concurrency,
включая cleanup при отмене; рендер и полную работу browser widgets оно не измеряет.
`first`/`repeat` отражают порядок волн и не гарантируют cold/warm cache.
На малой выборке p99 совпадает с максимумом и не является устойчивой оценкой хвоста.

## Метрики runtime

`/metrics` публикует process-local показатели:

| Метрика | Смысл |
|---|---|
| `vui_upstream_queue_wait_seconds{kind,outcome}` | Shared transport admission wait либо ранний heavy transport refusal |
| `vui_upstream_operation_duration_seconds{kind,status}` | Полная adapter attempt: heavy/shared transport admission и активная часть |
| `vui_upstream_request_duration_seconds{kind}` | Только активная upstream-часть |
| `vui_upstream_requests_total{kind,status}` | Attempt outcome, включая pre-HTTP queue/heavy reject; не число сетевых вызовов |
| `vui_upstream_cancellations_total{kind}` | Локальные queued/active CancelledError, включая producer deadline; причины разделяются statuses/outcomes |
| `vui_upstream_queued`, `vui_upstream_in_flight{kind}` | Текущие локальные состояния транспорта |
| `vui_parsed_logs_total{kind}`, `vui_parsed_bytes_total{kind}` | Успешно разобранные output items/bytes, не scanned rows/bytes |

`deadline` обозначает подтверждённое истечение owning timeout либо явный
TimeoutError. Singleflight передаёт producer timer; остальные Search операции
передают существующий request timer. У прямого adapter вызова без timer context
CancelledError остаётся `cancelled`; одно лишь elapsed время не доказывает его
причину. Singleflight retirement disarm сохраняет `cancelled` при раннем уходе
subscribers, даже если cleanup завершился после старого deadline. Прямой
TimeoutError не обязан увеличивать CancelledError counter.

Singleflight создаёт одну adapter attempt на уникальную unfinished operation;
HTTP metrics продолжают считать каждого subscriber. Поэтому их counts могут
различаться. Heavy/application queue до adapter входит в HTTP latency и
server timings, но не в transport histograms; preflight отказ до adapter
также не образует upstream attempt. Полная operation duration включает cleanup.
Legacy counter status `queue_full` и operation status `upstream_queue_full`
обозначают один транспортный отказ. Heavy refusal использует request/operation
status `aggregation_busy` либо `aggregation_capacity_unavailable` и queue
outcome `heavy_capacity`.

Kinds/statuses/outcomes имеют конечные allowlists; незнакомые значения становятся
`unknown`. HTTP page/hits routes различаются, неизвестные paths/methods
схлопываются, workspace identifiers заменяются placeholder. Labels не содержат
Source, request ID или query/hash. Parsed bytes не измеряют все wire bytes
при ошибке. Histograms сохраняют buckets/count/sum и не заменяют точные samples.
При недоступных metrics summary обозначает `available: false`; counter reset
помечается, отрицательные дельты отбрасываются.

Для attribution нужен один изолированный worker без посторонних запросов.
Scrape разных workers либо общий источник нагрузки не позволяет отнести
дельты одному run. Несколько workers/replicas требуют внешней агрегации.

## Явный read-only loopback запуск

Режим предназначен для заранее подготовленного отдельного синтетического VUI
стенда. Оператор проверяет Source и данные до запуска: loopback адрес приложения
сам по себе не ограничивает его upstream. Нужны явные URL, Source ID и read-only
opt-in; remote origins, URL credentials, query/fragment, redirects и environment
proxy не используются.

```bash
VUI_PERFORMANCE_MODE=loopback VUI_PERFORMANCE_ALLOW_READ_ONLY=1 VUI_PERFORMANCE_URL=http://127.0.0.1:8080 VUI_PERFORMANCE_SOURCE_ID=synthetic VUI_PERFORMANCE_OUTPUT=/tmp/vui-performance-local.json UV_NO_SYNC=1 UV_CACHE_DIR=/tmp/uv-cache uv run --directory backend pytest tests/integration/test_performance_measurements.py -q --tb=short --show-capture=no
```

Read-only запросы создают нагрузку. В этой задаче loopback/production режим не
запускался: параметры источника неизвестны. Инструмент не пишет на стенд и не
создаёт fixture. Stream fields, numeric fields, finite widget domain и anchor
должны соответствовать отдельно подготовленным синтетическим данным.

## Сравнение и внешняя приёмка

Зафиксируйте версии/build VictoriaLogs и VUI, workers/replicas, CPU/RAM/storage,
retention, dataset digest/cardinality, ingestion rate, budgets, cache policy,
workload/helper digest, API profile и anchor. Неизвестные upstream данные/ресурсы
обозначаются `unknown`/`not_measured`; инструмент не угадывает их по backend version.
Сохраните before/after JSON отдельно и сравнивайте совпадающие accepted cases.
Отказы бюджетов и уменьшение числа producer attempts оцениваются отдельно.

Начните со smoke; дополнительные сочетания и cold/warm/concurrent-ingestion
прогоны добавляйте в пределах конечных budgets. Для оценки хвостов согласуйте
достаточное число samples. Изменение production defaults выполняется отдельно.

Инструмент не собирает CPU/RAM/I/O, upstream scanned rows/bytes, реальные active
queries или истинное время остановки upstream после cancellation. Их сопоставляют
с отдельной телеметрией стенда. `query_stats`, discovery и диагностические запросы
к Source не добавляются к каждому пользовательскому действию. Синтетическая
проверка инструмента не устанавливает latency/throughput SLO.
