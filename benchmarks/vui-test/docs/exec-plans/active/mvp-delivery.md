# Доведение Log Explorer до MVP

## Статус

Актуализирован 4 сентября 2026 года после решения `GO with constraints` по
[Graylog-like Search Workspace POC](../../../.archive/docs/exec-plans/completed/graylog-search-workspace-poc.md).
Это следующий продуктовый этап; реализация начинается после принятия решений
шага 0 и назначения владельцев внешних зависимостей.

Уточнение пользователя от 8 сентября 2026 года: серверное хранение рабочих
пространств отложено до явного подтверждения корректности PoC и разрешения
начать этот этап. [Проект требования](../../drafts/server-workspace-storage-2026-09-08.md)
содержит прежнее предложение личных сохранений. 10 сентября согласован
[REQ-30](../../specs/req-30-workspace-storage.md): общий каталог в PostgreSQL
с внешним контролем доступа, без ролей и владельцев. Для этого этапа личные сохранения
и полноценная Identity не требуются. Фиксация требования не является
разрешением начинать весь MVP или объявлением приёмки PoC. Отдельным запросом
пользователя начата реализация REQ-30: текущий runtime содержит общий каталог,
PostgreSQL и нумерованные Lamb migrations по
[ADR-0022](../../adr/0022-shared-workspace-catalog.md).
Это не закрывает этапы session auth, ролей, Source CRUD, share и полной приёмки
ниже; результаты проверок фиксируются в отдельном плане REQ-30.

## Цель

Довести проверенный ограниченный прототип до внутреннего многопользовательского
MVP, который безопасно работает с direct/vmauth Sources, сохраняет только
управляющие данные и состояние расследования, разворачивается минимум в двух
backend instances и проходит продуктовую, security, migration, load и browser
приёмку.

План не считает наличие auth, PostgreSQL и CRUD достаточным продуктовым
результатом. MVP должен доказуемо сокращать путь расследования логов; иначе
фиксируется `no-go`, а более узкий технический пилот оформляется отдельно.

## Исходное состояние и доказательства

- Graylog-like POC подтвердил расширяемый workspace, Field Profiles, typed
  aggregation widgets, message table, canvas и versioned local Saved Views.
- Перед интеграцией прошли `make check`: 44 backend tests, 44 frontend tests и
  10 Playwright-сценариев; два live aggregation scenarios получили `ready`.
- Оба Docker image собраны; backend healthcheck и живой smoke для
  query/hits/fields/context прошли через локальный reverse proxy.
- Исходный runtime на момент составления этого плана использовал один direct Source из environment, один backend
  instance и не содержал PostgreSQL, auth, Source CRUD, server Saved Views или
  авторизованных share links.
- Открытые продуктовые проверки прототипа: fixture обезличенных логов
  PostgreSQL, согласованный конкурентный p95 benchmark и сравнительный
  сценарий с текущим инструментом.

## Границы MVP

### Входит

- session-based auth и роли Admin/Operator;
- PostgreSQL, async SQLAlchemy/Lamb sessions и нумерованные migrations;
- управление direct/vmauth Sources, test connection и выбор Source;
- безопасное хранение или внешняя ссылка на Source credentials;
- Saved Views и авторизованные share links с expiry/revoke;
- ограниченный autocomplete имён и значений полей после отдельного принятия
  контракта cache/cost/privacy;
- несколько stateless backend instances с общей PostgreSQL;
- целевой Docker-контур, migration job, readiness, metrics и безопасные logs.

### Принятый продуктовый scope

Расширяемый search workspace из POC становится основой MVP: Field Profiles,
aggregation widgets, message table и Saved Views сохраняются. Include/exclude
по значению добавляется как короткое действие над общим query. Search
Suggestions остаются отдельным workstream и входят в MVP только после принятия
его адаптации к многопользовательскому доступу. Bounded POC-контракт уже
принят в [ADR-0005](../../adr/0005-bounded-search-autocomplete.md); live benchmark
и итоговая оценка остаются открытыми.

### Не входит

- хранение, индексирование или ingestion Log Events;
- расширение принятого POC до универсальной dashboard-платформы, severity
  compiler и extraction rules;
- анонимные публичные ссылки;
- Redis, cache и распределённый admission control до отдельного ADR,
  обоснованного измерениями;
- полная интерпретация или переписывание произвольного LogsQL;
- per-user/per-Source grants, если до реализации явно принимается модель
  «все Operators видят все enabled Sources».

## Решения, обязательные до реализации

До первого функционального slice нужно синхронизировать спецификацию и принять
короткие ADR. Черновик требования не считается принятым решением.

1. **Продуктовая граница.** Подтвердить, что принятый POC workspace и короткие
   include/exclude actions составляют обязательный discovery slice; новые
   widget families не добавлять до пользовательского доказательства.
2. **Source visibility.** Принять общую видимость всех enabled Sources для
   Operators либо добавить grants и расширить модель/API/приёмку.
3. **Source secrets.** Выбрать ciphertext с ключом вне БД или external secret
   reference; зафиксировать rotation, backup/restore и отказоустойчивость.
4. **Identity и sessions.** Зафиксировать password hashing, cookie/CSRF,
   idle/absolute lifetime, revocation и bootstrap первого Admin.
5. **Share contract.** Зафиксировать visibility, expiry, revoke, token hash и
   запрет включать Log Events в сохраняемое состояние.
6. **Целевой runtime contract.** Зафиксировать TLS ingress, migration
   ownership, способ передачи secrets и минимум два backend replicas.
   Конкретный orchestrator выбирается на этапе 7.
7. **Каноническая спецификация.** Опубликовать согласованную редакцию как
   `docs/specs/log-explorer-mvp.md`, создать `docs/specs/index.md` и ссылку из
   `docs/index.md`; расширить приёмку user management, autocomplete, secret
   strategy, share expiry/revoke и vmauth contract.

Baseline assumption плана: Redis не входит в MVP до отдельного ADR с измеренным
обоснованием. Это предположение нужно подтвердить или изменить на шаге 0.

## Модули и seams

| Вызывающий модуль | Глубокий модуль | Публичный seam | Что скрыто за seam |
|---|---|---|---|
| HTTP transport | `Identity` | login, logout, current actor, password change, session revoke | password hashing, cookie token hash, CSRF и session lifetime |
| HTTP transport | `SourceCatalog` | list/get/create/update/disable/test | authorization, public models, secret binding, SSRF policy и connection type |
| `Search` | `SourceResolver` | resolve enabled Source for actor | PostgreSQL metadata, secret provider и versioned client registry lookup |
| `SourceResolver` | `SourceClientRegistry` | acquire/release client by Source/version | process-local pool reuse, bounded registry, rotation, disable и shutdown |
| HTTP transport | `SavedViews` | create/list/get/update/delete/share/revoke | versioned Query State, ownership, visibility, expiry и token hash |
| Frontend | `/api/v1` OpenAPI | auth, Sources, search, Saved Views и share contracts | backend internals, credentials и persistence models |
| Runtime | migration/deployment contract | migrate, start, ready, drain | schema version, DB pool, multi-instance lifecycle и secret injection |

Table, input/update и public models разделяются. HTTP routes зависят от
application interfaces, а не от SQLAlchemy tables, crypto implementation или
VictoriaLogs URL. Search Snapshot и Log Events не записываются в PostgreSQL.

## Зависимости этапов

```text
MVP contract + внешняя проверка прототипа
                  |
                  v
    PostgreSQL/Lamb DB foundation
           +------+------+
           |             |
           v             v
   Identity/sessions  Sources/security
           +------v------+
                  |
                  v
   Saved Views/share + MVP frontend shell
                  |
                  v
   Принятый discovery slice + multi-instance contour
                  |
                  v
     Load/security/product acceptance
```

## Оценка поставки

Это предварительная оценка до решений шага 0, а не календарное обязательство.
При составе один backend-разработчик, один frontend-разработчик и доступные по
запросу DevOps/security ожидаемый критический путь — 3–5 рабочих недель:

| Волна | Этапы | Оценка |
|---|---|---:|
| Scope и evidence | 0–1 | 2–4 рабочих дня при готовых данных и пользователях |
| Control plane | 2–4 | 7–12 рабочих дней, Identity и Sources частично параллельны |
| Product state и UI | 5–6 | 4–6 рабочих дней с переиспользованием POC workspace |
| Runtime и приёмка | 7–8 | 3–5 рабочих дней после стабилизации contracts |

Ориентир 7 сентября 2026 года из протокола достижим только как демонстрация уже
готового ограниченного прототипа и фиксация MVP contract. Называть к этой дате
полный объём этапов 0–8 готовым MVP без сокращения scope или доказательств
необоснованно. Оценка пересматривается после шага 0 и появления владельцев
внешних зависимостей.

## План

### 0. Зафиксировать MVP contract

- [ ] Согласовать продуктовую границу и минимальный discovery slice.
- [ ] Опубликовать `docs/specs/log-explorer-mvp.md`, создать индекс
  `docs/specs/index.md` и подключить его из `docs/index.md`.
- [ ] Создать `docs/reports/mvp-traceability.md` и добавить его в
  `docs/reports/index.md`.
- [ ] Принять ADR по Identity/sessions, Source secrets/visibility, Saved
  Views/share и deployment/migrations.
- [ ] Зафиксировать API compatibility policy и migration policy.
- [ ] Создать или актуализировать PRODUCT_SENSE, SECURITY, RELIABILITY,
  FRONTEND и DESIGN как нормативные карты соответствующих workstreams.

Критерий выхода: нет открытых решений, меняющих schema, authorization model,
публичный API или состав продуктовой приёмки.

### 1. Закрыть внешние критерии прототипа

- [ ] Получить допустимый к использованию fixture обезличенных логов
  PostgreSQL; сохранить только схему полей и synthetic/обезличенные contract
  fixtures.
- [ ] Зафиксировать одинаковые application, NGINX и PostgreSQL сценарии для
  текущего инструмента и VUI.
- [ ] Провести baseline benchmark: 20 активных пользователей, success rate,
  p50/p95/p99, backend overhead, end-to-end latency и peak RSS.
- [ ] Провести наблюдаемое пользовательское сравнение: время, число действий,
  ручной LogsQL, ошибки и субъективные затруднения.

Критерий выхода: отчёты опубликованы в `docs/reports/`, а результаты либо
подтверждают MVP scope, либо возвращают план на шаг 0.

### 2. Создать persistent control plane

- [x] Добавить PostgreSQL, SQLAlchemy/Lamb sessions, нумерованные migrations и
  настройки DB pool для общего каталога workspace.
- [ ] Создать миграции для `users`, `sessions`, `sources`, `source_secrets`,
  `saved_views` и `share_links` согласно принятой спецификации.
- [ ] Добавить repository interfaces и транзакционные application services,
  не протаскивая table models в HTTP contract.
- [ ] Проверить bootstrap пустой БД, upgrade с предыдущей схемы и rollback
  rehearsal; `metadata.create_all()` не использовать как runtime bootstrap.

Критерий выхода: migration job воспроизводимо разворачивает пустую БД и
обновляет сохранённую предыдущую schema fixture; Log Events в schema нет.

### 3. Реализовать Identity и authorization

- [ ] Добавить idempotent bootstrap первого Admin без default password.
- [ ] Реализовать login, logout, current actor, смену пароля и управление
  пользователями в пределах принятого role contract.
- [ ] Хранить состояние временного пароля; до обязательной смены разрешать
  пользователю только session/logout/password endpoints.
- [ ] Хранить только hash случайного session token; включить `HttpOnly`,
  `Secure`, `SameSite=Lax`, CSRF, idle/absolute expiry и revocation.
- [ ] Защитить search/context/fields и новые endpoints единым actor dependency;
  проверить отрицательные Admin/Operator сценарии.

Критерий выхода: security integration/E2E tests доказывают bootstrap,
forced-password flow, lifecycle сессии, CSRF, отзыв при
logout/deactivation/password change и role boundaries.

### 4. Реализовать Sources и source-aware Search

- [ ] Добавить Admin CRUD, enable/disable и test connection для direct/vmauth.
- [ ] Публиковать безопасные health status/timestamps; проверить stale,
  unavailable и disabled Source без утечки URL, headers или response body.
- [ ] Валидировать URL по scheme и allowlist host/network; запретить redirects,
  очистить errors и исключить credentials из public models/logs/metrics.
- [ ] Подключить выбранный secret provider и покрыть rotation/failure paths.
- [ ] Передавать `source_id` через search/context/fields; разрешать только
  enabled и доступный actor Source.
- [ ] Реализовать bounded process-local `SourceClientRegistry`: переиспользовать
  pool по Source/version, закрывать его при disable/rotation/shutdown и не
  создавать HTTP client на каждый request.
- [ ] Сохранить bounded queue, body, timeout и cancellation для каждого
  Source/process; добавить direct/vmauth contract tests.

Критерий выхода: Admin управляет Sources, Operator видит только безопасное
представление, а direct/vmauth search проходит contract и integration tests.

### 5. Реализовать server Saved Views и share links

- [ ] Перенести versioned `SearchWorkspace` из local storage в Saved View CRUD
  с owner, visibility и Source без Search Snapshot или Log Events; сохранить
  reader-side schema migration и local import/export.
- [ ] Добавить авторизованные share links с token hash, expiry и revoke.
- [ ] Реализовать include/exclude по полю как безопасное изменение общего query;
  facets/top-N и статистика остаются существующими typed widgets.
- [ ] Подключить результат отдельного
  [исследования Search Suggestions](search-autocomplete-research.md): только
  после принятия caps реализовать syntax/field/value suggestions с debounce и
  cancellation; обычный search сохраняет максимум два upstream calls.

Критерий выхода: state восстанавливается после нового login/session, revoked и
expired links не работают, credentials и Log Events никогда не сохраняются.
Operator кликом включает/исключает значение, получает bounded
facets/top-N/statistic и видит предсказуемо изменённый LogsQL, если discovery
slice принят на шаге 0.

### 6. Превратить POC workspace в MVP frontend shell

- [ ] Добавить login/forced-password flow и корректное session-expired state.
- [ ] Добавить Source selector, Admin Users/Sources screens и test connection.
- [ ] Добавить Saved View list/editor и безопасное создание/отзыв share link.
- [ ] Сохранить registries и typed specs POC; заменить local-only persistence
  server repository без специальных ветвей для NGINX/PostgreSQL schemas.
- [ ] Добавить collision-aware packing, mobile layout и UX-polish по результатам
  наблюдаемой проверки; не расширять POC до universal dashboard builder.
- [ ] Покрыть keyboard, responsive, loading/empty/partial/error и role-specific
  paths unit- и Playwright-тестами.

Критерий выхода: Operator выполняет полный сценарий расследования без доступа к
Admin actions или credentials; Admin управляет users/Sources из UI.

### 7. Подготовить целевой runtime

- [ ] Выбрать и документировать production orchestrator и TLS ingress по
  принятому runtime contract; локальный development contour оставить Compose.
- [ ] Добавить PostgreSQL service для локального contour и отдельный idempotent
  migration job; в целевом окружении использовать управляемую/выделенную БД.
- [ ] Проверить минимум два backend instances с общей БД и без sticky sessions.
- [ ] Настроить TLS termination, network egress к разрешённым Sources, secrets
  вне image/Git и backup/restore управляющих данных.
- [ ] Подтвердить upstream `maxQueryDuration`, `maxQueryTimeRange` и
  `maxConcurrentRequests` для direct/vmauth как последнюю линию защиты.
- [ ] Расширить readiness DB/control-plane проверкой. Actor identifier допустим
  только в защищённых structured audit logs; Prometheus labels не содержат
  identity, query или event data, а Source label имеет bounded policy.
- [ ] Провести graceful drain, DB/source outage и migration failure rehearsal.

Критерий выхода: новый instance безопасно стартует после migration, два
instances обслуживают одну сессию, а отказ одного не повреждает состояние.

### 8. Провести формальную MVP-приёмку

- [ ] Выполнить Ruff, ty, pytest, TypeScript, Vitest, Playwright, contract,
  migration, security-negative и live integration suites.
- [ ] Подтвердить лимиты, очередь и bounded memory на согласованной нагрузке.
- [ ] Пройти расширенный checklist MVP и
  `docs/reports/mvp-traceability.md`.
- [ ] Повторить сравнительный пользовательский сценарий на одинаковых данных.
- [ ] Синхронизировать OpenAPI/declarations, ARCHITECTURE, QUALITY_SCORE,
  PRODUCT_SENSE, SECURITY, RELIABILITY, FRONTEND, DESIGN, README и индексы.
- [ ] Оформить `docs/reports/mvp-acceptance-YYYY-MM-DD.md`, добавить его в
  `docs/reports/index.md`; после `go` переместить этот plan в completed.

Критерий выхода: все обязательные требования имеют реализацию и воспроизводимое
доказательство, внешние зависимости закрыты, а продуктовый результат принят
пользователями и владельцем контура.

## Правила выполнения и безопасности

- Каждый поведенческий slice выполняется test-first через публичный seam и
  отдельную topic-ветку; после focused checks запускается общий `make check`.
- Изменение HTTP contract сопровождается OpenAPI, frontend declarations,
  contract tests и примером запроса/ответа без чувствительных данных.
- Миграции, auth, public runtime и packaging всегда получают integration tests.
- UI-flow проверяется Playwright; security gates включают отрицательные тесты.
- Credentials, raw queries, Log Events, upstream bodies и целевые browser
  snapshots не коммитятся и не выводятся в логи.
- Нельзя объявлять задачу закрытой по checklist без фактического runtime или
  пользовательского доказательства.

## Внешние зависимости и риски

| Риск/зависимость | Влияние | Снижение риска |
|---|---|---|
| Нет принятой продуктовой границы | Можно построить безопасный CRUD, не решив discovery | Решение шага 0 и одинаковый пользовательский сценарий |
| Нет fixture обезличенных логов PostgreSQL | Нельзя проверить реальную схему полей | Обезличивание владельцем данных и synthetic contract fixture |
| Не подтверждён vmauth contract | Ошибки path prefix/tenant/auth обнаружатся поздно | Ранний fake contract и live test разрешённого стенда |
| Не выбрана модель secrets | Блокирует schema и эксплуатацию Sources | ADR до первой миграции Sources |
| Нет целевого deployment contour | Нельзя доказать TLS, migration ownership и HA | Решение ops до runtime-этапа |
| Scope expansion до universal dashboards | Срывает MVP и усложняет UI | Сохранить только capabilities, принятые по итогам UX POC, и явные нецели |
| Redis добавлен по предположению | Лишняя stateful зависимость | Добавлять только после измеренного bottleneck |

## Журнал выполнения

- 2026-09-04 — ограниченный прототип проверен и fast-forward интегрирован в
  созданную ветку `main`; открыт план доведения до MVP.
- 2026-09-04 — Graylog-like POC принят как `GO with constraints`; workspace
  становится product-state основой MVP, а Search Suggestions остаются
  отдельным bounded workstream.

## Журнал решений

- 2026-09-04 — planning assumption: Redis не входит в baseline MVP до
  отдельного ADR с измеренным обоснованием.
- 2026-09-04 — рекомендация: считать минимальный discovery slice обязательным
  для продуктового MVP; окончательное решение относится к шагу 0.

## Критерий завершения плана

План завершён, когда все этапы 0–8 закрыты доказательствами, расширенная
приёмка MVP пройдена, целевой contour воспроизводим, а сравнительный сценарий
подтвердил продуктовый результат. Если discovery outcome не подтверждён,
фиксируется `no-go`, scope перепланируется и работа не считается завершённым
MVP; технический пилот оформляется отдельным результатом.

## Результат

Заполняется после формальной MVP-приёмки.
