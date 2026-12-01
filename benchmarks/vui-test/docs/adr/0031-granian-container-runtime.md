# ADR-0031: Granian как container ASGI runtime

- Статус: принято
- Дата: 2026-09-11

## Контекст

ADR-0017 передал команду запуска backend deployment-контуру и первоначально
использовал Uvicorn. Для согласования с runtime-подходом Chattti выбран Granian
с несколькими worker processes, управляемыми окружением, bounded connection
backlog и встроенным metrics exporter.

## Решение

`granian[uvloop]` входит в locked backend dependencies. `deploy/compose.yaml`
запускает `vui.asgi:application` через interface `asgi` на `0.0.0.0:8000`,
задаёт backlog `1024`, включает metrics и принимает число
workers из `VUI_BACKEND_WORKERS_COUNT` с default `1`. Dockerfile по-прежнему не имеет
`CMD`: runtime остаётся обязанностью deployment-контура. Uvicorn сохраняется
для локального reload-сценария `make backend-dev`.

## Причины

- Единая process model для локального и серверного контейнерного контура.
- Число workers меняется без пересборки image.
- Runtime metrics и backlog включаются явно, а не зависят от неявных defaults.
- Dev reload не смешивается с production server contract.

## Последствия

Deployment должен передавать положительное целое `VUI_BACKEND_WORKERS_COUNT` или
использовать default. API продолжает слушать внутренний порт `8000`; health и
edge routing не меняются. Granian metrics exporter использует собственный
стандартный metrics port, тогда как прикладной `/metrics` VUI сохраняется.

## Проверка

Lockfile содержит Granian. Контрактные тесты проверяют команду в
`deploy/compose.yaml`. Затем выполняются валидация Compose, проверки backend
и сборка образов.
