# Архитектура VUI Log Explorer

## Контракты и процесс разработки

Новые изменения описываются единым [SDD-комплектом](specs/index.md)
по [constitution](.specify/memory/constitution.md) и
[ADR-0049](docs/adr/0049-spec-kit-sdd.md). Прежние REQ сохраняют действующие
контракты до явного переноса; `docs/specs/` и `docs/exec-plans/` не принимают
новые требования, планы и задачи. [Порядок Spec Kit](docs/spec-kit.md)
сохраняет runtime-границы и команды проверок, описанные ниже.

Переход к встроенной RBAC и административным настройкам принят в
[REQ-57](specs/057-access-control/spec.md) и
[ADR-0050](docs/adr/0050-application-access-control.md). Локальный режим
использует сессии Lamb, декларативный реестр прав и объектные назначения;
ход реализации и проверок ведётся в [задачах 057](specs/057-access-control/tasks.md).

Локальный этап включает пользователей и группы,
членство, роли, права и прямые/групповые назначения. Две встроенные роли
имеют фиксированные наборы, дополнительные роли настраиваются в VUI.
Каталог действий задаётся приложением; роли, их состав и назначения — VUI.
[REQ-59](specs/059-access-management-ui/spec.md) описывает представление
серверных прав, назначений, ресурсов и параметров в интерфейсе.
Личный экран прав читает назначения текущего пользователя через
`/api/v1/auth/access` и разрешённые для поиска источники через `/api/v1/sources`.
Матрица ролей использует коды каталога, а вкладка итоговых прав пользователя
использует результат расчёта из `/api/v1/admin/access`.
На втором этапе LDAP поставляет пользователей, группы, членство и состояние,
подключая их к той же модели. Роли и права из каталога не импортируются;
синхронизация не перезаписывает назначения VUI. LDAP остаётся следующим
этапом; эти границы отражены в constitution 1.1.0.

[ADR-0051](docs/adr/0051-source-workspace-access.md) добавляет на этап 1
назначения доступа к конкретным источникам и владельцев workspace с уровнями
«Просмотр»/«Редактирование» для пользователей и групп. Роль определяет действие,
назначение — объект; предоставление workspace не открывает источник.
Старый общий каталог при переходе сохраняется как записи под владельцем —
первичным локальным Администратором; назначения другим выдаются явно.
Локальные и LDAP-записи независимы, перевода/объединения не требуется.
Модель Streams Graylog и хранение назначений событий потокам не вводятся.

## Контур прототипа

```text
Browser
  └─ Nginx proxy
       └─ React Search Workspace
            ├─ versioned workspace state + Field Profiles
            ├─ data/visualization registries + explicit Save/Load
            ├─ message table + bounded aggregate widgets
            └─ /api/v1 (OpenAPI)
                 └─ Django + Lamb ASGI transport
                      ├─ local sessions + RBAC → PostgreSQL
                      ├─ workspace catalogue + grants → PostgreSQL (JSONB)
                      └─ Source registry + grants → выбранный Search module
                           ├─ independent page/hits + legacy search/fields/context
                           ├─ typed aggregation compiler
                           ├─ bounded batch execution + deduplication
                           └─ VictoriaLogsClient
                                └─ configured VictoriaLogs Source
```

Frontend владеет Query State и presentation. Django владеет routing и ASGI
request dispatch, Lamb — async REST views, method guards и request-scoped
SQLAlchemy sessions, а Pydantic валидирует публичный контракт. Project package
`vui` и зарегистрированный lifespan manager управляют lifecycle. Lifespan
публикует один типизированный `SearchRegistry`: он хранит source identity,
выбирает соответствующий Search и не раскрывает views внутренние словари
runtime-сервисов. Views наследуются непосредственно от Lamb `RestView`.
Search владеет согласованным Time range, независимыми page/hits,
legacy-параллельным query/hits, partial results, context и source-scoped
singleflight активных операций. Adapter владеет всеми
деталями upstream transport. VictoriaLogs остаётся владельцем данных, поиска и
агрегаций.

## Package boundaries

- `backend/vui` — только Django project package: settings, ASGI/WSGI и
  корневой URLconf;
- `backend/modules/core` — общие SQLAlchemy models, lifecycle, health, metrics
  и HTTP middleware;
- `backend/modules/auth` — локальные учётные записи, сеансы, роли, права,
  назначения и административные операции;
- `backend/modules/search` — application contracts, orchestration, Pydantic
  schemas, Lamb views, именованные routes и внутренний пакет aggregation с
  typed specs, LogsQL compiler и result normalization; конкретный VictoriaLogs
  transport находится в `search/victorialogs`;
- `backend/modules/workspace` — persisted contracts, HTTP schemas, async repository, Lamb views и
  HTTP policies каталога;
- `backend/migrations` — нумерованные Python/SQL migrations и Django-команды
  их применения;
- `backend/tests/integration` — opt-in проверки живого VUI и изолированного
  VictoriaLogs, ограниченные query-path measurements над mock либо явно
  выбранным loopback API;
- `frontend/src/shared/api` — сгенерированный OpenAPI contract и fetch client;
- `frontend/src/features/search` — URL-state, controller helpers и presentation blocks;
- `frontend/src/features/streams` — однократная загрузка каталога и панель выбора;
- `frontend/src/features/workspace` — state, persistence, registries, editors и canvas;
- `frontend/e2e` — воспроизводимые сквозные browser-сценарии.

Frontend не импортирует Python и не обращается к VictoriaLogs. Search service
зависит от contracts своего модуля; composition root создаёт встроенный
VictoriaLogs client. Client не знает HTTP response models.

При создании клиентов для источников из окружения и каталога composition root
применяет общую политику `VUI_HTTPX_VERIFY`. Проверка сертификата и имени
сервера включена по умолчанию. [ADR-0053](docs/adr/0053-backend-httpx-tls-verify.md)

Core metrics измеряют HTTP subscribers, активную upstream-часть, transport
queue wait и полную adapter attempt вместе с shared/heavy transport admission.
Singleflight уменьшает число adapter attempts; pre-HTTP refusal тоже является
attempt. Heavy/application wait до adapter входит в HTTP latency, но не в
transport histograms. Kinds/statuses/outcomes/routes имеют конечные labels,
без запросов и Source/request identity. Owning timeout context позволяет
отличать deadline от user cancellation при async cleanup; ownership таймера
остаётся в singleflight/Search. Без context elapsed время не считается
доказательством причины cancellation. Метрики относятся к одному process/worker.
См. [ADR-0048](docs/adr/0048-performance-measurements.md) и
[процедуру измерений](docs/query-performance-measurements.md).

## Контейнерный runtime

PostgreSQL хранит конфигурации workspace, включая query и фильтры, локальную
RBAC, назначения, отпечатки токенов сеансов и настройки источников. При
`VUI_AUTH_ENABLED=false` общий каталог содержит workspace без владельца и
действует внешний контроль доступа.
После активации workspace имеют владельцев, а источники и workspace — отдельные
назначения; конфигурация Basic хранится зашифрованной внешним ключом.
VictoriaLogs хранит события, VUI возвращает результаты поиска без сохранения.
Обновление и удаление
проверяют revision атомарно. Frontend сохраняет черновик при конфликте или
ошибке. Legacy localStorage доступен для явного импорта только в прежнем режиме;
в локальном режиме черновик остаётся в памяти текущего сеанса.
См. [ADR-0022](docs/adr/0022-shared-workspace-catalog.md).

Compose запускает PostgreSQL, одноразовую миграцию и активацию перед
Granian ASGI runtime. Число worker processes задаётся deployment-переменной
`VUI_BACKEND_WORKERS_COUNT`. `LambSQLAlchemyMiddleware` выдаёт каждому запросу собственную async
session; workspace views передают `self.db_session` в async repository без
worker threads. Repository переводит `SQLAlchemyError` в стабильную
`WorkspaceUnavailableError`; views не содержат exception decorators. Backend
readiness проверяет доступность схемы каталога. Nginx обслуживает SPA, API и
metrics. Backend доступен во внутренней сети. `VUI_AUTH_ENABLED` включает
локальные сеансы и проверки разрешений по роли и объекту. При входе действует
общий для workers лимит 10 попыток на логин и 120 суммарно за минуту.
Локальный контур доступен на loopback. Контроль сетевого доступа и HTTPS
принадлежат внешней платформе. Подключение БД, TLS и восстановление описаны в
[эксплуатационной документации](deploy/index.md).

Backend и frontend публикуются независимыми образами. Dockerfile владеют
содержимым образов, но не интеграционной topology: backend не задаёт команду
процесса, а встроенный Nginx frontend обслуживает только SPA. Команда Granian,
health checks и маршрутизация `/api` и `/metrics` задаются runtime-контуром.
Для локального и серверного запуска `deploy/compose.yaml` подключает
edge-конфигурацию `deploy/nginx.conf`. Топологию production определяет
внешняя платформа. Решение и
проверяемые обязанности описаны в
[ADR-0017](docs/adr/0017-runtime-owned-container-topology.md).

Granian и Django-приложение отправляют runtime-логи в стандартный console
stream (`stderr`, как в Chattti); вся backend logging configuration находится в
`vui/settings.py`. Nginx использует
`graylog_json` для access logs, а native error logs оставляет текстовыми. Всё
выводится в stdout без файловых log sinks. Сбором обоих console streams и
retention управляет runtime;
контракт описан в
[ADR-0018](docs/adr/0018-json-stdout-container-logging.md).

## Сборка и доставка

GitLab CI собирает backend и frontend из отдельных build contexts и публикует
их в Harbor. VERSION задаёт общий номер, Bump My Version обновляет manifests.
Pipeline работает для `dev` и default branch; тесты и deployment не включены.
Runtime topology остаётся ответственностью Compose или внешнего deployment-
репозитория. [Правила версий и CI/CD](docs/release-and-ci.md) описывают теги,
требования к runner и ограничения согласованности выпуска.

## Runtime limits

Каждый Source использует отдельный connection pool, максимум четыре
одновременных upstream operations и восемь ожидающих на Source. По умолчанию
Search/page имеет deadline 10 секунд (агрегации — 8, отдельный count — 6), включая очередь, upstream
timeout 8 секунд, максимум 10000 событий на search-запрос, диапазон 96 часов,
300 hits buckets и 8 MiB parsed response. Диапазон и общие deadlines
изначально задаются положительными `VUI_MAX_QUERY_RANGE_SECONDS`,
`VUI_SEARCH_DEADLINE_SECONDS`, `VUI_AGGREGATE_DEADLINE_SECONDS`,
`VUI_COUNT_DEADLINE_SECONDS`; после активации локального режима ими управляют
в административных настройках.
Search проверяет диапазон после разрешения, client — окончательные `start/end`
перед HTTP. Оставшееся время ограничивает upstream timeout.
Sources API публикует `query_limits`; UI использует их для предварительной
проверки, показывает старые результаты после отказа и приостанавливает refresh
после ошибки диапазона. См. [ADR-0039](docs/adr/0039-query-range-protection.md).
`VUI_MAX_PAGE_OFFSET=9900` ограничивает глубину offset-пагинации единым
валидатором legacy `/search` и `/search/page` до upstream;
Sources публикует `max_page_offset`. UI ограничивает навигацию и программный
setter (100 событий на страницу), явно отличая последнюю разрешённую страницу
от конца выборки. При неизвестном count Next использует `has_next` в пределах
cap, включая loading/unavailable/stale независимого count. Count учитывает
полную область и сохраняется между страницами. Экспорт offset=0/limit=10000
и context сохраняются; `has_next` не зависит
от cap. См. [ADR-0044](docs/adr/0044-pagination-depth-limit.md).

Source-scoped singleflight объединяет одинаковые unfinished query/page, hits и
compiled aggregate до heavy/application/transport admission. Один producer
имеет фиксированный срок: Search deadline для query, независимый count deadline
для hits и aggregate deadline для batch. Каждый subscriber сохраняет собственный
срок/request ID; уход последнего отменяет producer, ключ живёт до завершения
cleanup. Completed cache отсутствует, максимум 64 active/retiring producer keys
на Source/tenant/worker действует при отключённых прежних семафорах. Lifespan
дренирует Search до HTTP client. См. [ADR-0047](docs/adr/0047-source-singleflight.md).

Экспорт CSV/JSONL выполняется в браузере по [REQ-41](docs/specs/req-41-search-results-export.md).
Перед выгрузкой запускается свежий базовый поиск, затем запрос с его абсолютным
окном, `offset=0` и выбранным лимитом. Search ограничивает большие положительные
лимиты до 10000; `has_next` определяется дополнительной строкой. Обычные таблицы
загружаются по 100 строк, context сохраняет потолок 1000. Файлы не хранятся на
сервере. В локальном режиме выгрузка использует отдельную операцию с проверкой
права экспорта и доступа к источнику. [ADR-0034](docs/adr/0034-search-results-export.md)
описывает жизненный цикл.

Aggregate batch ограничен шестью widgets, двумя groupings и тремя metrics на
widget. Для группировок по полям пользовательский лимит по умолчанию 50 строк
сохраняет явное усечение; технический бюджет ограничивает область независимо.
Временные агрегации не применяют пользовательский лимит строк и сохраняют
полный диапазон; см. [ADR-0016](docs/adr/0016-aggregation-result-limits.md).
Search группирует события по фактическим значениям полей, передаёт сортировку
источнику и запрашивает до G + 1 групп. Если фактических групп больше G,
виджет получает ошибку без частичного результата; иначе row_limit применяется
после сортировки полного результата. Для time×field число серий определяется
по фактическим значениям полей. Предел результата не ограничивает внутреннее
построение групп в VictoriaLogs. Предварительные budgets: 100 серий, 2000 групп,
1h heavy range, 1 heavy active и 4 queued; они конфигурируются и публикуются
в `query_limits`. Для `cardinality` поля группировки в одной группе возможно
не более одного непустого значения; для другого поля по-прежнему требуется
доказуемая конечная область. Общий distinct state зависит от групп, метрик и
upstream shards. Percentile memory bound не заявляется.
При включённом transport admission heavy оставляет последний concurrent slot
и queue place для остальных операций, включая page; при одном слоте heavy
отклоняется. Heavy admission конечен и при отключённых прежних семафорах.
См. [ADR-0054](docs/adr/0054-dynamic-field-grouping.md),
[REQ-60](specs/060-dynamic-field-grouping/spec.md) и
[REQ-53](docs/specs/req-53-group-series-budget.md).
Серверный `VUI_MAX_AGGREGATION_BUCKETS=1000` ограничивает число UTC-интервалов
укрупнением fixed/auto шага с учётом полного `[start,end)`. Compiler использует
разрешённые границы, Sources публикует бюджет, ready result — запрошенный и
фактический шаг. Graph и preview используют фактический шаг, workspace сохраняет
исходный; подробнее [ADR-0045](docs/adr/0045-aggregation-time-bucket-budget.md).
Не более двух aggregate operations
исполняются одновременно; operation timeout равен 6 секундам, batch deadline —
8 секундам, response cap — 256 KiB. Compiler принимает только filter-stage
base query и widget-local filter. Item-level failure не прерывает весь batch.
Compiler удаляет комментарии вне literals и отклоняет активные query options,
которые могут отменить или сдвинуть HTTP time range. Resolver не допускает
переполнения положительной upstream duration при укрупнении шага.

Каждый HTTP request и bounded upstream operation отражается в process-local
metrics. Логи поиска содержат hash и длину query, но не сырой query или Log
Events. Прикладные HTTP middleware объявлены в Django `MIDDLEWARE`; ASGI
entrypoint не собирает дополнительную цепочку вручную.

Принятые решения: [ADR-0002](docs/adr/0002-monorepo-isolated-toolchains.md) и
[ADR-0003](docs/adr/0003-fixed-screen-search-runtime.md) и
[ADR-0004](docs/adr/0004-graylog-search-workspace-poc.md).

## Настраиваемая агрегация

Видимость соседних повторов группировок принадлежит renderer таблицы:
`visualization.hideRepeatedGroupings` хранится в workspace и не передаётся
в API. Отсутствие поля означает true, явный false сохраняется. Renderer
сравнивает префикс исходных значений, не меняя строки, сортировку или метрики;
DOM сохраняет текст для копирования. См. [ADR-0020](docs/adr/0020-grouped-table-repeat-visibility.md).

Шаблоны и «Настраиваемая агрегация» создают один `AggregationSpec`; общий
редактор и compiler сохраняют единый execution path. Проценты из UI
преобразуются в долю для API. Percentile по настройке использует фильтр непустого поля
на уровне одной метрики либо не добавляет условия; соседний count сохраняет всю выборку.
Автоматические Field Profiles учитывают числовые строки найденных событий,
не преобразуя сами события. Решение: [ADR-0009](docs/adr/0009-configurable-aggregation.md).

Рендереры графиков получают `AggregationSpec` вместе с ID-keyed результатом.
`chartData.ts` выделяет категории, метрики, временные координаты и шкалу,
`charts.tsx` строит SVG и доступные tooltip/легенду. Canvas и preview используют
один путь. См. [ADR-0010](docs/adr/0010-explicit-chart-data.md).

Кнопка «Добавить виджет» и свободный канвас открывают общий каталог presets и локальный draft
редактора; применение вызывает общую операцию добавления.
См. [ADR-0014](docs/adr/0014-workspace-source-and-table-contract.md).

Общий `OrderedFieldPicker` в workspace управляет поиском, подсказками,
заменой, удалением и порядком выбранных полей. `MessageTableFields` сохраняет
эталонное взаимодействие колонок, `AggregationGroupings` добавляет ограничения
агрегаций и интервал времени. Доменное состояние и согласование сортировки
и лимита остаются в редакторах; сам компонент не зависит от формата workspace.
См. [ADR-0019](docs/adr/0019-ordered-field-picker.md).

## Источники и таблицы

Агрегации поддерживают сохраняемый режим интервала `auto` и локальное условие
метрики `exclude_empty`. Backend разрешает шаг по выполненному диапазону;
frontend различает черновик и валидный виджет, режим названия и подтверждение
старой семантики перцентиля. См. [ADR-0015](docs/adr/0015-widget-feedback-and-percentile-compatibility.md).

В прежнем режиме сервер загружает каталог Sources из environment; в локальном
режиме источники и лимиты после начального импорта хранятся в PostgreSQL и
изменяются через административный интерфейс. Изменённая ревизия применяется
workers при следующем запросе. Обычный каталог отдаёт только доступные
идентификаторы, имена и общие query limits, Search выбирается по source_id запроса. Каждый workspace
сохраняет один активный Source. Смена Source отменяет предыдущий поиск и
сбрасывает данные, зависящие от источника.

Message preview выводится под ячейками независимо от списка колонок и может
быть выключен. `_msg` также выбирается обычной колонкой. Явный выбор хранится
в `messageColumnSelected`: старые документы без признака сохраняют прежний вид.
Раскрытие события доступно через preview и значения ячеек. Редактор показывает
таблицу по черновику до применения. См. [ADR-0055](docs/adr/0055-message-table-message-column.md).

Таблицы получают страницы по 100 событий через `search/page` API с offset и
upstream-сортировкой, в абсолютном окне выполненного поиска. Наличие следующей
страницы определяется дополнительным событием; первая каноническая таблица
использует уже полученную страницу. Field Profiles обнаруживаются из неё же.
`search/hits` принимает только абсолютный диапазон и догружает count отдельно;
ошибка подсчёта сохраняет события и помечает count недоступным. Совпадающий
канонический scalar count() использует тот же total, без отдельной агрегации.
Изменённые specs, фильтры, сортировка и pipelines проверяются перед reuse.
Точное число страниц зависит от успешного hits, count не повторяется при
перелистывании. [ADR-0043](docs/adr/0043-independent-page-count.md).
Offset не является snapshot isolation при изменении
данных VictoriaLogs. Старый лимит URL не ограничивает число страниц.

## Streams

`GET /api/v1/streams` асинхронно получает из VictoriaLogs уникальные пары
`_stream_id` и `_stream` за скользящее окно `VUI_MAX_QUERY_RANGE_SECONDS`.
Ответ содержит границы `resolved_time_range` и `complete: false`: каталог
не описывает весь срок хранения. Каталог ограничен 1000 элементами;
переполнение возвращает явную ошибку. Адаптер применяет
общие auth, tenant, timeout, очередь и ограничение размера ответа.
Search добавляет `_stream_id:in(...)` через AND к query до исполнения сообщений,
hits, context, fields, values и aggregate. Число выбранных стримов не увеличивает
fan-out. Полный filter-stage ограничен 8192 символами. Ревизия идентифицирует
модель и Source; композиция не требует состояния каталога в процессе.
См. [ADR-0013](docs/adr/0013-native-stream-catalog.md).

Панель Streams временно скрыта; frontend не применяет скрытый сохранённый
выбор. Backend-контракт и фильтрация по stream IDs остаются доступными.
Таблицы имеют независимые страницы и локальные фильтры, используют Source и
абсолютный диапазон завершённого поиска. Эквивалентные запросы таблиц
объединяются, одновременно выполняются максимум два таких запроса.

Frontend `SearchCycle` учитывает отдельные page и hits, всю очередь
Message Tables, очередь count по различающимся фильтрам и batch агрегаций.
Page loading завершается независимо от hits. Workspace закрывает регистрацию операций
после effects, включая пустую композицию. Один timer назначается после terminal
status полного цикла плюс refresh-интервал; ручная пагинация/изменение widgets
также удерживают timer. Preview/autocomplete исключены. Manual supersession и
Source reset отменяют общим signal root и потомков; раскрытие события отменяет
только активный автоматический набор и сохраняет доступный ручной снимок.
Начальные операции поколения принадлежат автоматическому обновлению;
последующие изменения страниц/widgets принадлежат пользователю. Выборочная
отмена автоматических операций сохраняет уже начатые ручные запросы, даже
если hits ещё выполняется, и переводит отменённый loading в stale.
429/retryable failures используют ограниченный backoff/jitter, постоянные
ошибки приостанавливают повторы. См. [ADR-0042](docs/adr/0042-refresh-operation-cycle.md).

## Экспериментальная зона workspace

`SearchWorkspace.timeZone` хранит режим browser/UTC/IANA. Frontend разрешает
его через `shared/timezone`, передаёт зону context и использует её в графиках,
таблицах, контексте и абсолютном вводе. Тimestamps и execution projection
не зависят от зоны; API и границы агрегаций прежние. Build flag
`VITE_WORKSPACE_TIMEZONE=false` возвращает UTC для всех сохранённых workspace.
Причины и ограничения: [ADR-0021](docs/adr/0021-experimental-workspace-timezone.md).

## Отдельная страница события

[REQ-40](docs/specs/req-40-event-page.md) открывает полный снимок события в новой
вкладке. Route `#event=<token>` монтирует только страницу атрибутов, без Search
и API запросов. JSON временно хранится в sessionStorage вкладки назначения и
в локальном режиме привязан к сеансу;
reload сохраняет событие. Решение и границы: [ADR-0033](docs/adr/0033-session-event-page.md).
