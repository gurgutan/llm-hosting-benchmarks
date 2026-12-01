# REQ-08. Контекстное автодополнение поиска

## Статус

Реализованный ограниченный slice POC от 4 сентября 2026 года. Live performance
validation остаётся в [активном плане исследования](../exec-plans/active/search-autocomplete-research.md).

## Пользовательское поведение

1. При вводе части имени поля показывается до 50 полей из текущего query/time
   scope.
2. После `field:` и достаточного prefix показываются до 50 значений поля с
   количеством hits. Список явно обозначен как потенциально неполный.
3. Для логических операторов и pipe-операторов подсказки локальны.
4. Arrow Up/Down меняют активный вариант. При открытом списке Tab, Enter или
   мышь применяют его; без списка Enter выполняет поиск.
5. Применение изменяет только token под курсором. Значение корректно заключается
   в кавычки и экранируется, когда это необходимо.
6. Справа от имени поля показывается type-label из локального `FieldProfile`:
   `string`, `long`, `double`, `duration_ms`, `boolean`, `timestamp` или
   `object`. До появления локальной атрибуции используется `unknown`, поскольку
   `field_names` не содержит тип.
7. Клик вне input закрывает dropdown. Выбор мышью применяется один раз после
   полного клика и также закрывает список; cached response не открывает его
   повторно до следующего действия пользователя в input.

## HTTP-контракт

`POST /api/v1/search/field-values` принимает:

```json
{
  "query": "level:*",
  "time_range": { "kind": "relative", "seconds": 3600 },
  "field": "level",
  "limit": 50
}
```

Ответ повторяет `request_id`, `source_id` и разрешённый time range, затем
передаёт `values` вида `{ "value": "INFO", "hits": 7 }` и `truncated`.
`truncated=true` означает, что был получен как минимум ещё один элемент; это не
означает сортировку, полноту или top-N.

Source credentials остаются внутри VictoriaLogs client. Backend валидирует имя
поля, limit от 1 до 50 и передаёт в upstream `limit + 1` только для detection
truncation.

## Границы и безопасность

- Remote requests дебаунсятся на 300 ms, отменяются при смене контекста и не
  могут заменить более новый результат.
- Закрытие dropdown отменяет активный remote request и скрывает локальные
  варианты тем же состоянием, не меняя текст query.
- Browser cache — только session memory: fields 64/60 s, values 128/15 s.
- Query и value payload не сохраняются в `localStorage`, логах или метриках.
- Scanner поддерживает только текущий token и не обещает recovery для полного
  LogsQL grammar, вложенных подзапросов или всех некорректных выражений.

## Проверка

- backend contract tests покрывают VictoriaLogs parsing, service truncation и
  HTTP endpoint;
- frontend check покрывает типовой contract;
- Playwright сценарии покрывают Enter и fallback поиска, переход field → value,
  type-label, компактную строку, замену текущего token, клик вне input и
  стабильное закрытие после mouse-selection.

## Связанные документы

- [ADR-0005](../adr/0005-bounded-search-autocomplete.md)
- [Исследование Search Suggestions](../exec-plans/active/search-autocomplete-research.md)
