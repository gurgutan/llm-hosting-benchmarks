# Architecture Decision Records

- [ADR-0055. `_msg` как колонка таблицы сообщений](0055-message-table-message-column.md) —
  независимая колонка и совместимость прежних сохранений в REQ-61.

- [ADR-0054. Группировка по фактическим значениям полей](0054-dynamic-field-grouping.md) —
  целевой контракт REQ-60 для всех метрик, предела групп и числа отображаемых строк.

- [ADR-0053. Проверка TLS при подключении к VictoriaLogs](0053-backend-httpx-tls-verify.md) —
  REQ-58, проверка сертификата и имени сервера по умолчанию и явное отключение.

- [ADR-0052. Автоматическая активация локального входа в Compose](0052-compose-local-auth-activation.md) —
  одноразовый сервис создаёт `admin` с паролем из файла секретов при первом запуске.

- [ADR-0051: доступ к источникам и личным workspace](0051-source-workspace-access.md) —
  этап 1: пользователи/группы, уровни просмотра/редактирования, независимые
  источники, явная выдача доступа к старым записям; заменяет общий каталог
  в целевой модели ADR-0050. Локальный этап реализован.

- [ADR-0050: встроенная RBAC и административные настройки](0050-application-access-control.md) —
  полная модель назначений с этапа 1; роли и их права принадлежат VUI,
  LDAP поставляет пользователей, группы и членство; предел отзыва 5 минут.
  Локальный этап реализован. LDAP входит в этап 2.

- [ADR-0049: SDD со Spec Kit](0049-spec-kit-sdd.md) — constitution,
  единые комплекты с REQ-56, living spec и запрет новой работы в legacy-каталогах.

- [ADR-0048: opt-in измерения query path](0048-performance-measurements.md) — безопасные metrics/summary, mock и явный loopback gate.

- [ADR-0047: source-scoped singleflight](0047-source-singleflight.md) — активные операции, отдельные subscribers и cleanup до transport close.

- [ADR-0046: конечная область группировок и heavy budgets](0046-finite-aggregation-scopes.md) — REQ-53, static preflight и item errors.

- [ADR-0045: бюджет UTC-интервалов агрегации](0045-aggregation-time-bucket-budget.md) —
  единый предел fixed/auto, фактический шаг и сохранение полного диапазона.

- [ADR-0042: последовательный цикл автообновления](0042-refresh-operation-cycle.md) —
  Search, таблицы и агрегации завершаются до назначения следующего timer.

- [ADR-0043: независимые события и количество](0043-independent-page-count.md) —
  page/hits и семантическое переиспользование результатов REQ-50.

- [ADR-0044: конечная глубина offset-пагинации](0044-pagination-depth-limit.md) —
  серверный максимум offset, опубликованный предел UI и сохранённый экспорт.

- [ADR-0041: отображение версий сборок компонентов](0041-build-version-display.md) — frontend сообщает собственную версию, backend публикует свою через API.

- [ADR-0040: точное relative-окно времени с обратной совместимостью](0040-relative-time-range-window.md).

- [ADR-0039: конечный диапазон и deadline всех чтений](0039-query-range-protection.md).

- [ADR-0038: независимый лимит конкурентности агрегаций](0038-independent-aggregate-concurrency.md) —
  отдельная environment-настройка второго семафора.

- [ADR-0037: отключаемый admission control VictoriaLogs](0037-optional-victorialogs-admission-control.md) —
  явно пустые общие лимиты без общего семафора и очереди; связь с агрегатным
  семафором заменена ADR-0038.

- [ADR-0036: обновление runtime на Lamb 3.6.4](0036-lamb-3-6-4-runtime.md) —
  сохраняет psycopg/asyncpg и адаптирует VUI к новым package boundaries.

- [ADR-0035: psycopg 3 для синхронного PostgreSQL-контура](0035-psycopg3-sync-driver.md) —
  заменяет psycopg2 в management commands, сохраняя asyncpg в request path.

- [ADR-0034: ограниченный экспорт базового поиска](0034-search-results-export.md) — расширение search и браузерное скачивание CSV/JSONL.

- [ADR-0032: имя таблицы workspace для чистой установки](0032-vui-workspaces-table-name.md) —
  уточняет схему из ADR-0022 и ADR-0025.

- [ADR-0031: Granian как container ASGI runtime](0031-granian-container-runtime.md) —
  изменяет server runtime из ADR-0017.

- [ADR-0030: типизированный runtime-каталог поиска](0030-typed-search-runtime-registry.md) —
  убирает generic `app_state` из Lamb views.

- [ADR-0029: встроенный VictoriaLogs client](0029-victorialogs-client.md) —
  упрощает adapter boundary из ADR-0028.

- [ADR-0028: границы search, workspace и VictoriaLogs adapter](0028-search-workspace-adapter-boundaries.md) —
  уточняет ADR-0025 и ADR-0027.

- [ADR-0027: внутренние backend capabilities, integration tests и Lamb logging](0027-backend-module-error-logging-conventions.md) —
  уточняет ADR-0018 и ADR-0026.

- [ADR-0026: runtime-соглашения backend по образцу Chattti](0026-chattti-runtime-conventions.md) —
  уточняет ADR-0023 и ADR-0025.

- [ADR-0025: Django и Lamb как основа backend](0025-django-lamb-backend.md) —
  заменяет ADR-0001.

- [ADR-0024: единый environment-контракт VUI](0024-vui-environment-contract.md).

- [ADR-0023: контроль доступа принадлежит внешней платформе](0023-nginx-owned-basic-auth.md).

- [ADR-0022: общий каталог workspace в PostgreSQL](0022-shared-workspace-catalog.md).

- [ADR-0021: экспериментальная зона представления workspace](0021-experimental-workspace-timezone.md).

- [ADR-0020: видимость повторов группировок](0020-grouped-table-repeat-visibility.md).

- [ADR-0019: общий UI выбора упорядоченных полей](0019-ordered-field-picker.md) — принято; реализовано.

- [ADR-0018: JSON-логирование контейнеров только в stdout](0018-json-stdout-container-logging.md).
- [ADR-0017: runtime владеет topology контейнерных компонентов](0017-runtime-owned-container-topology.md).
- [ADR-0016: лимиты результата агрегации](0016-aggregation-result-limits.md).

- [ADR-0015: настройки агрегаций и переход старых перцентилей](0015-widget-feedback-and-percentile-compatibility.md).

- [ADR-0001: FastAPI и SQLModel как основа backend](0001-fastapi-sqlmodel-backend-foundation.md)
- [ADR-0002: Один репозиторий с изолированными toolchains backend и frontend](0002-monorepo-isolated-toolchains.md)
- [ADR-0003: Ограниченный runtime фиксированного экрана поиска](0003-fixed-screen-search-runtime.md)
- [ADR-0004: Расширяемый Graylog-like search workspace как следующий POC](0004-graylog-search-workspace-poc.md)
- [ADR-0005: Ограниченное контекстное автодополнение поиска](0005-bounded-search-autocomplete.md)
- [ADR-0006: Автоматические профили полей без отдельной панели](0006-automatic-field-profiles.md)

- [Явный запуск поиска и контекст результатов](0007-explicit-search-execution.md)
- [Перенос таблицы при переходе к связанному поиску](0008-message-table-transfer.md)

- [Настраиваемая агрегация](0009-configurable-aggregation.md)

- [Явное сопоставление данных графиков](0010-explicit-chart-data.md)

- [Создание виджета из канваса](0011-canvas-widget-creation.md)
- [Именованные фильтры Streams](0012-configured-stream-filters.md)

- [Нативный каталог Streams](0013-native-stream-catalog.md) — заменяет ADR-0012.

## Правила добавления

ADR фиксирует принятое существенное архитектурное, интеграционное, продуктовое
или процессное решение. Обсуждаемые варианты и исследования остаются в
`docs/drafts/` или `docs/specs/` с явным статусом и не добавляются в этот
каталог как решения.

Для нового ADR:

1. Возьмите следующий свободный номер и короткое содержательное имя файла.
2. Опишите контекст, решение, причины, последствия и способ проверки.
3. Укажите дату и статус принятия; при замене старого решения свяжите документы
   и сохраните историю прежнего ADR.
4. Добавьте ссылку на файл в этот индекс в том же изменении.

ADR пишутся на русском языке, если задача прямо не требует другого языка. В
них нельзя размещать credentials, реальные Log Events, raw queries, upstream
bodies и другие чувствительные данные.

- [ADR-0014: Источник workspace и контракт таблицы](0014-workspace-source-and-table-contract.md).

- [ADR-0033: локальная страница снимка события](0033-session-event-page.md).
