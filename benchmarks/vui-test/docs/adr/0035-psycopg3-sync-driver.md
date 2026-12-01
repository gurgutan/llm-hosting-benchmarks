---
status: accepted
date: 2026-09-14
amends: ADR-0025
amended-by: ADR-0036
---

# ADR-0035: psycopg 3 для синхронного PostgreSQL-контура

## Контекст

Backend использует два SQLAlchemy-контура через Lamb: асинхронные
request-scoped sessions работают через asyncpg, а синхронные management
commands миграций — через psycopg2. Psycopg2 устанавливался неявно extra
`lamb[postgresql]`, из-за чего выбор устаревшего sync-драйвера принадлежал
транзитивной зависимости, а не приложению.

## Решение

- Удалить extra `postgresql` из зависимости Lamb и явно установить
  `psycopg[c]>=3.3.5`.
- Использовать SQLAlchemy dialect `postgresql+psycopg` для синхронных Lamb
  sessions и нумерованных migrations.
- Сохранить `postgresql+asyncpg` для асинхронных request-сессий.
- Не менять PostgreSQL schema, migrations format, environment contract и
  публичный HTTP API.

## Причины

Явная зависимость закрепляет выбранный приложением драйвер и исключает
одновременную установку psycopg2. C implementation использует системный
`libpq` и подходит production runtime; backend image компилирует extension с
временными build-зависимостями и сохраняет `libpq5`. Замена asyncpg не нужна
для достижения цели и расширила бы риск
изменения производительности основного request path.

## Последствия

Management commands и синхронные проверки соединения используют psycopg 3.
Async workspace repository продолжает работать через asyncpg. Существующие
параметры соединения `connect_timeout` и PostgreSQL `options` поддерживаются
psycopg 3, поэтому эксплуатационный timeout сохраняется.

## Проверка

- dependency lock содержит `psycopg` и `psycopg-c`, но не binary-варианты
  psycopg 2/3;
- архитектурный тест проверяет оба SQLAlchemy dialect;
- Django system check и backend tests;
- opt-in PostgreSQL integration test при доступной disposable БД;
- общий `make check`.
