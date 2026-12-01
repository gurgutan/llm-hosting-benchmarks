# Оценка качества прототипа

## Производительность P0 — сверка 1 октября 2026 года

Статическая сверка версии 0.1.20 подтвердила повторные page/count операции,
refresh churn, отсутствие предела offset и бюджетов buckets/series.
REQ-44 уже ограничивает диапазон/deadlines и окно каталога Streams.
По [плану P0](docs/exec-plans/active/query-performance-p0.md) созданы семь
самостоятельных веток REQ-49–55. Все семь завершены и проверены.
[Коммиты, результаты и ограничения](docs/reports/query-performance-implementation-2026-10-01.md).
Панель Streams остаётся скрытой. REQ-49 интегрирован в общую ветку
`codex/query-performance-p0-plan`; совместно проверенный REQ-50 также слит
в неё fast-forward (`b3892f9`). Совместно проверенный REQ-51 также слит
fast-forward (`7105e27`). REQ-52 слит fast-forward (`e6c00f1`);
общая ветка содержит REQ-49–53 после fast-forward merge REQ-53 (`73d58d0`).
Исходные самостоятельные ветки сохранены. REQ-53 совместно проверен
с REQ-49–52 в отдельной ветке `codex/req-53-budget-integration` от `4138d42`
версии 0.1.21 и слит по запросу пользователя. REQ-54 совместно проверен
в `codex/req-54-singleflight-integration` от `6c00c92` и слит fast-forward
в общую ветку по запросу пользователя (`0fc722a`). Общая ветка содержит REQ-49–54.
REQ-55 совместно проверен в `codex/req-55-measurements-integration`;
по запросу пользователя слит fast-forward в общую ветку (`56158e5`).
Общая ветка содержит REQ-49–55; самостоятельные ветки сохранены.
REQ-52 совместно проверен с REQ-49–51 в `codex/req-52-bucket-integration`
и слит в общую ветку по запросу пользователя. Код совпадает с проверенным коммитом.
Нагрузочные SLO и достаточность начальных
численных бюджетов на целевом стенде пока не подтверждены.

## REQ-55 — совместная приёмка 1 октября 2026 года

Opt-in runner измеряет split page/hits либо legacy API с фиксированным anchor,
явной finite widget scope и отдельными accepted/policy/fault latency samples.
Source/helper digest, budgets и actual ranges/intervals сохраняются без запросов,
событий, credentials и identities. Runtime metrics относятся к unique producer
attempts, HTTP counters — к subscribers; heavy refusals включены до HTTP.
Owning timer context устраняет false deadline после cleanup; malformed legacy
responses не попадают в accepted latency. Mock ASGI disconnect дренирует handler,
Search и transport; повторная отмена и propagation cleanup errors проверены.

`make check`: Ruff/ty, 746 backend passed / 8 skipped, TypeScript и
388 frontend passed. OpenAPI/build и 43 Chromium regressions passed.
Scoped helper 58 passed, runtime 103 passed; независимые review прошли.
Все четыре opt-in mock профиля прошли: smoke, 107-case matrix, faults и legacy.
Active/retained producers и final gauges = 0. Mock не доказывает latency,
scanned data или SLO VictoriaLogs; live/loopback/production/PG не запускались.
[Процедура](docs/query-performance-measurements.md),
[план и результаты](.archive/docs/exec-plans/completed/req-55-measurements-integration.md).

## REQ-54 — совместная приёмка 1 октября 2026 года

Source/tenant/worker singleflight объединяет unfinished page/query, hits и
compiled aggregate до admission. Один heavy producer занимает один permit;
subscribers сохраняют IDs, deadlines, metric mappings и requested/actual
интервалы REQ-52. Hits producer использует отдельный count deadline REQ-50.
Completed cache отсутствует; cap 64 active/retiring keys не отключается
прежними semaphore-флагами. Positive-int validation исключает NaN/Inf/bool.

Найденные review дефекты повторной отмены cleanup исправлены: retirement
отключает armed timer без продления active deadline, protected drain выдерживает
повторные отмены subscriber/shutdown. Реальный lifespan на MockTransport
закрывает HTTP client после async cleanup. Девять дополнительных joint tests
подтвердили HTTP sharing/key isolation, heavy budget, per-subscriber metadata
и scope/cardinality errors; четыре cleanup cases подтвердили освобождение.

`make check`: Ruff/ty, 676 backend passed / 7 внешних skipped, TypeScript и
388 frontend passed. OpenAPI и production build прошли; schema/types не менялись.
43 Chromium regressions passed. Документация сверена с кодом; проверки
синтетические, live источник/PostgreSQL/нагрузочные SLO не проверялись.
[План и ограничения](.archive/docs/exec-plans/completed/req-54-singleflight-integration.md).

## REQ-53 — совместная приёмка 1 октября 2026 года

Exact/in scope ограничивает группировки и cardinality до HTTP. Бюджет групп
считается по фактическим buckets REQ-52. Heavy admission конечен при отключении
старых семафоров; транспорт оставляет capacity для page. Mock cancellation,
deadline и следующий запрос подтвердили освобождение всех уровней очереди.
Scope proof использует исходный query, а normalization до композиции с Streams
сохраняет stream filter после trailing comment. Независимые scope/admission
review завершены.

`make check`: Ruff/ty, 613 backend passed / 7 внешних skipped, TypeScript и
388 frontend passed. OpenAPI/build и обе Compose config проверки прошли.
43 выбранных Chromium E2E passed: 5 новых budget/error/recovery/Save/Load и
38 регрессионных REQ-49–52. Backend/браузер используют синтетические mocks;
новый live VictoriaLogs/рабочий источник, PostgreSQL и нагрузочные SLO не проверялись.
Distinct state зависит от групп, метрик и shards; percentile memory/CPU bound
не заявляется. [План и ограничения](.archive/docs/exec-plans/completed/req-53-budget-integration.md).

## REQ-52 — совместная приёмка 1 октября 2026 года

Бюджет 1000 UTC-интервалов укрупняет fixed/auto шаг без обрезки диапазона
или рядов ответа. Graph/preview используют фактический шаг, Save/Load сохраняет
исходный. Sources/OpenAPI сохраняют offset cap и count deadline REQ-50/51.
Query options, комментарии, duration overflow и потеря float64 точности не
могут обойти бюджет. Независимый review завершён без замечаний.

`make check`: Ruff/ty, 548 backend passed / 7 внешних skipped, TypeScript и
387 frontend passed. OpenAPI/build, 38 выбранных Chromium E2E и обе Compose
config проверки прошли. Синтетический VictoriaLogs v1.52.0 подтвердил parser
boundaries; рабочий источник, PostgreSQL и нагрузочные SLO не проверялись.
[План и ограничения](.archive/docs/exec-plans/completed/req-52-bucket-integration.md).

## REQ-49 — 1 октября 2026 года

В `codex/req-49-refresh-scheduler` автоматический Search ждёт весь sealed набор
Search/Message Tables/агрегаций и выбранный интервал; timer не отменяет полезную
работу. Проверены bounded backoff для top-level/nested retryable failures,
пауза постоянных ошибок, manual supersession и Source reset. Late results и
range-failure callbacks отменённого auto не меняют читаемый снимок.
REQ-47 resume работает после completed/canceled auto; последующие ручные
page/widget запросы остаются доступными. Empty workspace закрывает цикл.
`make check`: Ruff/ty, 340 backend passed, 7 external skipped,
TypeScript и 338 frontend passed. Build прошёл. 47 релевантных E2E прошли;
после последнего fix 8 затронутых повторены успешно. Chromium подтверждает
Search 6s, table 6s и aggregate 7s при refresh=5s и полный интервал после
последней операции. Это синтетический lifecycle evidence; целевой источник,
throughput и SLO пока не измерены. Документация сверена.
[План и результаты](.archive/docs/exec-plans/completed/req-49-refresh-scheduler.md).

## REQ-50 — самостоятельная приёмка 1 октября 2026 года

`UV_NO_SYNC=1 make check`: Ruff, ty, 391 backend-тест и 338 frontend-тестов
прошли; 7 внешних проверок пропущены в общем прогоне. OpenAPI/declarations и
production build синхронизированы. Полный Playwright: 98 passed, 1 условный
skip; после доработки shared count preview/range failures 19 затронутых
browser-сценариев прошли, включая 8 новых REQ-50.

Изолированный VictoriaLogs v1.52.0 подтвердил page/count/native scalar equality
на неподвижных событиях с nanosecond/fractional границами и OR/pipeline filters;
одноразовый контейнер удалён. Браузерные проверки используют синтетический API.
Production, совместная интеграция остальных P0 и нагрузочное SLO не проверены.
[План и результаты](.archive/docs/exec-plans/completed/req-50-independent-page-count.md).

## REQ-49 + REQ-50 — совместная приёмка 1 октября 2026 года

В `codex/req-50-refresh-integration` page появляется без ожидания hits,
оба входят в sealed refresh-цикл вместе с очередями custom pages/counts
и aggregate batch. Выборочная отмена сохраняет ручную пагинацию/widgets,
начатые при pending auto count, сохраняет ошибки и завершает отменённые
loading как stale. Все три замечания композиции закрыты отдельными
регрессиями и независимым review.

`UV_NO_SYNC=1 make check`: Ruff/ty, 391 backend passed, 7 внешних skipped,
TypeScript и 374 frontend passed. Build и `make openapi` прошли; схема и
производные declarations идентичны самостоятельному REQ-50. Полный Chromium:
111 passed, 1 условный timezone skip; после последних двух правок повторены
11 refresh-сценариев — passed. Девять новых unit-сценариев и два browser
сценария проверяют совместную работу. Backend идентичен `8b7ca4c`; прежний
synthetic VictoriaLogs evidence относится к тому же коду, новый live benchmark
не запускался. Нагрузочный SLO и целевой deployment не проверены.
[План и результаты](.archive/docs/exec-plans/completed/req-50-refresh-integration.md).

## REQ-51 — самостоятельная приёмка 1 октября 2026 года

Серверный offset cap опубликован в query limits и применяется до обоих
upstream-вызовов. UI ограничивает Next, Last, номера и программный setter;
неизвестный count, частичная последняя страница, export при cap=0 и
context/drilldown проверены на синтетических данных.
`UV_NO_SYNC=1 make check`: Ruff, ty, TypeScript, 371 backend и 316 frontend
тестов прошли; 7 внешних проверок пропущены. Frontend build и 9 выбранных
Chromium E2E прошли. Живой VictoriaLogs и достаточность default 9900 по latency
не измерены. [Результаты](.archive/docs/exec-plans/completed/req-51-pagination-depth.md).

## REQ-49 + REQ-50 + REQ-51 — совместная приёмка 1 октября 2026 года

В `codex/req-51-page-count-integration` единый offset validator защищает
legacy `/search` и `/search/page` до upstream. Навигация и setter соблюдают
предел при loading/ready/unavailable/stale count; поздний count не повышает
cap. Count переиспользуется между страницами, ручная пагинация и sealed
refresh cycle сохраняются. Независимый review runtime замечаний не выявил.

`make check`: Ruff/ty, 440 backend passed / 7 внешних skipped, TypeScript и
383 frontend passed. OpenAPI и build прошли; 100 targeted backend contracts
и 65 затронутых frontend tests passed. Targeted Chromium: 18 passed;
полный suite: 116 passed / 1 условный timezone skip. Export cap0/10000 и
pending/late/unavailable count проверены в реальном браузере на synthetic API.
REQ-51 слит fast-forward в `codex/query-performance-p0-plan` (`7105e27`);
runtime идентичен проверенному коммиту.
Live throughput/offset latency и достаточность default 9900 не измерялись.
[План совместной проверки](.archive/docs/exec-plans/completed/req-51-page-count-integration.md).

## REQ-43 — 18 сентября 2026 года

Интерактивные заголовки Message Table и табличной агрегации проверены:
hover подсвечивает колонку, одиночный клик не меняет ширину, двойной клик
увеличивает её по самому длинному отображаемому форматированному тексту, а
разделитель сохраняет обычное resize-поведение. `npm run check` (285 frontend-
тестов) и production build прошли; два целевых E2E-сценария прошли. Полный
E2E-прогон дал 81 успешный тест, один отдельный сбой проверки цвета раскрытого
сообщения и один пропуск.
[План и результаты](.archive/docs/exec-plans/completed/req-43-table-header-autofit.md).

## REQ-42 — 18 сентября 2026 года

Единое изменение ширины со сдвигом правых колонок и выравнивание через меню
проверены во всех трёх табличных виджетах. Подтверждены pointer/keyboard,
минимумы, последняя колонка, широкая таблица и overflow. Ширины Message Table
проверены через Save/Load и context/drilldown; при нехватке места выравнивание
сохраняет минимальную ширину и прокрутку.
TypeScript, 283 frontend-теста, build и 10 выбранных E2E прошли.
Backend: Ruff/ty прошли, 249 passed, 7 skipped и прежний сбой из-за
локального `backend/src`.
[План и результаты](.archive/docs/exec-plans/completed/req-42-all-tables-alignment.md).

## REQ-41 — 13 сентября 2026 года

Экспорт CSV/JSONL проверен HTTP и frontend integration tests, скачиванием
файлов через Chromium и четырьмя регрессионными E2E. Проверены лимит 10000,
неполнота при отказе счётчика, исходные значения, порядок колонок, отмена,
ошибки и актуальный базовый поиск. TypeScript, 277 frontend-тестов и build
прошли; backend: 232 passed, 6 skipped и один существующий сбой проверки
отсутствия локального `backend/src` со старыми `__pycache__`.
Live-проверка рабочего источника не выполнялась.
[План и результаты](.archive/docs/exec-plans/completed/req-41-search-results-export.md).

## REQ-26 — 9 сентября 2026 года

Общий выбор полей для колонок и группировок проверен: Ruff, ty, 129 backend-
и 176 frontend-тестов, 60 E2E, production build. Проверены клавиатура,
перетаскивание, сохранение порядка/интервала/сортировки и пять ширин 600–1280 px.
Изолированный VictoriaLogs подтвердил оба порядка временных группировок.
[План и evidence](.archive/docs/exec-plans/completed/req-26-ordered-field-picker.md).

## Версионность и CI/CD — 8 сентября 2026 года

В `dev` добавлены сборка и публикация двух образов в Harbor. Локальные
Ruff/ty, 127 backend-тестов, TypeScript и 168 frontend-тестов прошли в
установленной среде (`UV_NO_SYNC=1 make check`). Тесты и deployment в CI
отсутствуют, lock metadata отстаёт от VERSION. Удалённый pipeline, registry
и production в этой проверке не запускались.
[Отчёт и ограничения](docs/reports/dev-version-ci-review-2026-09-08.md).

## REQ-23/24 — 8 сентября 2026 года

Компактный редактор и снятие потолков агрегаций проверены: Ruff/ty,
124 backend-теста, 167 frontend-тестов, 58 Playwright и production build.
Геометрия проверена на 1280/768/390 px. Одноразовый VictoriaLogs подтвердил
500 из 600 категорий с признаком неполноты и полные 360 строк двух временных
серий в обоих порядках группировок. Технический предел ответа даёт ошибку.
Документация и ссылки сверены; рабочие источники и пользовательская приёмка
остаются отдельной проверкой. [Результат](.archive/docs/exec-plans/completed/req-23-24.md).

## Предыдущие проверки

Срез на 5 сентября 2026 года; числа тестов в основной таблице относятся к проверке REQ-11.
Последующие изменения требуют нового прогона.

| Область | Статус | Доказательство | Следующий разрыв |
|---|---|---|---|
| VictoriaLogs transport | Подтверждён для POC | Contract tests, streaming limits и live smoke | Реальный PostgreSQL fixture |
| Search orchestration | Подтверждён для POC | Unit tests partial result, deadline и cancellation | Согласованный concurrent benchmark |
| HTTP API | Подтверждён для POC | API tests, OpenAPI, readiness и metrics | Auth/admission control относятся к MVP |
| React UX baseline | Подтверждён для Graylog-like POC | 132 Vitest и 47 Playwright-сценариев | UX-polish и user testing для MVP |
| Security boundary | Подтверждён для POC | Secret settings, server-side Source, safe errors/logs/metrics | Auth и роли относятся к MVP |
| Performance | Предварительно | Single-user live smoke, VmHWM 67 580 kB | Согласованный p95 на 20 пользователях |
| Deployment | Подтверждён для local POC | Image build, readiness, reverse proxy и `make live-smoke` | Целевой production contour определяется позднее |

## Гипотеза Graylog UX POC

Матрица фиксирует результат отдельной проверки продуктовой гипотезы.

| Возможность | Статус | Требуемое доказательство |
|---|---|---|
| Field Profiles | Подтверждено для POC | Автоматические profiles и type-safe aggregators; выбор колонок через Message Table editor |
| Развёрнутая message table | Подтверждено для POC | Колонки и форматирование из Field Profiles, raw/context сохранены |
| Widget registry | Подтверждено для POC | Scalar, grouped table, histogram, line/area без нового executor path |
| Bounded widget execution | Подтверждено для POC | Caps, deduplication, cancellation, selective rerun и item-level errors |
| Canvas layout | Подтверждено для POC | Add/edit/delete/duplicate, pointer drag/resize и keyboard fallback |
| Local workspace persistence | Подтверждено для POC | Versioned save/load после reload без Log Events и credentials |
| Streams | Подтверждено для POC | Нативный каталог: 50 стримов на dev-источнике, фильтрация по ID; 6 stream E2E, executed state, Save/Load и перенос; лимит каталога 1000, измерений конкурентной нагрузки нет |
| Композиция визуального референса | Подтверждено для POC | Пять widgets из пустого canvas без ручных aggregation pipes |
| Переносимая композиция | Подтверждено для POC | NGINX на том же registry/compiler/renderer |
| Search Suggestions | Отдельное исследование | Syntax, fields и values с принятыми cache/cost/privacy limits |
| Graylog UX baseline | Подтверждён в согласованном срезе | [Read-only сверка Graylog 6.2.4](.archive/docs/reports/graylog-search-live-baseline-2026-09-04.md) и [приёмка POC](.archive/docs/reports/graylog-workspace-poc-acceptance-2026-09-04.md) |

Итоговая стадия: `GO with constraints` для расширяемого Graylog-like workspace.
Даже успешный UX POC не доказывает production readiness, security или
нагрузочную устойчивость MVP.

REQ-01/02/03/05 проверены 5 сентября 2026 года: [отчёт](.archive/docs/reports/discussion-req-acceptance-2026-09-05.md). REQ-04 отложен.

REQ-06/07: 58 backend, 111 frontend и 37 E2E прошли; перцентили проверены
на изолированном VictoriaLogs: [приёмка](docs/reports/req-06-07-acceptance-2026-09-05.md).

REQ-11: [реализация и проверки](.archive/docs/exec-plans/completed/req-11-streams.md).

## REQ-12–15, 7 сентября 2026 года

Ruff/ty, 89 backend, 140 frontend, 49 Playwright и production build прошли.
Два mock upstream проверены через настоящий HTTP runtime, включая страницы
за прежним лимитом и изоляцию источников. Реальные целевые подключения и
пользовательская приёмка остаются отдельной проверкой.
[Результаты и ограничения](.archive/docs/exec-plans/completed/workspace-sources-tables.md).

## REQ-16–22 — 8 сентября 2026 года

Ruff, ty, 99 pytest, 162 Vitest, 55 Playwright и production build прошли.
Синтетический VictoriaLogs v1.52.0 подтвердил count=3000, полный результат
100 интервалов и оба режима перцентиля против нативных запросов.
[Планы и ограничения](.archive/tasks/completed/todo-cutoff-2026-09-08-req-16-22.md).
Исходное расхождение P95 на целевых данных не воспроизведено; типизация полей
остаётся отложенной. Старые перцентили требуют явного Apply перед пересчётом.

## REQ-29: экспериментальный часовой пояс (10.09.2026)

`make check`: Ruff, ty, 141 backend-тест, TypeScript и 218 frontend-тестов прошли.
Browser suite: 65 сценариев прошли в общем прогоне; сценарий гистограммы после
обновления устаревшего ожидания ISO прошёл отдельно. Одна условная проверка UTC
отдельно прошла с отключённым флагом в Vite dev и на production bundle.
REQ-29 проверяет Moscow/New York, сохранение режима, точность границ,
отсутствие повторного поиска, fallback и отображение временных поверхностей.
Компоновка проверена Playwright CLI при 600, 900 и 1280 px.
Все данные синтетические; deployment и сборка Docker-образа не выполнялись.
[План и ограничения](.archive/docs/exec-plans/completed/req-29-workspace-timezone.md).

## REQ-44: защита запросов (18.09.2026)

Backend проверяет диапазон перед каждым upstream HTTP-вызовом; общий deadline
включает очередь. UI использует серверный предел, сохраняет устаревшие результаты
и приостанавливает автообновление после ошибки диапазона. Streams ограничен
скользящим окном и явно возвращает неполный каталог.

Ruff, ty, TypeScript, 333 backend-теста, 292 frontend-теста, 19 Playwright-сценариев
и сборка прошли; 7 внешних проверок пропущены. Проверка выполнялась с
`psycopg-binary` 3.3.5 в изолированном окружении: на хосте нет `pg_config`.
Production и сборка C extension не проверялись; происхождение исходного
production-запроса остаётся неустановленным.
[Результаты и ограничения](.archive/docs/exec-plans/completed/req-44-query-range-protection.md).
