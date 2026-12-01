---
status: accepted
date: 2026-09-11
amends: ADR-0028
---

# ADR-0029: встроенный VictoriaLogs client

## Контекст

VUI создаётся исключительно для VictoriaLogs, и других backend-источников по
продуктовому контракту не будет. Generic `search/adapters/victorialogs` и
отдельный neutral `source.py` создавали расширяемость без требования.

## Решение

- Хранить единственный HTTP client в `modules/search/victorialogs/client.py` и
  называть класс `VictoriaLogsClient`.
- Не использовать промежуточный `adapters` package.
- Хранить query/result types вместе с остальными search contracts в
  `modules/search/contracts.py`.
- Сохранять узкие Protocol в search service только для unit-test подмены
  VictoriaLogs client.
- Transport/parser errors называть `VictoriaLogsError` и хранить рядом с
  client. Search validation errors остаются в `modules/search/errors.py`.

## Причины

Структура показывает реальный продукт, сокращает import paths и не обещает
заменяемость источника. Test seams сохраняются без отдельной production
абстракции.

## Последствия

Изменяются только внутренние Python imports и имена `Adapter` → `Client`.
HTTP API, settings источника, workspace document, PostgreSQL и migrations не
меняются.

## Проверка

- Architecture test запрещает `search/adapters` и `search/source.py`.
- Client, search, aggregation и API tests используют новые imports.
- `make check` и Django system check.
