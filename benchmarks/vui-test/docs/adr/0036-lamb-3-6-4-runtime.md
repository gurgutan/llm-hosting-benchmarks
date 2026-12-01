---
status: accepted
date: 2026-09-14
amends: ADR-0025, ADR-0035
---

# ADR-0036: обновление runtime на Lamb 3.6.4

## Контекст

Lamb 3.6.4 добавляет штатную поддержку psycopg 3, исправляет JSON serializer
для него и обновляет sync/async middleware. Одновременно библиотека удаляет
часть прежних extras и re-export `DeclarativeBase`, меняет database defaults и
устанавливает `psycopg2-binary` как основную зависимость.

## Решение

- Закрепить Lamb на VCS-теге `v3.6.4` и использовать только extra `boost`.
- Импортировать `DeclarativeBase` из `lamb.db.session`.
- Явно задать нейтральные locale defaults, которые `lamb.types` 3.6.4 читает
  при импорте, даже без device middleware.
- Сохранить `postgresql+psycopg` и явную зависимость `psycopg[c]>=3.3.5` для
  sync-контура; наличие транзитивного psycopg2 считать допустимым.
- Сохранить asyncpg и явные `engine_options`/`aengine_options` VUI.
- Для multi-host подключения передавать sync и async драйверам
  `target_session_attrs=read-write` в `default` и `prefer-standby` в отдельном
  подключении `replica`; для одиночного host не добавлять параметр.
- Не менять публичный API, database schema и environment contract.

## Причины

Версия 3.6.4 понимает psycopg 3 без локального обхода и содержит актуальные
middleware fixes. Явные options остаются нужны: defaults Lamb не задают
`statement_timeout` и `hide_parameters`, а async pool `100 + 100` превышает
ограничение VUI `50 + 5` на каждый DB key. Sync pool остаётся `5 + 5`.

## Последствия

В image одновременно присутствуют модули `psycopg2` и `psycopg`, но SQLAlchemy
однозначно выбирает последний через dialect. Это увеличивает dependency
surface, не создавая import-конфликта. Будущее удаление psycopg2 требует
изменения dependency contract самого Lamb.

Lamb middleware публикует основную session как `request.lamb_db_session`, а
обе session — в `request.lamb_db_session_map`; read-only код может явно выбрать
ключ `replica`. На single-host deployment оба ключа используют тот же endpoint.

## Проверка

- архитектурные tests для imports, pin, drivers и engine limits;
- Django system check и создание sync/async SQLAlchemy engines;
- backend tests и общий `make check`;
- Docker build при доступном daemon.
