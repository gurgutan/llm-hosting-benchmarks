---
status: accepted
date: 2026-09-11
amends: ADR-0025, ADR-0027
amended-by: ADR-0029
---

# ADR-0028: границы search, workspace и VictoriaLogs adapter

## Контекст

`search`, `victorialogs` и `workspaces` были зарегистрированы как соседние
Django apps, хотя только search и workspace имеют самостоятельные HTTP
capabilities. Search импортировал vendor contracts/errors, а VictoriaLogs
adapter одновременно импортировал stream types search. Health и metrics также
находились в search views, создавая зависимость search от workspace readiness.

## Решение

- Оставить прикладные Django modules `modules.search` и `modules.workspace`.
  Публичный collection URL сохраняется как `/api/v1/workspaces`.
- Разместить конкретный transport в
  `modules/search/victorialogs`; не регистрировать его как Django app.
- Хранить backend-neutral query/result contracts в `modules/search/source.py`.
  Search application не импортирует vendor adapter package; composition root
  создаёт adapter и передаёт его search service.
- Хранить validation и normalized source errors в `modules/search/errors.py`.
  VictoriaLogs parser и transport поднимают source errors, compiler и selection
  — validation errors; общий базовый тип сохраняет Lamb envelope.
- Перенести health и metrics views/routes в `modules.core`. Проверка БД
  использует общий mapped model и request-scoped Lamb session.
- Разделить persisted workspace configuration (`workspace/contracts.py`) и
  HTTP request/response DTO (`workspace/schemas.py`).

## Причины

Django app соответствует прикладной capability, а не имени внешней технологии.
Зависимости направлены от конкретного adapter к стабильному search port, поэтому
замена источника не требует изменения application service. Singular package
`workspace` совпадает с названием предметной области, тогда как plural остаётся
в REST collection.

## Последствия

Python imports `modules.workspaces` и `modules.victorialogs` удалены. Это
внутреннее изменение import paths без изменения HTTP API, JSON workspace
contract или PostgreSQL schema. Health/metrics URL также сохраняются.

## Проверка

- Architecture tests проверяют Django apps, направленность imports и владельца
  runtime routes.
- Search, adapter, workspace contract/API и readiness tests.
- `make check` и Django system check.
