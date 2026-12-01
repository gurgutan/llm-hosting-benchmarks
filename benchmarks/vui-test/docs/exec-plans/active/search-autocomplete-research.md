# Исследование Search Suggestions

## Цель

Отдельно спроектировать и проверить подсказки в LogsQL input, не смешивая три
разных задачи и не блокируя Graylog UX POC:

1. локальные подсказки синтаксиса и операторов;
2. подсказки имён полей из VictoriaLogs;
3. подсказки значений выбранного поля из VictoriaLogs.

Результат этапа — принятый bounded contract, UX-прототип и оценка реализации,
а не обязательное включение всех вариантов в основной POC.

## Подтверждённые исходные факты

- `/select/logsql/field_names` принимает query/time/filter, но не имеет
  upstream `limit`; ограничение ответа только в текущем VUI не уменьшает объём
  ответа VictoriaLogs.
- `/select/logsql/field_values` принимает field и `limit`, но при переполнении
  возвращает неполное произвольное множество с нулевыми hits. Это не top-N и не
  пагинация.
- Публичного syntax-completion или parse-only API VictoriaLogs не обнаружено;
  синтаксические подсказки следует формировать локально.
- Текущий VUI уже имеет отдельный fields request, 300 ms debounce,
  cancellation и защиту от устаревшего ответа, но не имеет caret-context
  parser, value suggestions или cache.
- В read-only live-сверке Graylog 6.2.4 после безопасного шаблона `field:` была
  показана подсказка значения с количеством совпадений. Ручной вызов на пустой
  строке меню не показал. Это UX-наблюдение, а не доказательство источника,
  ranking, cache, полноты или syntax completion.

Официальные контракты:
[field names](https://docs.victoriametrics.com/victorialogs/querying/#querying-field-names),
[field values](https://docs.victoriametrics.com/victorialogs/querying/#querying-field-values),
[resource limits](https://docs.victoriametrics.com/victorialogs/querying/#resource-usage-limits).

## Вопросы, которые нужно решить до реализации

- Какой минимальный LogsQL syntax catalog нужен: keywords, boolean operators,
  pipes, functions и snippets?
- Как parser определяет контекст курсора, quotes, escapes, brackets,
  subqueries и незаконченный token?
- Что входит в cache key списка полей: Source, tenant/access scope, query,
  Time Range, prefix и policy?
- Где живёт cache, каковы TTL, LRU capacity, invalidation и поведение stale?
- Для каких полей разрешены value suggestions и какой минимальный prefix нужен
  для high-cardinality/identifier fields?
- Как явно сообщать пользователю, что ограниченный список значений неполон и
  не является top-N?
- Какие caps применяются к timeout, bytes, concurrency, cardinality и числу
  upstream operations?
- Какие query/value data запрещено хранить в persistent browser storage,
  logs и metrics?
- Как suggestion request отменяется и почему старый ответ не может заменить
  результат нового контекста?

## Рабочие гипотезы для измерения

Эти значения не являются принятыми свойствами продукта до benchmark:

- syntax suggestions формируются локально без сети;
- remote debounce — 300 ms;
- UI показывает не более 50 элементов;
- field names cache — browser-memory LRU с TTL 60 секунд;
- field values cache — browser-memory LRU с TTL 15 секунд и никогда не
  сохраняется в localStorage;
- value suggestions запускаются только после выбора поля и prefix длиной не
  менее 2 символов, а для identifier fields — не менее 4;
- запрос `display_limit + 1` используется только для признака неполноты, а не
  для top-N ranking.

## План исследования

### 1. Зафиксировать фактический VictoriaLogs contract

- [ ] Определить версию VictoriaLogs в demo contour.
- [ ] Live-smoke `field_names`, `field_values`, `filter`, `ignore_pipes`,
  timeout и cancellation на разрешённых данных.
- [ ] Измерить response bytes и latency на low/high-cardinality fields.

### 2. Спроектировать синтаксический provider

- [x] Зафиксировать минимальный catalog keywords/pipes/functions.
- [x] Сделать маленький caret-context scanner без полного LogsQL parser.
- [x] Покрыть таблицей случаев quotes, escapes, pipes, field/value и invalid
  input; выбор подсказки изменяет только текущий token.

### 3. Спроектировать remote providers и cache

- [x] Разделить typed requests для field names и field values.
- [x] Принять cache key, TTL, LRU capacity, invalidation и tenant isolation.
- [x] Принять debounce, cancellation, stale-response и concurrency policy.
- [x] Принять allow/deny policy для value suggestions и безопасное quoting.

### 4. Провести UX/performance spike

- [x] Проверить цепочку syntax → field → value на одинаковых сценариях.
- [ ] Проверить cache hit, cold request, burst input, смену Source/query/time и
  ошибку upstream.
- [ ] Сравнить точечный `field_values` с `/facets` только если измерения
  показывают необходимость.

### 5. Принять решение

- [ ] Опубликовать report с `go / go with constraints / no-go` отдельно для
  syntax, fields и values.
- [x] Зафиксировать API/state contracts и caps; измеренная оценка остаётся
  незавершённой.
- [x] Определить минимальный slice, который войдёт в Graylog UX POC.

### 6. Уточнить interaction по результатам UX-сверки

- [x] При открытом списке Enter принимает активную подсказку; без списка Enter
  выполняет поиск, Shift+Enter сохраняет перенос строки.
- [x] Уплотнить строки списка без разделительных линий, сохранив читаемые
  hover/focus состояния.
- [x] Показывать справа тип поля из локального `FieldProfile`; для поля без
  наблюдаемой или заданной атрибуции честно показывать `unknown`.
- [x] Покрыть Enter, fallback поиска, type-label и геометрию списка unit/E2E
  проверками.

### 7. Стабилизировать закрытие списка и выбор мышью

- [x] Ввести явное transient-состояние закрытого списка, отменяющее активный
  remote request и скрывающее также локальные подсказки.
- [x] Закрывать список при уходе фокуса и после принятия варианта; следующая
  осознанная работа с input должна снова разрешать подсказки.
- [x] На `mousedown` элемента списка только сохранять фокус input, а вариант
  применять по завершённому `click`.
- [x] Покрыть Playwright сценариями клик вне списка и отсутствие повторного
  открытия после mouse-selection значения.

## Критерии выхода

- локальные syntax suggestions имеют p95 менее 50 ms;
- cached field suggestions имеют p95 менее 50 ms, cold latency измерена и
  имеет принятый budget;
- один burst ввода создаёт не более одного завершившегося upstream request;
- смена query/Source/time/access scope не показывает старые данные;
- ограниченный field-values response явно помечается как неполный;
- специальное значение вставляется с корректным quoting/escaping;
- query и suggested values отсутствуют в logs, metrics и persistent storage;
- решение не основано на предположении, что field names и values имеют
  одинаковую стоимость или семантику.

## Связь с основным POC

Этот plan не является gate для
[Graylog-like Search Workspace POC](../../../.archive/docs/exec-plans/completed/graylog-search-workspace-poc.md). Ленивый
каталог полей, нужный для `FieldProfile` и таблицы, остаётся частью workspace;
контекстное autocomplete input подключается только после отдельного решения.

## Журнал

- 2026-09-04 — работа выделена в отдельный поток по решению владельца задачи.
- 2026-09-04 — документально подтверждена несимметричность `field_names` и
  `field_values`; cache и value UX оставлены гипотезами до измерений.
- 2026-09-04 — live Graylog подтвердил UX value suggestion с hit count; детали
  реализации и стоимость намеренно не выведены из одного наблюдения.
- 2026-09-04 — реализован bounded POC slice: local syntax catalog, remote field
  и value providers, memory-only LRU, cancellation, stale protection и явная
  маркировка неполной выдачи. Контракт принят в
  [ADR-0005](../../adr/0005-bounded-search-autocomplete.md), но live VictoriaLogs
  benchmark и итоговый go/no-go report остаются открытыми.
- 2026-09-04 — по UX-сверке Enter принимает открытую подсказку, список уплотнён,
  а справа выводится локальный тип поля или `unknown`. Playwright подтвердил
  полный набор из 25 сценариев.
- 2026-09-04 — dropdown получил явное состояние закрытия: blur и принятие
  варианта отменяют remote request и скрывают список до следующего действия в
  input; mouse-selection перенесён с `mousedown` на `click`. Новый точечный
  сценарий и полный Playwright-набор из 26 сценариев прошли.
