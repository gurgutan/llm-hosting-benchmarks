---
status: accepted
date: 2026-09-11
amends: ADR-0018, ADR-0026
amended-by: ADR-0028
---

# ADR-0027: внутренние backend capabilities, integration tests и Lamb logging

## Контекст

После перехода на структуру Chattti проверки живого runtime были оформлены как
Django management commands, aggregation — как отдельный Django app без routes,
а VictoriaLogs errors и Loguru требовали собственных адаптеров поверх Lamb.
Эти границы не отражали назначение кода и дублировали runtime-механизмы.

## Решение

- Management commands оставлять только для эксплуатационных операций. Проверки
  живого API и изолированного VictoriaLogs хранить как явно включаемые тесты в
  `backend/tests/integration`.
- Aggregation считать внутренней capability search и хранить в
  `modules/search/aggregation`, не регистрируя отдельный Django app.
- Нормализованные source errors наследовать от `lamb.exc.ApiError` и отдавать
  напрямую через Lamb middleware. Их окончательное размещение уточнено
  ADR-0028; отдельный translator в views не нужен.
- Использовать стандартный `logging`, `RequestJsonFormatter`/`MultilineFormatter`
  и `inject_logging_factory` Lamb по схеме Chattti. Отдельные Loguru sinks и
  собственные JSON formatters не использовать.

## Причины

Структура показывает владельца поведения, pytest управляет проверками, а Lamb
остаётся единственным владельцем API errors и logging context. Это уменьшает
число runtime-адаптеров и расхождение с референсным backend.

## Последствия

Live tests пропускаются без соответствующих `VUI_*_TEST_URL`. `make live-smoke`
явно передаёт URL запущенного API. Backend console handler повторяет Chattti и
использует стандартный stream `logging.StreamHandler`; Nginx access/error output
остаётся определён ADR-0018.

## Проверка

- Architecture tests запрещают прежний aggregation app и smoke management
  commands.
- Contract tests проверяют прямую Lamb-сериализацию VictoriaLogs errors.
- Logging tests проверяют Lamb formatter, structured extras и отсутствие
  файловых sinks.
- `make check`, Django system check и collection integration tests.
