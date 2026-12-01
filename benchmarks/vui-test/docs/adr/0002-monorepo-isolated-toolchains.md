# ADR-0002: Один репозиторий с изолированными toolchains backend и frontend

## Контекст

POC Log Explorer состоит из двух существенно разных частей: Python backend
backend с адаптером VictoriaLogs и React/TypeScript frontend. Они должны
развиваться вместе как один пользовательский сценарий, но имеют разные
зависимости, lock-файлы, тестовые инструменты и циклы сборки.

## Решение

Использовать один monorepo со следующими верхнеуровневыми каталогами:

- `backend/` — самостоятельный Python/uv-проект со своим `pyproject.toml` и
  `uv.lock`;
- `frontend/` — самостоятельный npm-проект со своим `package.json` и
  `package-lock.json`, включая системные Playwright-сценарии в `frontend/e2e/`;
- корень — документация и общие Make targets.
- `deploy/` — конфигурация развёртывания и примеры файлов окружения.

Контракт между модулями — HTTP/OpenAPI, опубликованный backend. Общий пакет
Python/TypeScript, дублирующие модели контрактов и общий package manager не
создаются на этапе POC.

## Последствия

- Один change set может атомарно менять backend, frontend, E2E и документацию.
- Toolchains и lock-файлы не конфликтуют; проверки запускаются независимо.
- Playwright остаётся частью frontend toolchain и не создаёт третий root package.
- Backend не передаёт frontend детали VictoriaLogs или credentials.
- TypeScript-типы генерируются из опубликованного OpenAPI без общего package.

## Отклонённые альтернативы

- Два отдельных репозитория: добавляют синхронизацию версий и усложняют POC.
- Единый root package manager: не устраняет различия между Python и Node.
- Общий контрактный пакет с первого дня: создаёт дублирование и процесс
  публикации до появления стабильного HTTP-контракта.
