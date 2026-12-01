---
status: accepted
date: 2026-09-11
supersedes: ADR-0001
amends: ADR-0022
amended-by: ADR-0026, ADR-0028, ADR-0032, ADR-0035, ADR-0036
---

# ADR-0025: Django и Lamb как основа backend

## Контекст

Backend прототипа вырос из одного transport-only API: он управляет ASGI
lifecycle нескольких источников, общим PostgreSQL-каталогом, middleware,
ошибками, метриками и версионированным контрактом. Пользователь выбрал
`chattti-api` как архитектурный образец. В нём Django владеет ASGI и routing,
Lamb — REST dispatch и инфраструктурными соглашениями, а
прикладные сервисы и SQLAlchemy остаются отдельными слоями.

## Решение

- Заменить FastAPI transport/runtime на Django ASGI и `lamb-core`.
- Описывать endpoints локальными Django apps, URLconf и асинхронными Lamb
  `RestView`-классами.
- Сохранить Pydantic как строгую схему публичных запросов и ответов; не вводить
  Django REST Framework. OpenAPI хранить отдельным документным артефактом.
- Сохранить Search и VictoriaLogsClient независимыми от HTTP framework.
- Организовать прикладной код локальными `modules/core`, `search`,
  `aggregation`, `victorialogs`, `workspaces`; это первоначальное разделение
  уточнено ADR-0027 и ADR-0028. Project package `vui` содержит только настройки
  и точки входа Django.
- Подключать PostgreSQL через `LAMB_DB_CONFIG` и
  `LambSQLAlchemyMiddleware`; views передают request-scoped async
  `self.db_session` в async SQLAlchemy repository.
- Хранить все mapped models на Lamb `DeclarativeBase` в
  `modules/core/models.py`. SQLModel не использовать.
- Заменить Alembic нумерованным `migrations` app с Python/SQL migrations,
  таблицей применённых миграций и Django/Lamb management commands. Начальная
  миграция создаёт `vui_workspaces`; контракт чистой установки уточнён ADR-0032.
- Хранить environment parsing, Lamb, DB и logging configuration в единственном
  `vui/settings.py`; отдельные `config.py` и `logging.json` не использовать.
- Сохранить `/api/v1`, эксплуатационные лимиты и внешний контроль доступа;
  форму transport-ошибок привести к стандарту Lamb по ADR-0026.

## Причины

Так backend следует единому для команды Django + Lamb стилю не только в HTTP,
но и в package boundaries, database lifecycle, migrations и эксплуатации.
Pydantic и application interfaces удерживают публичный контракт и доменную
логику стабильными; итоговая PostgreSQL-таблица и данные не меняются.

## Последствия

Появляются Django settings, URLconf, ASGI lifespan, request-scoped async DB
sessions и отдельный migrations app. FastAPI, Starlette, SQLModel и Alembic
удаляются из runtime. OpenAPI больше не генерируется backend, поэтому проект
владеет самостоятельной схемой публичного контракта. Contract-тесты вызывают
Django ASGI приложение с инъецированными границами; PostgreSQL integration
использует независимые async sessions.

ADR-0001 сохраняется как история и помечается заменённым этим решением.

## Проверка

- Contract tests всех API routes и middleware.
- Проверка `LAMB_DB_CONFIG`, централизованных models, migration discovery и
  Django system checks.
- PostgreSQL integration CRUD/CAS через независимые async sessions.
- Сравнение документного OpenAPI с frontend declarations, проверка lifespan и
  readiness.
- `make check`, Compose config и live smoke по доступному контуру.
