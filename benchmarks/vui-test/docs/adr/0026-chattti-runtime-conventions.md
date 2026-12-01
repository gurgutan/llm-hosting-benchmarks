---
status: accepted
date: 2026-09-11
amends: ADR-0023, ADR-0025
amended-by: ADR-0027
---

# ADR-0026: runtime-соглашения backend по образцу Chattti

## Контекст

Первый перенос на Django и Lamb сохранил несколько соглашений прежнего
проекта: `src`-layout, standalone scripts, Pydantic settings object,
собственный error envelope и вручную собранные ASGI middleware. Это расходится
с выбранным образцом `chattti-api`, где importable packages находятся в корне,
служебные операции являются Django management commands, environment читается
в `settings.py`, а HTTP middleware объявляются Django.

## Решение

- Считать `backend/` import root и располагать `vui`, `modules` и `migrations`
  непосредственно в нём.
- Размещать служебные операции в `management/commands` соответствующих
  modules; правило о smoke-сценариях заменено ADR-0027.
- Читать runtime environment через `dpath_value(os.environ, ...)` и Lamb
  transformers/validators в `vui/settings.py`; не использовать
  `pydantic-settings` и автоматическую загрузку `.env` приложением.
- Перечислять прикладные HTTP middleware в `MIDDLEWARE` и реализовывать их
  через `LambMiddlewareMixin`. Не собирать дополнительный HTTP stack в
  `asgi.py`.
- Удалить `SameOriginMutationMiddleware`: внешний control plane отвечает за
  периметр, а отдельное browser-origin правило не входит в контракт VUI.
- Использовать стандартный ответ `LambRestApiJsonMiddleware` с полями
  `error_code`, `error_message`, `error_details`. Особые числовые коды и
  исключения принадлежат `errors.py` соответствующего модуля.
- Хранить OpenAPI как самостоятельный артефакт документации. Backend не
  содержит runtime-экспортёр; `make openapi` только строит frontend declarations
  из зафиксированной схемы.

## Причины

Так структура, startup, middleware chain, команды и ошибки следуют одному
понятному соглашению с референсным backend. Исчезают лишние уровни загрузки
конфигурации и дублирование поведения Lamb.

## Последствия

Environment должен быть передан процессу или Compose до импорта Django
settings. Невалидное тело получает стандартный Lamb status 400. Runtime больше
не обещает отдельную same-origin проверку или специальный ASGI watcher
disconnect. Версия документной OpenAPI-схемы обновляется Bump My Version, а
содержимое меняется как документируемый API-контракт.

## Проверка

- Architecture tests проверяют root layout, отсутствие `scripts` и состав
  `MIDDLEWARE`.
- Contract tests проверяют стандартную форму ошибок Lamb.
- `manage.py help` показывает migration-команды.
- `make check`, Django system check и Compose config проверяют runtime.
