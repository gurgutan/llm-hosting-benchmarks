# VUI backend

Django + Lamb ASGI transport, Search orchestration, typed aggregation compiler и адаптер
VictoriaLogs. Credentials источников доступны только backend: в прежнем режиме
из environment, после активации локального доступа — из зашифрованного хранилища.

Upstream admission control по умолчанию ограничен параметрами
`VUI_MAX_CONCURRENT=4`, `VUI_MAX_QUEUED=8` и
`VUI_MAX_CONCURRENT_AGGREGATES=2`. Пустая пара первых двух отключает общий
семафор и очередь, пустая третья переменная независимо отключает семафор
агрегаций. HTTP-пул, heavy admission и внешние ограничения продолжают действовать. Строка
`None` поддерживается как эквивалентный явный маркер.

Новые heavy/group budgets конечны независимо от прежних семафоров:
`VUI_AGGREGATE_MAX_SERIES=100`, `VUI_AGGREGATE_MAX_GROUPS=2000`,
`VUI_HEAVY_AGGREGATE_MAX_RANGE_SECONDS=3600`,
`VUI_HEAVY_AGGREGATE_MAX_CONCURRENT=1`, `VUI_HEAVY_AGGREGATE_MAX_QUEUED=4`.
Все требуют положительное целое, empty/`None` недопустимы. Grouped fields
и cardinality metric fields требуют конечного литерального exact/in LogsQL
scope до HTTP. Контракт и ограничения: [REQ-53](../docs/specs/req-53-group-series-budget.md).

Source-scoped singleflight объединяет одинаковые unfinished query/page,
hits и compiled aggregate до admission. У subscribers свои deadline/request ID;
у producer фиксированный Search/count/aggregate deadline. Максимум 64 active/
retiring keys действует и при отключённых прежних семафорах; completed cache
отсутствует. Shutdown ждёт cleanup перед закрытием HTTP client.
[ADR-0047](../docs/adr/0047-source-singleflight.md).

Django владеет URL routing и request dispatch, Lamb — асинхронными
`RestView`, method guards и request-scoped SQLAlchemy sessions. ASGI entrypoint
`vui.asgi:application` получает Source registry от зарегистрированного
lifespan manager. Настройки environment, Lamb, PostgreSQL и JSON logging
собраны в `vui/settings.py` и читаются непосредственно из environment через
Lamb helpers; приложение не загружает `.env` самостоятельно.

Прикладной код разделён на `modules/core`, `auth`, `search`, `aggregation`
и `workspace`. VictoriaLogs client находится во внутреннем пакете
`modules/search/victorialogs`. Модели SQLAlchemy хранятся в `modules/core/models.py`
и тематических модулях. Каталог workspace хранится в PostgreSQL через
async SQLAlchemy repository и `self.db_session`, созданную Lamb middleware.
Асинхронные request-сессии используют asyncpg, а синхронные management commands
миграций — явно закреплённый `psycopg[c]` 3 с системным libpq.
При `VUI_AUTH_ENABLED=false` контроль доступа принадлежит внешней платформе,
а допущенные ею пользователи имеют доступ к каталогу записей без владельца. В локальном
режиме VUI проверяет функциональные права и назначения на объекты. Backend не
публикуется напрямую в обоих режимах.
Перед запуском примените `uv run --directory backend python manage.py migrations_apply`
из корня репозитория. Настройки соединения: `VUI_POSTGRES_HOST`,
`VUI_POSTGRES_PORT`, `VUI_POSTGRES_NAME`, `VUI_POSTGRES_USER`,
`VUI_POSTGRES_PASS`.
Несколько host и соответствующих port задаются списками через запятую, например
`VUI_POSTGRES_HOST=db-1,db-2` и `VUI_POSTGRES_PORT=5432,5432`.
Для multi-host конфигурации подключение `default` выбирает PostgreSQL node с
`target_session_attrs=read-write`, а `replica` предпочитает standby. Lamb
middleware предоставляет их в `request.lamb_db_session_map`; существующий
workspace repository использует основную session. В single-host конфигурации
оба ключа используют тот же endpoint без `target_session_attrs`.
Каждый async DB key держит пул из 50 соединений и допускает 5 дополнительных;
sync pool ограничен 5 соединениями и 5 overflow.
`python manage.py migrations_apply --check-only` проверяет подключение к
основной БД, старый каталог и номера ожидающих миграций без записи в БД.
`python manage.py migrations_check` завершается ошибкой при наличии
неприменённых миграций. Явный флаг `--rename-conflicting-workspaces`
разрешает переименование конфликтующих записей в транзакции миграций.
Подробности: [каталог и эксплуатация](../deploy/workspace-storage.md),
[ADR-0022](../docs/adr/0022-shared-workspace-catalog.md).

`/api/v1/workspaces` предоставляет список и создание, `/{id}` — чтение,
обновление и удаление. Update/Delete требуют текущую revision; конфликт
возвращает 409, отсутствие записи — 404, недоступность БД — 503.
В локальном режиме список и чтение учитывают права; `/{id}/access` управляет
назначениями владельца и `/{id}/recipients` ищет известных пользователей и
группы. Доступ к workspace не предоставляет доступ к источнику.
Точные модели запросов и ответов находятся в самостоятельном документном
[OpenAPI-артефакте](../docs/generated/openapi.json). Backend его не генерирует;
`make openapi` синхронизирует по нему только frontend declarations.
В хранилище попадают только настройки, включая query; результаты и credentials
запрещены. Не включайте документы workspace в диагностические логи.

`POST /api/v1/search/page` возвращает отсортированные события и `has_next`
за одну upstream-операцию. Первая страница содержит 100 событий; sentinel
запрашивается дополнительно и не включается в ответ. Разрешённый относительный
диапазон материализуется в `resolved_time_range`. Отдельный
`POST /api/v1/search/hits` принимает только абсолютный диапазон этой страницы
и ту же query/Source/Streams/filter_clause область. Его конечный бюджет
`VUI_COUNT_DEADLINE_SECONDS=6` включает локальную очередь и публикуется в
`query_limits.count_deadline_seconds`. Отказ подсчёта возвращается как ошибка,
успешный ноль остаётся валидным результатом. Изоляция от новых поступлений
и retention между двумя операциями не обещается.

Обычные unit/contract тесты не требуют PostgreSQL. Для integration подготовьте
отдельную disposable PostgreSQL, задайте параметры выше и примените миграции.
Затем из корня проекта:

```bash
VUI_TEST_POSTGRES_URL=postgresql://… uv run --directory backend pytest tests/test_workspace_postgres.py
```

`VUI_TEST_POSTGRES_URL` указывает на уже мигрированную disposable БД; схема URL
может быть обычной `postgresql://`, тест включает asyncpg сам. URL не
используется командой миграции: её соединение задают
`VUI_POSTGRES_*`. Тесты создают, изменяют и удаляют синтетические записи;
не направляйте их в рабочий каталог и не публикуйте секреты из URL.

`GET /api/v1/streams` получает нативный каталог VictoriaLogs; панель Streams
временно скрыта в UI, backend-контракт сохранён. Текущая семантика описана в
[руководстве разработчика](../docs/development.md#каталог-streams).

## Локальные сеансы REQ-57

По умолчанию `VUI_AUTH_ENABLED=false`, доступ определяет внешняя платформа.
При `VUI_AUTH_ENABLED=true` одноразовый сервис `activate` выполняет первую
активацию с `VUI_AUTH_ADMIN_PASSWORD` из `deploy/.env.secrets`.
После миграций `auth_activate --login admin` создаёт первого администратора
при пустом каталоге, импортирует источники и назначает владельца существующим
workspace в одной транзакции. Пароль новой записи вводится в терминале без
эха или через `--password-stdin`. При наличии администратора укажите его
логин. После активации повторный запуск сразу возвращает статус. Для
отдельного создания администратора доступна `auth_bootstrap`.
[Инструкция активации](../deploy/workspace-storage.md#активация-локального-контроля-доступа)

При `VUI_AUTH_ENABLED=true` доступны локальные пользователи, группы, роли,
сеансы, настройки источников и объектные назначения. Секреты Basic Auth
не возвращаются при чтении настроек. Права роли и доступ к Source/workspace
проверяются отдельно; LDAP относится к последующему этапу. Запросы записи
и поисковые POST требуют `X-VUI-Request: 1`. За HTTPS-прокси origin задаётся
`VUI_AUTH_ORIGIN`. Браузер передаёт `X-VUI-Session`, чтобы сервер мог проверить
сеанс вкладки до выполнения операции. Проверка пароля ограничена общим для
workers счётчиком. При превышении 10 попыток на логин или 120 на приложение
за минутное окно возвращается 429. Подробный SQL-журнал с параметрами отключён
в локальном режиме.

Проверка сеансов и прав на отдельной мигрированной PostgreSQL выполняется
через `VUI_TEST_AUTH_POSTGRES_URL=postgresql://… uv run --directory backend pytest tests/test_auth_postgres.py`.

Команды и настройка среды: [руководство разработчика](../docs/development.md).
Границы модулей: [архитектура](../ARCHITECTURE.md).
Публичный контракт: [OpenAPI](../docs/generated/openapi.json).
