# Обзор `lamb-core` и его роли в VUI

Дата исследования: 2026-09-13  
Проверенная версия: `3.5.39`  
Проверенный commit: [`0cdf2ab`](https://github.com/ESCape-Tech-LLC/lamb-core/tree/0cdf2abca5f4f14b3914b0c583860e84a2acb406)

## Краткий вывод

`lamb-core` — общий инфраструктурный пакет для Django-приложений. Его
основное назначение — дать приложению согласованные REST views, обработку
методов и ошибок, JSON-сериализацию, SQLAlchemy database lifecycle,
middleware, конфигурационные утилиты и logging/observability helpers.

Это не доменный пакет VUI и не клиент VictoriaLogs. В VUI доменная логика
поиска, агрегаций и VictoriaLogs transport находится в `modules/search`, а
Lamb является нижележащим transport/runtime слоем.

## Что входит в пакет

| Область | Основные модули | Назначение |
| --- | --- | --- |
| Django integration | `lamb/__init__.py`, `lamb/settings.py` | `AppConfig` и значения настроек по умолчанию |
| REST transport | `lamb/rest`, `lamb/middleware/rest.py` | class-based dispatch, guards HTTP methods, JSON responses и единый error envelope |
| SQLAlchemy | `lamb/db` | конфигурация engines, sync/async sessions, pooled contexts и общий `DeclarativeBase` |
| JSON | `lamb/json` | сериализация дат, UUID, Decimal, dataclasses, SQLAlchemy/Cassandra response objects |
| Input helpers | `lamb/utils/dpath.py`, `validators.py`, `transformers.py` | извлечение значений из dict/settings/environ/QueryDict/XML, преобразование и валидация |
| Middleware | `lamb/middleware` | database sessions, CORS, device info, request context, XRay/XLine, execution time |
| Logging | `lamb/log` | текстовые/JSON formatter-ы, request metadata и telemetry fields |
| Management | `lamb/management` | базовые Django management commands и database-aware options |
| Дополнительные сервисы | `lamb/service` | Redis cache/throttling, AWS/S3, Kafka config, image upload, event logging, in-app purchases |
| Типы и расширения | `lamb/types`, `lamb/ext` | PostgreSQL annotations, JSON/device/image/locale types, GeoIP/XML/openpyxl helpers |

Пакет поставляется как один довольно широкий framework toolkit. В `setup.cfg`
его базовые зависимости включают Django, SQLAlchemy, SQLAlchemy Utils,
Pillow, Redis, requests, AWS/Celery и набор утилит; PostgreSQL и async stack
подключаются extras. Это объясняет, почему installed dependency шире, чем
необходимый VUI subset.

## Ментальная модель request lifecycle

Для REST endpoint поток можно представить так:

```text
ASGI/Django
  -> Django middleware chain
       -> LambSQLAlchemyMiddleware
            -> request-scoped SQLAlchemy sessions
       -> Lamb RestView + HTTP method decorator
            -> application view
       -> result (dict/model/Pydantic payload)
            -> LambRestApiJsonMiddleware
                 -> JsonResponse
```

Если view выбрасывает `ApiError`, Lamb превращает его в JSON примерно такого
вида:

```json
{
  "error_code": 2002,
  "error_message": "...",
  "error_details": {"...": "..."}
}
```

Обычные исключения нормализуются в server/database/request-size errors.
Сам пакет не знает бизнес-кодов VUI: приложение наследует `ApiError` и задаёт
свои коды и HTTP statuses.

## Основные функции подробнее

### 1. Django + REST слой

`LambAppConfig` регистрирует пакет как Django app и добавляет defaults
настроек. `RestView` — лёгкий class-based dispatcher: HTTP method выбирает
одноимённый `get`, `post`, `put` и т. п.; для async views используется тот же
контракт без перехода к отдельному REST framework.

`rest_allowed_http_methods` и `a_rest_allowed_http_methods` ограничивают
методы endpoint-а и отвечают на `OPTIONS` заголовком `Allow`. Они также
вызывают `RestView.as_request_callable()`.

`LambRestApiJsonMiddleware` делает две вещи:

1. превращает возвращённый view обычный Python object в `JsonResponse`;
2. переводит исключения в стабильный envelope с `error_code`,
   `error_message`, `error_details` и HTTP status.

Это transport convention, а не схема доменных запросов. В VUI схемы
запросов/ответов остаются Pydantic-моделями.

### 2. Database lifecycle на SQLAlchemy

`lamb.db.config.Config` описывает sync/async driver, host/port, database,
credentials и engine/session options. `lamb.db.session` кэширует engines и
session makers по ключу `(db_key, pooled, sync)`, создаёт sync или async
SQLAlchemy sessions и предоставляет общий `DeclarativeBase`.

`LambSQLAlchemyMiddleware` на каждый HTTP request создаёт контексты сессий
для всех записей `LAMB_DB_CONFIG`, кладёт карту в
`request.lamb_db_session_map`, а database `default` дополнительно доступна
как `request.lamb_db_session`. `RestView.db_session` — удобное свойство для
получения этой request-scoped session.

Важное свойство для VUI: Lamb не является ORM-доменной моделью и не диктует
repository API. Он даёт lifecycle и общую SQLAlchemy base; транзакции,
queries и repository остаются кодом приложения.

### 3. JSON и response encoding

`JsonResponse` выбирает JSON engine из настроек и использует `JsonEncoder`.
Encoder умеет обрабатывать, в частности, `datetime`, `date`, `Decimal`, UUID,
set, phone numbers, dataclasses и объекты с
`ResponseConformProtocol`/`ResponseEncodableMixin`.

Благодаря этому SQLAlchemy-модель может явно определить, какие атрибуты
разрешено отдавать наружу, а проект может назначить собственный encoder или
datetime transformer. Это не заменяет Pydantic validation: сериализация и
валидация — разные уровни.

### 4. Конфигурация, parsing и validation helpers

`dpath_value` унифицирует чтение значения с ожидаемым типом, default,
`allow_none` и transformer-ом. В зависимости от источника он работает с
dict, Django settings, environment, `QueryDict` и XML.

Validators покрывают диапазоны, длины, URL, email, IP, port, timeout, UUID и
непустые значения. Transformers нормализуют bool, typed lists, enums, UUID,
дату/время и строки.

Практический смысл — централизовать ошибки параметров и не размазывать
одинаковый parsing по Django settings и views.

### 5. Middleware, logging и observability

Базовый `LambMiddlewareMixin` умеет работать с sync и async Django
pipelines, вызывая независимые `before_request` и `after_response` hooks.
Дополнительные middleware пакета умеют:

- добавить CORS headers;
- разобрать device/app headers и IP/GeoIP;
- хранить текущий request в `contextvars`;
- нормализовать `X-Lamb-XRay` и `X-Lamb-XLine` для корреляции;
- измерять длительность request-а и при настройке сохранять markers в
  SQLAlchemy-модели;
- централизованно форматировать request logs в JSON или multiline format.

Эти возможности опциональны: наличие модулей в пакете не означает, что они
включены в конкретном приложении.

### 6. Сопутствующие интеграции

Пакет также содержит готовые, но независимые building blocks для Redis
(generic, Sentinel, Cluster, sync/async cache и rate limiting), AWS/S3,
Kafka config, image slicing/upload (disk/S3), event logging и проверки
in-app purchases Apple/Google.

Это объясняет широкий dependency footprint `lamb-core`. Эти интеграции не
являются частью базового request flow VUI.

## Роль в текущем VUI

Зависимость закреплена в [`backend/pyproject.toml`](../../backend/pyproject.toml)
как `lamb[asyncio,asyncpg,boost,postgresql]`, а lock фиксирует версию
`3.5.39` и commit `0cdf2ab` в
[`backend/uv.lock`](../../backend/uv.lock). Значит, ниже описано поведение
именно установленной версии, а не абстрактно «последнего Lamb».

### Что VUI использует

1. **Django application integration.**
   [`vui/settings.py`](../../backend/vui/settings.py) подключает
   `lamb.LambAppConfig`, хранит `LAMB_DB_CONFIG`, Lamb response settings,
   JSON logging settings и `LAMB_DPATH_DICT_ENGINE`.

2. **REST views и method guards.**
   [`modules/search/views.py`](../../backend/modules/search/views.py) и
   [`modules/workspace/views.py`](../../backend/modules/workspace/views.py)
   наследуются от `RestView` и используют async method decorators. View
   отвечает только за HTTP adapter: разобрать Pydantic body, выбрать service,
   вернуть payload.

3. **Единый JSON/error transport.**
   `LambRestApiJsonMiddleware` подключён в Django `MIDDLEWARE`. Локальные
   `SearchError`, `WorkspaceConflictError` и другие ошибки наследуются от
   `lamb.exc.ApiError`, поэтому получают один публичный формат, но сохраняют
   доменные коды VUI.

4. **Request-scoped async PostgreSQL sessions.**
   [`LambSQLAlchemyMiddleware`](../../backend/vui/settings.py) выдаёт
   каждому запросу async session. `WorkspaceRepository` получает её через
   `RestView.db_session`; приложение не создаёт session в каждом view и не
   передаёт database credentials во frontend.

5. **Shared SQLAlchemy models and PostgreSQL types.**
   [`modules/core/models.py`](../../backend/modules/core/models.py) использует
   Lamb `DeclarativeBase` и annotations `uuid_pk`, `jsonb`, `timestamp_tz`,
   `int_i` и другие. На этой базе описаны `vui_workspaces` и
   `vui_migrations`.

6. **Management command foundation.**
   [`migrations_apply`](../../backend/migrations/management/commands/migrations_apply.py)
   и [`migrations_check`](../../backend/migrations/management/commands/migrations_check.py)
   наследуются от `LambCommand`, чтобы получить единые `--db-key`, sync/async
   database session и log-level options.

7. **Settings parsing and logging.**
   `dpath_value`, validators, JSON `RequestJsonFormatter` и Lamb logging
   constants используются в [`vui/settings.py`](../../backend/vui/settings.py)
   и тестах observability.

### Что VUI не передаёт Lamb

Lamb не выбирает VictoriaLogs source, не компилирует LogsQL, не выполняет
search/hits/fields/aggregation и не знает workspace contract. Вызов выглядит
концептуально так:

```text
HTTP request
  -> Lamb RestView / JSON / errors / DB session
  -> VUI Search service
  -> VUI VictoriaLogsClient
  -> configured VictoriaLogs source
```

Lifespan VUI создаёт `httpx.AsyncClient`, `VictoriaLogsClient` и `Search`, а
затем публикует typed `SearchRegistry`; это видно в
[`modules/core/lifespan_manager.py`](../../backend/modules/core/lifespan_manager.py).
Lamb здесь предоставляет только ошибку конфигурации и инфраструктурный
контур Django/ASGI.

### Какие Lamb-возможности сейчас не активны

По импортам и `MIDDLEWARE` текущего backend-а не используются Lamb CORS,
device-info, current-request, XRay, execution-time middleware, Redis cache/
throttling, AWS/S3 upload, Kafka, image service, event logging и in-app
purchases. То, что соответствующий код присутствует в установленном пакете,
не означает включённую capability VUI.

## Практический итог

Если убрать `lamb-core`, VUI пришлось бы самостоятельно заменить как минимум
следующие связки: `RestView` и method guards, JSON/error middleware,
request-scoped SQLAlchemy engine/session registry, `DeclarativeBase`/PostgreSQL
annotations, typed settings helpers, management command base и JSON logging.

При этом Search, aggregation и VictoriaLogs adapter концептуально могут
остаться прежними: ADR проекта специально сохраняет их независимыми от HTTP
framework. Поэтому Lamb в VUI — важный foundational runtime adapter, но не
центр предметной логики продукта.

## Источники

- [Официальный репозиторий `lamb-core`](https://github.com/ESCape-Tech-LLC/lamb-core)
- [Исходный код проверенного commit `0cdf2ab`](https://github.com/ESCape-Tech-LLC/lamb-core/tree/0cdf2abca5f4f14b3914b0c583860e84a2acb406)
- [Официальный README пакета](https://github.com/ESCape-Tech-LLC/lamb-core/blob/0cdf2abca5f4f14b3914b0c583860e84a2acb406/README.md)
- [Официальная конфигурация зависимостей `setup.cfg`](https://github.com/ESCape-Tech-LLC/lamb-core/blob/0cdf2abca5f4f14b3914b0c583860e84a2acb406/setup.cfg)
- [ADR-0025 VUI: Django и Lamb как основа backend](../adr/0025-django-lamb-backend.md)
- [Архитектура VUI](../../ARCHITECTURE.md)
