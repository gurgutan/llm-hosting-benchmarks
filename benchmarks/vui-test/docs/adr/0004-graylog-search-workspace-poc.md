# ADR-0004: Расширяемый Graylog-like search workspace как следующий POC

## Статус

Принято и уточнено live-сверкой 4 сентября 2026 года.
Часть о локальном сохранении и отложенном auth/PostgreSQL заменена
[ADR-0022](0022-shared-workspace-catalog.md) и
[REQ-30](../specs/req-30-workspace-storage.md). Текущий Save/Load использует
общий серверный каталог с внешним контролем доступа; localStorage остаётся источником явного
импорта. Ниже сохранён контекст и выбор исходного POC, а не инструкция запуска.

## Контекст

ADR-0003 зафиксировал ограниченный fixed-screen runtime и помог доказать, что
базовый поиск, гистограмма, таблица, context и URL-state работают поверх
VictoriaLogs. После этого пользователь уточнил промежуточную цель: сейчас
нужно не строить infra-MVP, а продемонстрировать, что UX, сопоставимый с
Graylog Search, вообще реализуем как расширяемый workspace.

Ключевые обязательные возможности этого этапа:

- гибкое атрибутирование и типизация полей;
- пользовательские виджеты с агрегаторами, гистограммами и графиками;
- быстрое построение развернутой таблицы;
- локальное сохранение настроенного окна поиска;
- add/edit/delete/duplicate/drag/resize для панелей.

Автоподсказки по синтаксису, полям и значениям вынесены в отдельное
исследование, потому что их UX и cost model ещё не приняты.

## Решение

- Следующий этап POC строится вокруг typed immutable моделей
  `SearchWorkspace`, `FieldProfile`, `WidgetSpec` и `WidgetLayout`, а не вокруг
  одного фиксированного экрана.
- Workspace хранит общий `query`, `time range`, `refresh policy` и набор
  `field_profiles`. Каждый виджет добавляет только свой локальный фильтр и
  параметры агрегации.
- Data execution и visualization регистрируются отдельно. `WidgetKind`
  различает aggregation result и message table, а `VisualizationKind` —
  single number, data table, bar, line и area. Новый renderer aggregation
  result не должен требовать нового executor или переписывания экрана.
- Scalar metric, grouped aggregation table, message-count histogram и
  line/area time series являются presets общей пары `AggregationSpec` и
  `VisualizationSpec`; Message Table создаёт отдельный event-table spec.
- Исполнение виджетов независимо и ограничено общим budget: таблица и
  агрегации могут загружаться параллельно, но отказ одного виджета не должен
  ронять весь workspace.
- Layout поддерживает `add`, `edit`, `delete`, `duplicate`, `drag` и `resize`.
- Сохранение настроенного workspace выполняется только локально в браузере в
  versioned schema. Server-side persistence, share links и multi-user state не
  входят в этот POC.
- `FieldProfile` разделяет наблюдаемый тип и локальную семантику использования,
  но не меняет ingestion или VictoriaLogs schema. Поддержанные агрегаторы
  ограничиваются типом и проверенным query compilation.
- Контекстные подсказки синтаксиса, полей и значений не входят в gate этого
  POC; для них принят отдельный план исследования.
- ADR-0003 не отменяется для уже реализованного fixed-screen prototype, но его
  ограничение на отсутствие произвольных widgets заменяется этим решением для
  нового этапа.

## Почему это решение

- Оно отвечает на главный продуктовый вопрос раньше infra-расширения: можно ли
  вообще собрать удобный Graylog-like UX без возврата к Graylog.
- Immutable contracts и раздельные registries снижают риск хаотичного UI-state,
  когда каждый внешний вид добавляет особый query path и логику в корневой
  компонент.
- Local persistence достаточно для демонстрации и не заставляет раньше времени
  выбирать PostgreSQL schema, auth model и share semantics.

## Последствия

- POC становится шире fixed-screen прототипа по UX, но по инфраструктуре
  остаётся существенно уже, чем полноценный MVP.
- Появляются отдельные domain seams между `workspace state`, aggregation data,
  visualization rendering и `search execution`, что упрощает добавление новых
  способов отображения и изоляцию сбоев.
- Field typing нельзя полностью делегировать VictoriaLogs: нужна локальная
  модель атрибутирования, потому что API не возвращает типы полей, а значения
  логов представлены строками.
- Основной технический риск смещается в bounded widget fan-out и консистентность
  локального state, а не в auth/CRUD/runtime operations.

## Доказательство расширяемости

Чтобы добавить новую визуализацию aggregation result после этого решения,
должно хватать трёх шагов:

1. добавить variant в `VisualizationSpec`;
2. зарегистрировать editor/renderer для существующего aggregation result;
3. покрыть widget-level acceptance сценарий.

Новый data executor добавляется только для действительно новой формы данных,
а не для смены bar на line или data table. Если смена представления требует
менять корневой экран или backend query path, реализация нарушает это ADR.

## Отклонённые варианты

- Оставить только fixed-screen prototype. Отклонено, потому что он не отвечает
  на вопрос о расширяемом Graylog-like UX.
- Сначала идти в auth/PostgreSQL/Saved Views MVP. Отклонено, потому что это
  легко создаёт технически богатый, но UX-слабый продукт.
- Сразу строить универсальную dashboard-платформу. Отклонено, потому что это
  слишком широкий scope для проверки текущей гипотезы.

## Нецели

- universal BI или cross-source dashboard builder;
- server-side persistence;
- роли, доступы и многоисточниковый control plane;
- контекстный autocomplete и query assistant;
- ingestion pipeline, parsing rules и storage layer.
