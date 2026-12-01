# Развёртывание VUI через Docker Compose

Каталог задаёт локальный односерверный Compose-пример приложения с изолированными
сетями, named volume и proxy. По умолчанию доступ контролирует внешняя
платформа. Встроенный локальный режим включается после активации.
Production-топология остаётся ответственностью внешней платформы.

## Состав и границы

Compose запускает `postgres`, одноразовые `migrate` и `activate`, затем
`backend` и `frontend`. PostgreSQL становится healthy до миграции.
Успешная миграция разрешает активацию, успешная активация — запуск backend,
а readiness backend — запуск frontend. Наружу публикуется только frontend на
`127.0.0.1:8080` по умолчанию; порт PostgreSQL не публикуется.

Frontend монтирует `nginx.conf`, который обслуживает SPA, `/healthz`, `/api` и
`/metrics`. Backend не публикуется и доступен только во внутренней сети.
Сетевой доступ требует HTTPS и сетевой защиты; при отключённой RBAC внешняя
платформа также отвечает за вход и контроль доступа.
`compose.tls.yaml` — локальный пример TLS, который сам не ограничивает доступ.

## Environment и секреты

Несекретные значения и ссылки на образы хранятся в `.env`, секреты — только в
`.env.secrets`. Подготовьте локальные файлы из версионируемых примеров:

```bash
cd /opt/vui/deploy
cp .env.example .env
cp .env.secrets.example .env.secrets
chmod 600 .env.secrets
```

Каталог источников для прежнего режима и первого импорта задаётся через `VUI_SOURCES`. Общие credentials
basic-источников — `VUI_VICTORIA_LOGIN` и `VUI_VICTORIA_PASSWORD`; значения
внутри записи источника имеют приоритет. Для PostgreSQL обязателен отдельный
`VUI_POSTGRES_PASS`. Старые `VICTORIALOGS_*` не поддерживаются.

`VUI_AUTH_ENABLED=false` по умолчанию сохраняет прежний внешний контроль.
Для первого запуска с локальным входом задайте `VUI_AUTH_ENABLED=true` в
`.env`, а `VUI_AUTH_ADMIN_PASSWORD` и Fernet-ключ `VUI_AUTH_SECRET_KEY` в
`.env.secrets`. Укажите внешний `VUI_AUTH_ORIGIN`. Для HTTPS используйте
`VUI_AUTH_COOKIE_SECURE=true`. Значение `false` допустимо для отдельной
локальной HTTP-проверки. Ключ хранится вне БД.
Пошаговый переход и восстановление описаны в
[инструкции активации](workspace-storage.md#активация-локального-контроля-доступа).

Для HTTPS-подключений к VictoriaLogs backend по умолчанию проверяет
сертификат и имя сервера. Для явного отключения этой проверки задайте
`VUI_HTTPX_VERIFY=false` в `.env` и пересоздайте backend. Параметр общий для
всех источников в обоих режимах доступа. Пустые и некорректные значения
приводят к ошибке запуска. [REQ-58](../specs/058-backend-httpx-tls/spec.md)

Переменные источников и лимитов действуют в прежнем режиме и служат
исходными значениями при активации. После неё источники и лимиты
редактируются в VUI: сохранённая ревизия подхватывается каждым worker при
следующем запросе, изменение environment или restart не заменяют настройки БД.

Service-level environment не участвует в `${...}`-подстановке Compose. Поэтому
две пары `--env-file` обязательны во всех командах; полный вывод `config` не
публикуйте, поскольку он содержит подставленные секреты.

Все чтения ограничены `VUI_MAX_QUERY_RANGE_SECONDS=345600` (96 часов).
Согласуйте его с `-search.maxQueryTimeRange` каждого подключённого VictoriaLogs;
ровно максимальный диапазон допустим. Backend не обрезает запросы молча.
`VUI_SEARCH_DEADLINE_SECONDS=10`, `VUI_AGGREGATE_DEADLINE_SECONDS=8` и
`VUI_COUNT_DEADLINE_SECONDS=6` для самостоятельного подсчёта включают
очередь и HTTP; `VUI_TIMEOUT_SECONDS` ограничивает отдельный вызов в пределах
оставшегося deadline. Эти четыре значения должны быть положительными и
конечными, пустое значение недопустимо. В прежнем режиме после изменения
перезапустите backend.
Frontend получает лимиты через каталог Sources при загрузке страницы.
`VUI_MAX_PAGE_OFFSET=9900` ограничивает глубину таблиц первыми 100 страницами
по 100 событий. Настройка — неотрицательное целое: `0` оставляет первую
страницу, пустая строка и `None` недопустимы. При большем offset backend
отказывает до upstream с HTTP 400/`PAGE_OFFSET_EXCEEDED`. UI использует
`query_limits.max_page_offset`; экспорт с offset=0 до 10000 событий и context
сохраняются. В прежнем режиме после изменения перезапустите backend и
перезагрузите UI.
Каталог Streams охватывает только это скользящее окно, а не весь срок хранения.

`VUI_MAX_AGGREGATION_BUCKETS=1000` задаёт общий положительный целочисленный
бюджет UTC-интервалов aggregate/preview. Пустая строка, `None`, non-finite,
ноль и отрицательные значения запрещены. При превышении сервер укрупняет
fixed/auto шаг без изменения диапазона; бюджет опубликован в Sources
`query_limits.max_aggregation_buckets`, фактический шаг — в ready result и UI.
В прежнем режиме после изменения перезапустите backend. Default предварительный и требует
нагрузочных измерений; бюджет не ограничивает число серий.

По умолчанию `VUI_MAX_CONCURRENT=4` и `VUI_MAX_QUEUED=8` ограничивают
upstream-операции отдельно в каждом Source и backend worker. Чтобы делегировать
admission control HTTP-пулу и VictoriaLogs, оставьте обе переменные пустыми:
`VUI_MAX_CONCURRENT=` и `VUI_MAX_QUEUED=`. Строка `None` поддерживается как
эквивалентный маркер. Пустое значение или `None` только у одной переменной не
допускается. Второй семафор настраивается независимо через
`VUI_MAX_CONCURRENT_AGGREGATES` с default `2`; пустое значение отключает его.
Чтобы отключить прежние семафоры, оставьте пустыми все три переменные.
Новый heavy admission остаётся конечным. Fan-out остальных операций
умножается на число workers, реплик и Source к одному физическому VictoriaLogs
и требует отдельной нагрузочной проверки.

Технические бюджеты [REQ-53](../docs/specs/req-53-group-series-budget.md):
`VUI_AGGREGATE_MAX_SERIES=100`, `VUI_AGGREGATE_MAX_GROUPS=2000`,
`VUI_HEAVY_AGGREGATE_MAX_RANGE_SECONDS=3600`,
`VUI_HEAVY_AGGREGATE_MAX_CONCURRENT=1`, `VUI_HEAVY_AGGREGATE_MAX_QUEUED=4`.
Все положительные целые; empty/`None` не принимаются. В прежнем режиме нужен restart backend;
значения публикуются через Sources `query_limits`. При включённом общем
semaphore heavy сохраняет последний slot/queue place для page/прочих чтений.
При единственном транспортном слоте heavy отклоняется до HTTP.
Field grouping использует фактические значения; число групп проверяется до
отсечения строк. Для cardinality по полю группировки в группе не более одного
непустого значения, для другого поля метрики сохраняется требование конечной
области. Предел результата не ограничивает внутреннее построение групп в
VictoriaLogs. Defaults предварительные; до ввода в эксплуатацию проверьте
ресурсные отказы и влияние высокой кардинальности на параллельный поиск на
целевой версии VictoriaLogs. [REQ-60](../specs/060-dynamic-field-grouping/spec.md).

Singleflight сохраняет независимый предел 64 active/retiring producer keys на
Source/tenant/worker, включая очередь и cleanup. Предыдущие environment-флаги
семафоров не отключают этот cap или heavy admission. Новых environment-параметров
нет. Query/count/aggregate producer используют соответствующие фиксированные
deadlines; после завершения следующий запрос читает источник заново.
Отмена одного subscriber не прерывает других; shutdown дренирует producers
до закрытия транспорта. [ADR-0047](../docs/adr/0047-source-singleflight.md).

## Образы

По умолчанию backend и frontend собираются из текущего checkout в локальные
`vui-backend:${VUI_IMAGE_TAG}` и `vui-frontend:${VUI_IMAGE_TAG}`. Переменные
`REGISTRY_IMAGE_VUI_BACKEND` и `REGISTRY_IMAGE_VUI_FRONTEND` позволяют без
overlay использовать опубликованные Harbor-образы. `migrate` и `activate`
используют тот же образ, что и backend.

Образ PostgreSQL задаётся `REGISTRY_IMAGE_POSTGRES`. Текущее значение и
fallback — `postgres:17.11-trixie`.

Для опубликованных образов укажите подтверждённые digest из одного pipeline:

```dotenv
REGISTRY_IMAGE_VUI_BACKEND=harbor.example.com/project/vui/backend@sha256:<backend-digest>
REGISTRY_IMAGE_VUI_FRONTEND=harbor.example.com/project/vui/frontend@sha256:<frontend-digest>
```

Checkout должен соответствовать commit образов, поскольку Compose и
`nginx.conf` остаются частью runtime-контракта.

## Проверка и запуск из исходников

```bash
docker compose --env-file .env --env-file .env.secrets config --quiet
docker compose --env-file .env --env-file .env.secrets build --pull
docker compose --env-file .env --env-file .env.secrets up -d --remove-orphans
docker compose --env-file .env --env-file .env.secrets ps -a
```

Для готовых Harbor-образов вместо сборки:

```bash
docker compose --env-file .env --env-file .env.secrets config --quiet
docker compose --env-file .env --env-file .env.secrets pull
docker compose --env-file .env --env-file .env.secrets up -d --no-build --remove-orphans
docker compose --env-file .env --env-file .env.secrets ps -a
```

Ожидаемое состояние после запуска — `postgres` healthy, `migrate` и `activate`
exited (0), `backend` и `frontend` healthy.

## Проверка приложения

```bash
curl --fail --silent --show-error http://127.0.0.1:8080/healthz
curl --fail --silent --show-error http://127.0.0.1:8080/api/v1/health/ready
docker compose --env-file .env --env-file .env.secrets logs --tail=100 backend frontend
```

Ожидаются `ok` и `{"status":"ready"}`. Readiness подтверждает соединение с
мигрированной PostgreSQL, но не доступность VictoriaLogs. Источник проверяется
поиском через UI или `make live-smoke` из корня checkout без публикации Log
Events и raw query.

## HTTPS

Для локальной проверки TLS задайте абсолютные `VUI_TLS_CERT` и `VUI_TLS_KEY`,
порт `VUI_HTTPS_PORT`, затем добавьте TLS overlay. Listener остаётся на loopback:

```bash
docker compose --env-file .env --env-file .env.secrets \
  -f compose.yaml -f compose.tls.yaml up -d --build
curl --cacert /path/to/ca.crt -I https://localhost:8443/
curl --cacert /path/to/ca.crt \
  https://localhost:8443/api/v1/workspaces
```

При `VUI_AUTH_ENABLED=false` оба запроса ожидают 200 без входа; в локальном
режиме каталог без сеанса возвращает 401. Не используйте `curl -k` в эксплуатации.
TLS шифрует соединение; сетевую защиту обеспечивает внешняя платформа.

## Несколько источников VictoriaLogs

В прежнем режиме `VUI_SOURCES` в `.env.secrets` задаёт полный каталог и служит
начальным импортом при активации. Для Basic Auth поля JSON
`login` и `password` можно опустить, чтобы использовать общие credentials:

```dotenv
VUI_SOURCES='[{"id":"primary","name":"Основной","base_url":"https://logs.example.internal","auth_kind":"basic","account_id":"1","project_id":"2"}]'
```

Если VictoriaLogs доступна без авторизации, задайте `auth_kind: "none"`, а
`VUI_VICTORIA_LOGIN` и `VUI_VICTORIA_PASSWORD` оставьте пустыми. В этом режиме
backend не отправляет `Authorization`. Для `auth_kind: "basic"` полная пара
credentials остаётся обязательной.

`id` должен быть уникальным и стабильным. Tenant IDs задаются в каждой записи
источника. В прежнем режиме после изменения пересоздайте backend через
полную команду `up -d`; после активации настройки и назначения источников
изменяются в VUI. Идентичность источника, включая endpoint и tenant, неизменна:
для другой идентичности создайте новый источник. Обычный API каталога отдаёт
только разрешённые id и name; сохранённые credentials не возвращаются.

## Обновление, rollback и остановка

До обновления сохраните commit, digest обоих образов и backup PostgreSQL.
После замены checkout или image variables повторите `config --quiet`, pull или
build, `up -d --remove-orphans` и проверки. Для rollback восстановите
совместимые checkout и digest; откат к версии со старой схемой приложения не
должен выполняться поверх изменённой БД без проверенного плана восстановления.

После выбора колонки `_msg` сохранённый workspace содержит новый необязательный
признак. Прежний backend и frontend со строгой схемой не принимают документы с
ним. Обновляйте компоненты согласованно. Перед откатом на прежнюю версию удалите
колонку `_msg` во всех затронутых таблицах и сохраните workspace в новой версии
либо восстановите проверенную совместимую резервную копию, учитывая потерю
изменений после неё. Ссылки, созданные с новой колонкой, прежней версией тоже
не поддерживаются. [ADR-0055](../docs/adr/0055-message-table-message-column.md).

```bash
docker compose --env-file .env --env-file .env.secrets down
docker compose --env-file .env --env-file .env.secrets logs --tail=200
```

Named volume `workspace_data` сохраняется при обычном `down`; не выполняйте
`down -v` для рабочего каталога. Порядок backup, проверяемого restore и смены
пароля описан в [руководстве каталога workspace](workspace-storage.md).

## Логирование

Backend пишет runtime и access logs как JSON в stdout. Nginx пишет access logs
в формате `graylog_json`, native error logs — текстом в stdout. Компоненты не
создают log-файлы и не задают Docker logging driver; сбор и retention принадлежат
платформе. Не публикуйте логи или rendered Compose, если они могут содержать
credentials, raw queries либо Log Events.

## Эксперимент часовых поясов

`VITE_WORKSPACE_TIMEZONE=false` действует во время сборки frontend. Для
локального образа задайте значение в `.env` и пересоберите frontend. Для Harbor
флаг должен быть передан pipeline при сборке; environment готового контейнера
не меняет уже собранный JavaScript.
