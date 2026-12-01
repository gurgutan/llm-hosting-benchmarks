# Разработка и проверки

Все команды ниже выполняются из корня репозитория, если не указано иное.
Порядок внесения изменений описан в [CONTRIBUTING](../CONTRIBUTING.md),
запуск на сервере — в [deploy/README.md](../deploy/README.md).

Для новой работы сначала используйте [порядок SDD со Spec Kit](spec-kit.md)
и [корневые комплекты](../specs/index.md). Прежние `docs/specs/` и
`docs/exec-plans/` не принимают новые требования, планы и задачи;
команды запуска и проверок приложения ниже сохраняются.

## Подготовка рабочего места

Нужны Git, Make, Python 3.14 и `uv`, Node.js 22 или новее и npm
(в `frontend/package.json` указан npm 11.17.0). Для браузерных тестов нужен
Chromium; для контейнерного запуска — Docker с Compose v2.

```bash
uv sync --directory backend --locked
make frontend-install
make check
```

`backend/uv.lock` и `frontend/package-lock.json` задают версии зависимостей.
Не обновляйте их попутно с несвязанной задачей. `make check` не требует
доступа к рабочему VictoriaLogs или PostgreSQL: backend использует тестовые
адаптеры, frontend — локальные фикстуры. PostgreSQL integration запускается
отдельно по инструкции в [backend/README.md](../backend/README.md).

## Запуск с реальным источником

Подготовьте `deploy/.env` и `deploy/.env.secrets` по [быстрому старту](../README.md#быстрый-старт).
В `deploy/.env.secrets` задайте каталог `VUI_SOURCES` и пароль БД `VUI_POSTGRES_PASS`.
Общие credentials basic-источников задаются через
`VUI_VICTORIA_LOGIN` и `VUI_VICTORIA_PASSWORD`; `login` и `password` внутри
конкретной записи каталога имеют приоритет. Для открытой VictoriaLogs задайте
Source с `auth_kind: "none"` и оставьте обе общие переменные credentials
пустыми; backend не отправит заголовок `Authorization`. Для `basic` требуется
полная пара логина и пароля. Для запуска backend без контейнера передайте
настройки в окружение процесса. Укажите доступную с хоста БД через
`VUI_POSTGRES_HOST` и `VUI_POSTGRES_PORT`, задайте имя и роль через
`VUI_POSTGRES_NAME` и `VUI_POSTGRES_USER`. В Compose PostgreSQL доступен
в контейнерной сети. Формат нескольких
источников описан в [руководстве эксплуатации](../deploy/README.md).
Не добавляйте credentials в URL. Полный набор параметров и лимитов
приведён в [deploy/.env.example](../deploy/.env.example) и
[deploy/.env.secrets.example](../deploy/.env.secrets.example). Настройки читает
единый [Django settings](../backend/vui/settings.py).

При подключении к VictoriaLogs по HTTPS backend по умолчанию проверяет
сертификат и имя сервера. `VUI_HTTPX_VERIFY` применяется ко всем источникам
при запуске backend в обоих режимах доступа.
[Настройка в Compose](../deploy/README.md#environment-и-секреты).

По умолчанию каждый Source и backend worker допускает четыре одновременные
операции VictoriaLogs и восемь ожидающих, а Search — две одновременные
агрегации. Явно пустые `VUI_MAX_CONCURRENT=` и `VUI_MAX_QUEUED=` отключают
общий семафор и локальную очередь. `VUI_MAX_CONCURRENT_AGGREGATES=` независимо
отключает семафор агрегаций. Строка `None` имеет ту же семантику для каждого
лимита. Пустые три значения отключают прежние общие и aggregate семафоры.
Новый heavy admission REQ-53 остаётся конечным; прочий fan-out ограничивают
HTTP-пул и внешний контур. Учитывайте умножение нагрузки на workers, реплики
и несколько Source к одному VictoriaLogs.

Технические бюджеты [REQ-53](specs/req-53-group-series-budget.md) публикуются
в Sources `query_limits`: `VUI_AGGREGATE_MAX_SERIES=100`,
`VUI_AGGREGATE_MAX_GROUPS=2000`, `VUI_HEAVY_AGGREGATE_MAX_RANGE_SECONDS=3600`,
`VUI_HEAVY_AGGREGATE_MAX_CONCURRENT=1`, `VUI_HEAVY_AGGREGATE_MAX_QUEUED=4`.
Это положительные целые; empty/`None` запрещены. После изменения нужен restart
backend. При включённом общем семафоре heavy оставляет последний слот и
последнее место очереди для остальных операций. При `VUI_MAX_CONCURRENT=1`
heavy получает item error до HTTP; при отключённом транспорте резерв не действует.
Группировка использует фактические значения полей и ограничивает число групп
результата до применения row limit. Для cardinality по полю группировки в
каждой группе не более одного непустого значения; для другого поля метрики
сохраняется требование доказуемой конечной области. Предел результата не
ограничивает внутреннее построение групп в VictoriaLogs. Численные defaults
предварительные, не SLO; ресурсные отказы и влияние высокой кардинальности на
параллельный поиск проверяются на целевой версии VictoriaLogs перед вводом
в эксплуатацию. См. [REQ-60](../specs/060-dynamic-field-grouping/spec.md).

Singleflight сохраняет независимый предел 64 active/retiring producer keys на
Source/tenant/worker, включая очередь и cleanup. Предыдущие environment-флаги
семафоров не отключают этот cap или heavy admission. Новых environment-параметров
нет. Query/count/aggregate producer используют соответствующие фиксированные
deadlines; после завершения следующий запрос читает источник заново.
Отмена одного subscriber не прерывает других; shutdown дренирует producers
до закрытия транспорта. [ADR-0047](adr/0047-source-singleflight.md).

Перед первым запуском и после обновления схемы примените миграции:

```bash
uv run --directory backend python manage.py migrations_apply
```

Затем в двух терминалах:

```bash
make backend-dev
```

```bash
make frontend-dev
```

Backend слушает `127.0.0.1:8000`, Vite — порт 5173. Vite проксирует `/api`
на `http://127.0.0.1:8000`; другой адрес можно передать через переменную
окружения `VITE_API_PROXY_TARGET` при запуске frontend. В dev-режиме backend
слушает только loopback. Локальный Compose также работает без входа на loopback;
контроль сетевого доступа принадлежит внешней платформе.

`make backend-dev` запускает `uv` в `backend/` с окружением вызывающего процесса.
Django settings читает это окружение через Lamb `dpath_value`.

Для контейнерного запуска используйте `make up`. Compose собирает оба
компонента и публикует интерфейс на `http://127.0.0.1:8080`. После запуска
PostgreSQL Compose выполняет миграции и активацию локального входа, затем
запускает backend. Число процессов Granian задаёт
`VUI_BACKEND_WORKERS_COUNT` (по умолчанию `1`). `make down` останавливает
контейнеры и сохраняет том каталога. Обе команды выбирают
[deploy/compose.yaml](../deploy/compose.yaml) и передают `deploy/.env` и
`deploy/.env.secrets` через `--env-file`.
Если ранее использовался корневой `.env`, перенесите настройки в `deploy/`
перед удалением старого файла. Для существующего тома укажите в
`deploy/.env.secrets` действующий пароль роли PostgreSQL.
Серверный запуск с HTTPS и backup/restore каталога описаны в [deploy/index.md](../deploy/index.md).

Dockerfile не задают интеграционную topology: backend-образ содержит Python
приложение и зависимости без команды запуска, а встроенная конфигурация
frontend обслуживает только статическое SPA. Compose запускает
Granian с `vui.asgi:application`; Django применяет JSON logging из
`vui/settings.py`. Compose монтирует `deploy/nginx.conf`, которая добавляет health endpoint и
проксирует `/api` и `/metrics`. Поэтому проверяйте контейнерный сценарий через
Compose, а не одиночным `docker run` без runtime-параметров.

Для диагностики из сети контейнера выполните из корня репозитория

```bash
docker compose --env-file deploy/.env --env-file deploy/.env.secrets \
  -f deploy/compose.yaml exec backend sh
```

В образе доступны `curl`, `wget`, `ping`, `dig`, `nslookup`, `traceroute`,
`telnet`, `netstat`, `ps`, `top` и `vim`.

Backend пишет runtime-сообщения как отдельные JSON-объекты в стандартный
console stream `logging.StreamHandler` (`stderr`, как в Chattti).
Nginx пишет access logs в формате `graylog_json`, а native error logs — текстом
в stdout: фактические frontend и edge binaries не принимают параметр `json` у
`error_log`. Компоненты не создают log-файлы; способ сбора и хранения stdout
задаёт платформа.

## Каталог Streams

Каталог загружается автоматически из VictoriaLogs: `_stream` служит названием,
`_stream_id` — идентификатором для фильтрации. Ручной `VUI_STREAMS` больше не
используется. Панель Streams временно скрыта из UI, но API и backend-фильтрация
остаются доступными для последующего возврата интерфейса.

`GET /api/v1/streams` получает уникальные пары за скользящее окно
`VUI_MAX_QUERY_RANGE_SECONDS`, независимо от времени и запроса workspace.
В ответе есть `resolved_time_range` и `complete: false`, поскольку старые
неактивные стримы могут отсутствовать. Пока панель скрыта, frontend каталог
не загружает. Поиск внутри списка при его использовании локальный.
Появление новых стримов не меняет ревизию модели и не сбрасывает выбор.

За один запрос загружается не более 1000 стримов. При превышении показывается
ошибка вместо неполного списка. Действуют timeout, tenant, auth, очередь и лимит
размера ответа адаптера. Ошибка доступа к источнику отличается от пустого
каталога. `{}` является корректным названием стрима без заданных stream fields.

## Проверки по типу изменения

| Изменение | Проверка |
| --- | --- |
| Python | `make backend-check`: Ruff, ty, pytest |
| TypeScript / React | `make frontend-check`: TypeScript, Vitest |
| Пользовательский сценарий | `make frontend-e2e`: Playwright |
| Сборка frontend | `npm --prefix frontend run build` |
| Интеграция с реальным источником | `make live-smoke` после запуска приложения |
| Перед передачей кода на review | `make check` и проверки затронутого сценария |

Playwright сам запускает Vite на `127.0.0.1:4173`. Сценарии подменяют API
ответами с синтетическими данными, поэтому backend и рабочие credentials
не нужны. По умолчанию используется `/usr/bin/chromium`. Если Chromium
установлен в другом месте:

```bash
PLAYWRIGHT_CHROMIUM_PATH=/absolute/path/to/chromium make frontend-e2e
```

`live-smoke` запускает opt-in integration test против локального приложения на
порту 8080 без входа. Проверка обращается к приложению через proxy. Приёмка внешнего контроля доступа
в эту проверку не входит.

Для HTTPS с собственным CA передайте файл доверенного сертификата; проверка
TLS остаётся включённой:

```bash
VUI_LIVE_TEST_CA_FILE=/path/to/ca.crt LIVE_SMOKE_BASE_URL=https://localhost:8443 make live-smoke
```

Ошибки HTTP, сети, TLS или конфигурации завершают проверку ненулевым кодом
без вывода credentials, URL запроса или тела ответа.

Это проверка реальной интеграции, а не замена тестов с фикстурами. Она выводит
статусы, задержки, размеры ответов и количества событий, без содержимого логов.

Для короткого цикла разработки можно выбрать один тест:

```bash
UV_CACHE_DIR=/tmp/uv-cache uv run --directory backend pytest tests/test_config.py
npm --prefix frontend run test -- src/features/workspace/controller.test.tsx
npm --prefix frontend run test:e2e -- e2e/table-context.spec.ts --workers=4
```

## Изменение API

Для повторения REQ-16/19/22 на синтетическом VictoriaLogs запустите отдельный
одноразовый контейнер (порт 19428 должен быть свободен):

```bash
docker run -d --rm --name vui-feedback-smoke -p 127.0.0.1:19428:9428 victoriametrics/victoria-logs:v1.52.0 -storageDataPath=/tmp/vui-synthetic-data
VUI_AGGREGATION_TEST_URL=http://127.0.0.1:19428 UV_CACHE_DIR=/tmp/uv-cache uv run --directory backend pytest tests/integration/test_aggregation_feedback_live.py -q -rs
docker stop vui-feedback-smoke
```

Integration test пишет только синтетические события в этот отдельный экземпляр и
сравнивает компилятор с прямыми запросами: 3000 событий, 100 временных групп,
оба режима перцентиля, пустые значения и ноль. Останавливайте контейнер и
при неуспешной проверке; целевой источник для этого сценария не используется.

На том же одноразовом экземпляре REQ-24 проверяется отдельно:

```bash
VUI_AGGREGATION_TEST_URL=http://127.0.0.1:19428 UV_CACHE_DIR=/tmp/uv-cache uv run --directory backend pytest tests/integration/test_aggregation_limits_live.py -q -rs
```

Integration test использует только явно переданный URL, вставляет синтетические события
и проверяет через Search и настоящий адаптер: 500 из 600 категорий с признаком
неполноты и две полные временные серии по 180 интервалов в обоих порядках
группировок. Прежний потолок 120 и переданный лимит 1 не обрезают время.

На том же стенде проверяются все семь метрик и предел числа фактических групп по [инструкции REQ-60](../specs/060-dynamic-field-grouping/quickstart.md).

`docs/generated/openapi.json` — самостоятельный документный артефакт. Его
версию вместе с manifests меняет `bump-my-version`; backend не содержит
OpenAPI exporter. При изменении публичного API сначала обновите схему как
документированное решение, затем синхронизируйте frontend declarations:

```bash
make openapi
make check
```

В один коммит включаются изменение backend, contract/integration-тесты,
`docs/generated/openapi.json` и производный
`frontend/src/shared/api/schema.d.ts`. `make openapi` не запускает backend,
lifespan или подключение к VictoriaLogs.

## Диагностика

Для ограниченного opt-in измерения query path используйте
[процедуру REQ-55](query-performance-measurements.md). Mock работает без внешнего
источника; read-only loopback требует явного выбора отдельного стенда.
Summary разделяет accepted latency и ожидаемые budget refusals, HTTP subscribers
и уникальные producer attempts. Синтетические результаты и process-local
метрики не устанавливают SLO VictoriaLogs.

Все чтения VictoriaLogs ограничены `VUI_MAX_QUERY_RANGE_SECONDS` (345600,
96 часов). Общие deadlines: `VUI_SEARCH_DEADLINE_SECONDS=10`,
`VUI_AGGREGATE_DEADLINE_SECONDS=8`, `VUI_COUNT_DEADLINE_SECONDS=6`; они включают очередь. Все четыре настройки
положительные и конечные; пустое значение не отключает защиту. Сервер
публикует их в `GET /api/v1/sources`, объект `query_limits`.
`VUI_MAX_PAGE_OFFSET=9900` задаёт конечный неотрицательный предел offset:
по 100 событий доступны первые 100 страниц. Ноль оставляет первую страницу;
пустое значение и `None` недопустимы. `query_limits.max_page_offset` —
источник UI-предела; превышение на `/search` и `/search/page` возвращает HTTP 400/
`PAGE_OFFSET_EXCEEDED` до upstream. Экспорт offset=0/limit=10000 и context
сохраняют свои возможности. См. [REQ-51](specs/req-51-pagination-depth.md).
`VUI_TIMEOUT_SECONDS` остаётся пределом отдельного вызова, дополнительно
ограниченного оставшимся временем выполнения.

`POST /api/v1/search/page` загружает страницу без подсчёта и возвращает
абсолютный `resolved_time_range`; defaults: 100 строк, offset 0, `_time
descending`. Sentinel определяет `has_next`. `POST /api/v1/search/hits`
принимает только этот абсолютный диапазон и возвращает количество независимо
от страницы. Стандартный frontend-цикл выполняет две upstream operations,
следующая страница — одну. Старый `/search` остаётся совместимым для экспорта
и внешних клиентов. [Контракт REQ-50](specs/req-50-independent-page-count.md).

`VUI_MAX_AGGREGATION_BUCKETS=1000` — положительный целочисленный бюджет
временных интервалов, общий для fixed/auto шага, aggregate и preview.
Пустое, `None`, non-finite, ноль и отрицательные значения не допускаются.
Сервер укрупняет шаг, сохраняя полный `[start,end)`, и публикует бюджет в
`query_limits.max_aggregation_buckets`. Ready results содержат `time_intervals`
с requested/resolved шагом, причиной и числом пересекающих UTC buckets.
Этот бюджет не ограничивает серии и не подменяет row limits времени.
Невозможное покрытие UTC-сетки бюджетом возвращает item-level
`AGGREGATION_BUCKET_BUDGET_EXCEEDED`. [Контракт REQ-52](specs/req-52-time-bucket-budget.md).

HTTP 400 с `error_details.code` равным `QUERY_RANGE_INVALID` или
`QUERY_RANGE_EXCEEDED` означает ошибку диапазона, а не сетевой timeout.
После отказа по диапазону UI приостанавливает автообновление до явного
корректного запуска. Настройку максимума нужно согласовать с
`-search.maxQueryTimeRange` VictoriaLogs; увеличение лимита VUI не изменяет
настройки upstream. Отмена локального HTTP не доказывает остановку вычисления
на VictoriaLogs. Диагностика не должна содержать raw query или upstream body.

- При ошибке настроек в Compose проверьте обязательные переменные в
  `deploy/.env` и `deploy/.env.secrets`. При прямом запуске проверьте окружение backend.
- Ошибка прокси Vite: проверьте, что backend запущен на ожидаемом порту.
- Playwright не находит браузер: задайте путь к исполняемому Chromium.
- Локальная сборка работает иначе, чем Compose: после правок пересоберите
  контейнеры через `make up`; браузеру может потребоваться перезагрузка.

GitLab CI собирает и публикует backend/frontend в Harbor для `dev` и default
branch. Тестовые jobs и автоматическое развёртывание пока отсутствуют, поэтому
результаты локальных проверок по-прежнему фиксируются в описании изменения.
Правила повышения версии, настройки runner и теги образов описаны в
[руководстве по версиям и CI/CD](release-and-ci.md).

## Проверка границ подсчёта

Изолированная регрессия REQ-19 вставляет девять синтетических событий в
одноразовый VictoriaLogs и сравнивает scalar count с hits для целых и дробных
границ, OR-фильтров и pipeline. Не запускайте её на рабочем источнике.

```bash
docker run --rm -d --name vui-count-smoke -p 127.0.0.1:19429:9428 victoriametrics/victoria-logs:v1.52.0
VUI_COUNT_TEST_URL=http://127.0.0.1:19429 UV_CACHE_DIR=/tmp/uv-cache uv run --directory backend pytest tests/integration/test_count_consistency_live.py -q -rs
docker stop vui-count-smoke
```

Integration test принимает только HTTP URL на loopback. Нативный `/hits`
служит контролем расширения границ; адаптер должен вернуть точное количество
и сумму гистограммы, равные `stats count()` во всех 24 сравнениях.

## Проверка эксперимента REQ-29

`VITE_WORKSPACE_TIMEZONE=false make frontend-dev` запускает UI с принудительным
UTC. Для сборки: `VITE_WORKSPACE_TIMEZONE=false npm --prefix frontend run build`.
После изменения флага перезапустите Vite или пересоберите static bundle.
Browser regression: `npm --prefix frontend run test:e2e -- e2e/workspace-timezone.spec.ts`.
Для проверки отключения повторите эту команду с `VITE_WORKSPACE_TIMEZONE=false`
и `CI=1`, остановив предыдущий тестовый Vite на 4173, чтобы не использовать
сервер с другим флагом. Подробный [порядок отката](../deploy/README.md#эксперимент-часовых-поясов).
