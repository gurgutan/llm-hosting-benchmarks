# Активные execution plans

> **Legacy: только продолжение существующих планов.** Агентам и разработчикам
> запрещено добавлять сюда новые требования, планы и задачи. Новая работа
> оформляется единым [SDD-комплектом](../../../specs/index.md), без второго
> execution plan. Правила — в [инструкции Spec Kit](../../spec-kit.md).

- [Производительность запросов: P0](query-performance-p0.md) — сверка отчёта
  с версией 0.1.20; самостоятельные REQ-49–55 в семи ветках.
  [Результаты](../../reports/query-performance-implementation-2026-10-01.md);
  все семь самостоятельных веток завершены; REQ-49–55 интегрированы
  в общую ветку и совместно проверены.
  REQ-53 совместно проверен и слит по запросу пользователя:
  [план и результаты](../../../.archive/docs/exec-plans/completed/req-53-budget-integration.md).
  REQ-54 совместно проверен и слит по запросу пользователя:
  [план и результаты](../../../.archive/docs/exec-plans/completed/req-54-singleflight-integration.md).
  REQ-55 совместно проверен и слит по запросу пользователя (`56158e5`):
  [план и результаты](../../../.archive/docs/exec-plans/completed/req-55-measurements-integration.md).
  Нагрузочные SLO остаются отдельной приёмкой.

- [REQ-30: общий каталог workspace](req-30-workspace-storage.md) — реализация и приёмка.


- [Исследование Search Suggestions](search-autocomplete-research.md) — отложенный
  поток; REQ-08 исключён пользователем из текущей реализации.
- [Доведение Log Explorer до MVP](mvp-delivery.md) — актуализирован после
  решения `GO with constraints` по UX POC.
- [Graylog-подобные действия над сообщением](message-permalink-actions.md) —
  заблокирован до появления и живой проверки стабильного `_event_id` на
  ingestion-этапе.
Завершённые прежние планы доступны через [исторический индекс](../completed/index.md).
Новые SDD-комплекты сохраняются в корневом `specs/` после завершения.
