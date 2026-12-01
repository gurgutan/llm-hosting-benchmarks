# Независимые реализации требований производительности P0

Дата: 1 октября 2026 года. Основание: [анализ P0 и план](../exec-plans/active/query-performance-p0.md),
[предварительный отчёт](query-performance-analysis-2026-09-08.md) и решение
пользователя реализовать каждое требование в отдельной ветке от текущей.

Статус: все семь требований реализованы, проверены и закоммичены отдельно.

## Общая база и независимость

Общий коммит `3841077d7351bd88ca8addc523703def8ec4532f`
(`docs(performance): define independent P0 requirements`) содержит план и семь
спецификаций поверх исходного кода `b0277d0` версии 0.1.20.
Каждая ветка начинается непосредственно от этого коммита, использует исходный
runtime и реализует только своё требование. Соседние реализации не переносились
между ветками. Каждый результат оформлен отдельным проверенным коммитом.
Проверка Git ancestry
подтвердила ровно один коммит каждой ветки и общий непосредственный parent
`3841077`. Все семь worktree чистые; `git diff --check` прошёл для каждого
изменения относительно общей базы.

На момент завершения самостоятельных реализаций ветка
`codex/query-performance-p0-plan` содержала определения требований и этот
отчёт; runtime семи веток в неё ещё не был интегрирован. Merge, push, bump
версии и production deployment в первоначальную задачу не входили.
Последующие интеграции описаны ниже отдельно.

## Требования и ветки

| Требование | Итоговое поведение | Ветка | Коммит |
|---|---|---|---|
| [REQ-49](../specs/req-49-refresh-scheduler.md) | Refresh ждёт завершения Search и производных запросов; bounded backoff/jitter, защита отмен и раскрытого события | `codex/req-49-refresh-scheduler` | `e46030ecb7be57df26af124355823ef4ac34eaab` |
| [REQ-50](../specs/req-50-independent-page-count.md) | Page и hits независимы; события видны до count, стандартный цикл использует две операции, следующая страница — одну | `codex/req-50-independent-page-count` | `8b7ca4c38d53b06ffaf30eb1aca055bbf74757f1` |
| [REQ-51](../specs/req-51-pagination-depth.md) | Сервер отклоняет offset выше cap до upstream; UI различает конец выборки и технический предел | `codex/req-51-pagination-depth` | `831675f4d2f3baf14372529cc467f39693fabc2c` |
| [REQ-52](../specs/req-52-time-bucket-budget.md) | Шаг fixed/auto укрупняется с точным учётом UTC buckets; график использует фактический шаг, Save/Load сохраняет исходный | `codex/req-52-time-bucket-budget` | `5f20bedb7bd0654d442c01359abbd039fa38e29c` |
| [REQ-53](../specs/req-53-group-series-budget.md) | Конечные бюджеты групп/серий и тяжёлых метрик; недоказуемая область и превышение дают явную ошибку до агрегации | `codex/req-53-group-series-budget` | `88e96de476d005ecf8c74013d4a0d999ee17616f` |
| [REQ-54](../specs/req-54-singleflight.md) | Одинаковые активные query/hits/aggregate разделяют producer; независимые подписчики, фиксированный deadline и корректный cleanup | `codex/req-54-singleflight` | `ed66e3fcdb7bd57cba86c42b00d4ae35d60ef785` |
| [REQ-55](../specs/req-55-performance-measurements.md) | Безопасные queue/operation metrics и ограниченный opt-in runner существующих API, документация явных LogsQL scopes | `codex/req-55-performance-measurements` | `76cc1510e0d54a36e5abb1649be5cd8280b1484c` |

Подробные решения и проверки находятся в каждой ветке: ADR-0042–0048,
соответствующая спецификация и
`.archive/docs/exec-plans/completed/req-<номер>-<имя>.md`.
Для review веток сохранены отдельные worktree `/tmp/vui-perf-49` …
`/tmp/vui-perf-55`. Временные dependency symlinks не являются частью коммитов;
установка зависимостей выполняется обычными командами проекта.

## Проверки самостоятельных реализаций

Каждая ветка проверена на общей исходной базе. `make check` включает Ruff,
ty, backend pytest, TypeScript и Vitest. Исходный контур перед изменениями:
340 backend и 311 frontend tests passed, 7 внешних integration tests skipped.

| Ветка | Backend passed | Frontend passed | Дополнительная проверка |
|---|---:|---:|---|
| REQ-49 | 340 | 338 | Build; 47 Chromium E2E, после последнего исправления повторены 8 затронутых сценариев |
| REQ-50 | 391 | 338 | OpenAPI и build; 98 Chromium E2E / 1 условный skip, после последних исправлений 19 затронутых passed; synthetic VictoriaLogs smoke |
| REQ-51 | 371 | 316 | OpenAPI и build; 9 Chromium E2E, включая экспорт 10 000 событий и context/drilldown |
| REQ-52 | 389 | 315 | OpenAPI и build; 13 Chromium E2E, обе Compose-конфигурации |
| REQ-53 | 386 | 312 | OpenAPI и build; 10 Chromium E2E passed, 1 подтверждённый исходный сбой; CLI проверил scope error → filter → ready и изоляцию ошибок |
| REQ-54 | 383 | 311 | Async lifecycle, refcount, producer/subscriber deadlines, late join, shutdown и DST fold; frontend runtime не менялся |
| REQ-55 | 365 | 311 | 44 целевых теста; opt-in smoke, 90-case matrix и fault profile через production ASGI stack с mock upstream |

В штатном `make check` семи веток внешние проверки пропущены без целевого
стенда: 7 skips; у REQ-55 дополнительно пропущен opt-in measurement entrypoint
(всего 8), который отдельно успешно запускался в трёх mock профилях.
ASGI fixtures зависали в sandbox; те же проверки прошли вне sandbox без
изменения runtime или конфигурации ради среды.

В REQ-53 старый E2E `requires review before executing legacy percentiles and
preserves the old title` не находит region «Результат поиска»; тот же сбой
воспроизведён на чистом frontend из `3841077` на отдельном порту. Исправление
этого исходного сбоя не включалось в требование производительности. Новые
budget/error/recovery пути проверены отдельно через Playwright CLI.

В REQ-50 одноразовый VictoriaLogs v1.52.0 на loopback подтвердил согласованность
новых page/hits с точным count, включая дробные границы, OR и разрешённый
pipeline. Собственный контейнер удалён после проверки. Это проверка семантики
на синтетических данных, не нагрузочная приёмка целевого источника.

Независимый review закрыл замечания по scheduler resume и поздним ошибкам,
stale/preview count, UTC edges, producer cleanup и typed key, доказательству
конечной области агрегаций. Новые случаи закреплены регрессионными тестами.
В каждой ветке обновлены затронутые спецификации, ADR, архитектура и инструкции.
Новые локальные ссылки проверены; отсутствующие исторические архивные ссылки
подтверждены на общей базе и не восстанавливались в этой задаче.

## Численные пределы и ограничения продукта

Начальные технические defaults: offset 9 900 (100 страниц по 100 событий),
1 000 временных buckets, 100 серий, 2 000 выходных групп, 1 час для
percentile/cardinality, count deadline 6 секунд, 64 активные singleflight
записи. Это конфигурация самостоятельных реализаций, а не нагрузочные SLO.

REQ-53 сужает прежние произвольные field-groupings: безопасный предел должен
доказываться консервативным подмножеством exact/in LogsQL фильтров по каждому
полю группировки. Поддерживаются символические литералы с первой ASCII-буквой,
empty и JSON-array строки. Numeric/IP/time литералы и wildcard field names не
используются как доказательство. Для точного `cardinality` конечная область
требуется также по полю метрики. Неизвестный бюджет отклоняется до upstream;
автоматического top-N и маскирования новых категорий нет. Distinct-state bound
относится к группе/метрике; общий объём зависит от групп, метрик и shards.
Предел памяти percentile не заявляется. Heavy admission резервирует ёмкость
для page при включённом transport admission.

Streams UI остаётся скрытой, saved stream selection не применяется. Поиск по
всем стримам сохраняется; сужение выполняется явными LogsQL фильтрами.
Это выбранное продуктовое ограничение, не гарантия отсутствия широких запросов.

## Синтетические измерения REQ-55

Safe JSON с точным commit `76cc1510e0d54a36e5abb1649be5cd8280b1484c` и
`tree_state=clean` сохранён вне Git в `/tmp/vui-req55-{smoke,matrix,faults}.json`.

| Профиль | Сценарии | HTTP calls | Physical upstream calls | Результат |
|---|---:|---:|---:|---|
| Healthy smoke | 8 | 128 | 176 | 124 успешных действия |
| Healthy matrix | 90 | 1 564 | 1 820 | 1 560 успешных действий |
| Faults | 8 | 128 | 120 | 56 queue-full rejects, 7 cancellations, 10 upstream overloads |

Во всех профилях peak active upstream = 4, после завершения active/queued/
in-flight = 0; общий wall-clock budget не исчерпан. Артефакты содержат
числовую telemetry, p50/p95/p99, outcomes и безопасную provenance без payloads.

Manual/refresh в runner — HTTP waves; frontend scheduler проверяется отдельно
в REQ-49. Runner независим от REQ-50 и использует исходный combined Search:
его HTTP latency не является отдельным временем показа событий/count.
Output rows/bytes не являются scanned rows/bytes; метрики process-local;
first/repeat не доказывают cold/warm cache. Малые sample counts и mock latency
не характеризуют VictoriaLogs и не определяют production SLO.

## Проверка общего отчёта

Сопоставлены все семь полных SHA и названия веток с Git refs, проверены
непосредственные parents, число коммитов, чистота worktree и diff.
В 14 затронутых документах проверены 23 новые локальные ссылки: ошибок нет.
Первоначальная подготовка этого отчёта меняла только документацию; runtime
tests выполнены в ветках соответствующих реализаций. Последующие интеграции
описаны ниже отдельно.

## Следующий контур приёмки

Совместная интеграция семи веток требует отдельного review общих backend/
frontend контрактов и повторных combined lifecycle/browser checks. Она не
выполнялась в рамках независимых реализаций. По последующему запросу пользователя
REQ-49 интегрирован в общую ветку `codex/query-performance-p0-plan`: runtime
и тесты идентичны проверенному `e46030e`, пересечения затрагивают документацию.
После объединения повторены TypeScript и Vitest: 338 tests passed;
19 новых локальных ссылок корректны, `git diff --check` прошёл.
REQ-50 объединён с REQ-49 в отдельной ветке `codex/req-50-refresh-integration`
от `6bd6d75` без изменения самостоятельных refs. Page, root/custom count,
очереди таблиц и aggregate batch входят в общий refresh-цикл; ручные page/widget
операции сохраняются при раскрытии во время pending auto count. Terminal stale
и сохранение ошибок подтверждены новыми регрессиями и независимым review.
`make check`: 391 backend passed / 7 external skipped, 374 frontend passed;
Ruff/ty/TypeScript, build и OpenAPI synchronization прошли. Chromium: 111 passed,
1 условный timezone skip; после последних двух fixes 11 refresh-cases passed.
[Подробная совместная приёмка](../../.archive/docs/exec-plans/completed/req-50-refresh-integration.md).
По последующему запросу пользователя REQ-50 слит fast-forward в общую ветку
`codex/query-performance-p0-plan` (`b3892f9`); конфликты отсутствуют, runtime
идентичен проверенному коммиту. Рабочая ветка не публиковалась.
REQ-51 совместно проверен с ними в отдельной ветке `codex/req-51-page-count-integration`
от `dbf692a`: один серверный валидатор защищает legacy `/search` и
`/search/page`, UI cap действует при любом состоянии независимого count.
Исходная ветка `831675f` сохранена. Count не повторяется при перелистывании;
refresh и выборочная отмена сохраняют ручные page/widget операции.
`make check`: 440 backend passed / 7 внешних skipped, 383 frontend passed;
Ruff/ty/TypeScript, OpenAPI и build прошли. Targeted backend: 100 passed,
пять затронутых frontend unit files: 65 passed. Независимый review без
замечаний. Targeted Chromium: 18 passed; полный suite: 116 passed,
1 условный timezone skip. Cap=0 сохраняет реальный download 10000 событий;
pending/late count не расширяет навигацию. По последующему запросу пользователя
REQ-51 слит fast-forward в `codex/query-performance-p0-plan` (`7105e27`)
без конфликтов; runtime идентичен проверенному коммиту. Общая ветка содержит
REQ-49–51; исходные самостоятельные ветки сохранены. Push не выполнялся.
[Совместный план REQ-51](../../.archive/docs/exec-plans/completed/req-51-page-count-integration.md).
REQ-52 совместно реализован и проверен с REQ-49–51 в
`codex/req-52-bucket-integration` от `e5b6761`. Бюджет времени сохраняет
query limits REQ-50/51 и scheduler REQ-49; fixed/auto metadata проходит в graph
и editor preview, исходное предпочтение сохраняется через Save/Load.
Direct API не обходит временной бюджет через query options, комментарии,
duration overflow или потерю float64 точности большого шага. Эти дефекты
обнаружены независимым review и устранены до upstream I/O.

Итоговый `make check`: 548 backend passed / 7 внешних skipped, 387 frontend
passed; Ruff/ty/TypeScript, OpenAPI и production build прошли. 38 выбранных
Chromium E2E passed: actual step при blocked count, preview/Save/Load,
refresh, independent page/count и offset cap. Обе Compose config проверки
прошли с синтетическими settings. Узкая проверка VictoriaLogs v1.52.0
подтвердила `ignore_global_time_filter` и переход переполненных 131072d/
9223372037s в наносекундный bucket; контейнер остановлен. Это parser evidence,
не нагрузочное измерение. Финальный независимый review без замечаний.
[Совместный план REQ-52](../../.archive/docs/exec-plans/completed/req-52-bucket-integration.md).

На момент передачи на review общая ветка оставалась на `e5b6761`.
По последующему запросу пользователя результат закоммичен (`e6c00f1`) и слит
fast-forward в `codex/query-performance-p0-plan`, без конфликтов. Код совпадает
с проверенным коммитом; общий контур содержит REQ-49–52. Статусы документации
обновлены отдельно, ссылки и diff проверены. Push и выпуск не выполнялись.
Исходная ветка `codex/req-52-time-bucket-budget` остаётся на `5f20bed`.
REQ-53–55 остаются самостоятельными. Для нагрузочной приёмки нужны
версия VictoriaLogs, hardware/topology, данные, ingestion, concurrency/query
mix и ожидаемый SLO. После их получения сравниваются одна база и одна
интегрированная версия на одинаковом стенде; пределы уточняются измерениями.

## Совместная приёмка REQ-53 с REQ-49–52

Ветка `codex/req-53-budget-integration` создана от `4138d42` общей ветки
оптимизации после bump до 0.1.21. Перенесены finite scopes, группы/серии,
cardinality и heavy admission из `88e96de`; исходная ветка сохранена.
Бюджет групп использует фактические UTC buckets REQ-52; комментарии удаляются
до композиции с Streams и scope proof, query options отклоняются явно.
Page/count/depth limits, deadlines, исходный fixed/auto шаг и metadata сохраняются.

Полный `make check`: 613 backend passed / 7 внешних skipped, Ruff/ty,
TypeScript и 388 frontend passed. Production build, OpenAPI и обе Compose
config проверки прошли. 43 Chromium E2E passed: 5 новых budget/recovery и
38 регрессионных. 14 новых HTTP→Search→MockTransport случаев проверяют оба
порядка группировок, fixed/auto и точную границу групп, streams/comments,
empty/intersected scopes и escaped literals. Четыре дополнительных lifecycle
теста проверяют page при heavy+count, отмену/timeout транспортной очереди,
общий batch deadline во всех очередях и успешную следующую операцию.
Независимые scope/admission review завершены; найденный precision/underflow
ложного ready для cardinality устранён точной Decimal validation и regression
cases. Документация сверена с кодом; новых отсутствующих локальных ссылок нет.

Изменения подготовлены для review; commit, merge и push в этом запросе не выполнялись.
Проверки синтетические: рабочая VictoriaLogs, PostgreSQL и нагрузочная
приёмка не запускались. Численные defaults предварительные, memory/CPU/SLO
percentile не заявляются. [План и результаты](../../.archive/docs/exec-plans/completed/req-53-budget-integration.md).

По последующему запросу пользователя REQ-53 зафиксирован коммитом `73d58d0`
и слит fast-forward в `codex/query-performance-p0-plan`. Общая ветка содержит
REQ-49–53; код совпадает с прошедшей совместную приёмку реализацией, push не выполнялся.

## Совместная приёмка REQ-54 с REQ-49–53

Ветка `codex/req-54-singleflight-integration` создана от `6c00c92` общей ветки
оптимизации после явно запрошенного merge REQ-53 (`73d58d0`), версия 0.1.21.
Перенесён singleflight `ed66e3f`: дополнительно объединены новые page/hits
endpoints REQ-50; hits producer использует count deadline, heavy admission и
aggregate semaphore принадлежат одному общему producer. Widget metadata и
result validation REQ-52/53 сохраняются у каждого subscriber.

Review выявил NaN/Inf/bool обход cap и две cleanup races. Positive-int budget,
retirement timer disarm и защищённый drain устраняют их. Completed cache
отсутствует; Source/tenant/full spec keys и UTC/DST folds сохраняются.
Отмена всех subscribers сохраняет ключ до окончания cleanup, повторный cancel
не прерывает освобождение ресурсов; lifespan закрывает client после drain.

Полный `make check`: Ruff/ty, 676 backend passed / 7 внешних skipped,
TypeScript и 388 frontend passed. 43 Chromium regressions, production build и
OpenAPI passed; публичные schema/types неизменны. Девять новых joint tests
подтверждают HTTP page/hits sharing/cancel, key isolation, один heavy permit,
независимые fixed/auto metadata и item errors. Четыре новых cleanup scenarios
проверяют original deadline и повторные отмены subscriber/shutdown, включая
настоящий lifespan с MockTransport. Документация сверена с кодом.

REQ-54 подготовлен для review; commit/merge/push не выполнялись. Live источник,
PostgreSQL, deployment и нагрузочная приёмка не запускались. Defaults не SLO.
[План и результаты](../../.archive/docs/exec-plans/completed/req-54-singleflight-integration.md).

По последующему запросу пользователя REQ-54 зафиксирован коммитом `0fc722a`
и слит fast-forward в `codex/query-performance-p0-plan`. Общая ветка содержит
REQ-49–54; runtime совпадает с проверенным, push не выполнялся.

## Совместная приёмка REQ-55 с REQ-49–54

Ветка `codex/req-55-measurements-integration` создана от `e4cf62b` после
запрошенного merge REQ-54, версия 0.1.21. Самостоятельный `76cc151` сохранён.
Runner адаптирован к split page/hits, finite widget scope, отдельным policy
refusals и singleflight. Legacy профиль сохраняет combined API, fixed `1d` и
явное отсутствие interval metadata старого ответа. Каждый run имеет один
absolute anchor, config/budgets и проверенные actual ranges/intervals.

Runtime metrics измеряют unique adapter attempts, включая heavy pre-HTTP
refusals, и ограничивают routes/kinds/statuses/outcomes. HTTP metrics считают
subscribers. Actual owning timer context разделяет deadline и cancellation,
не меняя timers/keys/lifecycle. Review устранил false deadline после cleanup
и accepted malformed legacy response без hits/timings. Mock передаёт ASGI
disconnect и дренирует dispatches, Search и transport; global cutoff,
повторная отмена и propagation cleanup errors проверены.

`make check`: Ruff/ty, 746 backend passed / 8 skipped, TypeScript и
388 frontend passed. OpenAPI/build, 43 Chromium regressions и независимые
review прошли. Scoped helper tests: 58 passed; runtime: 103 passed.
Финальные opt-in mock прогоны:

| Profile | Cases | HTTP calls | Accepted | Policy refusal | Physical upstream |
|---|---:|---:|---:|---:|---:|
| Split smoke | 12 | 152 | 142 | 6 | 18 |
| Split matrix | 107 | 1828 | 1508 | 316 | 184 |
| Split faults | 15 | 234 | 142 | 6 | 33 |
| Legacy smoke | 8 | 136 | 132 | 0 | 26 |

Faults дополнительно дали 80 HTTP 5xx и 2 HTTP 4xx; они входят в failed samples,
политические отказы — в refusal samples. Source digest всех JSON совпадает
с итоговым кодом. Во всех профилях active/retained producers и final gauges = 0,
counter reset = false. Physical counts зависят от late arrivals и не являются
константой или speedup. Mock не измеряет scanning, real VictoriaLogs latency
или SLO.

Документация сверена с кодом. После совместной приёмки REQ-55 подготовлен для review; commit/merge/push,
bump, live/loopback/production benchmark, PostgreSQL и deployment не выполнялись.
[План и результаты](../../.archive/docs/exec-plans/completed/req-55-measurements-integration.md),
[порядок измерений](../query-performance-measurements.md).

По последующему запросу пользователя REQ-55 зафиксирован коммитом `56158e5`
и слит fast-forward в `codex/query-performance-p0-plan`. Общая ветка содержит
REQ-49–55; runtime/helpers совпадают с проверенной реализацией, версия 0.1.21
сохранена. Push не выполнялся.
