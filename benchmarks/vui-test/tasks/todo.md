# Current Tasks

## REQ-61. Колонка сообщения `_msg`

[Требование](../specs/061-message-column/spec.md) реализовано в рабочей ветке; [проверки](../specs/061-message-column/tasks.md#review).

## REQ-60. Группировка по фактическим значениям полей

[Требование](../specs/060-dynamic-field-grouping/spec.md) реализовано в рабочей ветке. [Проверки и условие ввода в эксплуатацию](../specs/060-dynamic-field-grouping/tasks.md#review).

## REQ-59. Интерфейс управления доступом и ресурсами

Обе итерации реализованы и проверены в `codex/access-management-ui`.
[Согласованный комплект](../specs/059-access-management-ui/spec.md) и
[задачи и проверки](../specs/059-access-management-ui/tasks.md).

## REQ-58. Проверка TLS при подключении к VictoriaLogs

[Требование](../specs/058-backend-httpx-tls/spec.md) и
[задачи и проверки](../specs/058-backend-httpx-tls/tasks.md).

## REQ-57: ролевая модель доступа и административные настройки

[Актуальное требование](../specs/057-access-control/spec.md),
[план авторизации](../specs/057-access-control/plan.md),
[задачи и Review](../specs/057-access-control/tasks.md),
[исследование и статус предложений](../specs/057-access-control/research.md),
[рекомендации REC-01–REC-06](../specs/057-access-control/review-recommendations.md),
[проверка качества и Review](../specs/057-access-control/checklists/requirements.md).
Этап 1: полная RBAC, источники в БД с назначениями доступа пользователям/группам,
личные workspace с владельцем и предоставлением просмотра/редактирования.
Доступ к workspace не выдаёт доступ к источнику; старые записи сохраняются
под владельцем — первичным локальным Администратором, без общего назначения.
Этап 2: независимые LDAP-записи и членство подключаются к тем же отношениям;
роли и все назначения принадлежат VUI. Перевода/объединения записей нет.
Решения — [ADR-0050](../docs/adr/0050-application-access-control.md),
[ADR-0051](../docs/adr/0051-source-workspace-access.md) и
[ADR-0052](../docs/adr/0052-compose-local-auth-activation.md). Локальный этап
реализован. Автоматическая активация проверена в
[T022](../specs/057-access-control/tasks.md#проверка-автоматической-активации).
Следующая работа по комплекту — этап 2 с LDAP.

## REQ-56: переход на SDD со Spec Kit

Пакет перехода и constitution согласованы 05.11.2026. Единый комплект:
[спецификация](../specs/056-spec-kit-adoption/spec.md),
[план](../specs/056-spec-kit-adoption/plan.md),
[задачи и проверки](../specs/056-spec-kit-adoption/tasks.md).

Настройка и пилот завершены в `codex/spec-kit-adoption`: constitution 1.0.0,
официальный Spec Kit 1.3.0, сквозные номера и явные legacy-границы.
[Задачи и фактические проверки](../specs/056-spec-kit-adoption/tasks.md#review)
сохраняются в комплекте. Проверки настройки, ссылок, Ruff и frontend прошли;
полный `make check` ограничен отсутствием системного `pg_config` при сборке
существующего `psycopg-c`. После проверки пользователь отдельно запросил
коммит перехода; merge, push и выпуск не выполнялись.

## Прежние задачи

Производительность P0: [анализ текущего состояния и план](../docs/exec-plans/active/query-performance-p0.md).
REQ-49–55 разделены на самостоятельные требования и ветки;
[результаты и проверки](../docs/reports/query-performance-implementation-2026-10-01.md).

Самостоятельные реализации завершены; планы и checklist каждого требования
архивированы в соответствующих ветках.

REQ-49–55 интегрированы в `codex/query-performance-p0-plan` по запросам пользователя.

- [ ] Получить параметры стенда, выполнить нагрузочную приёмку и уточнить пределы/SLO.

- [Лимиты по группировкам](../docs/drafts/grouping-limits-2026-09-08.md)
  не утверждены и отложены.

- [ ] Серверное хранение: [REQ-30 — общий каталог workspace в PostgreSQL](../docs/specs/req-30-workspace-storage.md).
  Прежний реализованный контур: внешний контроль доступа, без ролей и личных
  владельцев. Целевая встроенная RBAC описана отдельно в REQ-57 выше.
  Реализация начата: [план и проверки](../docs/exec-plans/active/req-30-workspace-storage.md).
  Уточнение поиска и уникальных имён реализовано: [итоговый план](../.archive/docs/exec-plans/completed/req-30-workspace-name-search.md).

- Пункты 5 и 7 из [замечаний 07.09.2026](../docs/drafts/widget-feedback-open-questions-2026-09-07.md)
  отложены до решения типизации полей; требования пока не формируются.
- [ ] Получить пример исходного расхождения P95 из пункта 9 draft;
  фильтрация согласована в REQ-22, общий счётчик описан в REQ-19.

- [ ] Согласовать решения шага 0 в
  [плане доведения до MVP](../docs/exec-plans/active/mvp-delivery.md).
- REQ-08 отложен пользователем; доработки и benchmark подсказок исключены
  из текущего плана реализации.
- [ ] Назначить владельца и закрыть пункты 1–3 в
  [плане Graylog-подобных действий над сообщением](../docs/exec-plans/active/message-permalink-actions.md);
  реализацию фичи до прохождения gate не начинать.
- [ ] Получить параметры целевого vmauth для REQ-04; реализация отложена
  пользователем до их выяснения.

## Review

REQ-55 совместно реализован и проверен с REQ-49–54 в
`codex/req-55-measurements-integration` от `e4cf62b`, версия 0.1.21:
[план и результаты](../.archive/docs/exec-plans/completed/req-55-measurements-integration.md).
746 backend passed / 8 skipped; 388 frontend passed; 43 Chromium passed;
OpenAPI/build и независимые review пройдены. Четыре opt-in mock профиля прошли,
matrix содержит 107 cases, отказы бюджетов учитываются отдельно. После cleanup
active/retained producers и gauges = 0. Документы сверены с кодом.
По последующему запросу пользователя REQ-55 зафиксирован и слит fast-forward
в общую ветку (`56158e5`); она содержит REQ-49–55. Push, live/loopback и
нагрузочное SLO не выполнялись.

REQ-54 совместно реализован и проверен с REQ-49–53 в
`codex/req-54-singleflight-integration` от `6c00c92`, версия 0.1.21:
[план и результаты](../.archive/docs/exec-plans/completed/req-54-singleflight-integration.md).
676 backend passed / 7 внешних skipped; 388 frontend passed; 43 Chromium E2E passed.
OpenAPI/build и review пройдены. По последующему запросу пользователя REQ-54
зафиксирован и слит fast-forward в общую ветку (`0fc722a`); она содержит REQ-49–54.
Push не выполнялся.

REQ-53 совместно реализован и проверен с REQ-49–52 в
`codex/req-53-budget-integration` от `4138d42` версии 0.1.21:
[план и результаты](../.archive/docs/exec-plans/completed/req-53-budget-integration.md).
613 backend passed / 7 внешних skipped; 388 frontend passed; 43 Chromium E2E passed.
OpenAPI, build, обе Compose config проверки и независимые review прошли.
По последующему запросу пользователя REQ-53 закоммичен и слит fast-forward
в `codex/query-performance-p0-plan` (`73d58d0`); общая ветка содержит REQ-49–53.
Push не выполнялся.

REQ-52 совместно реализован и проверен с REQ-49–51 в
`codex/req-52-bucket-integration`: [план и результаты](../.archive/docs/exec-plans/completed/req-52-bucket-integration.md).
548 backend passed / 7 внешних skipped; 387 frontend passed; 38 Chromium E2E
passed. OpenAPI, build и обе Compose config проверки прошли. Узкая проверка
synthetic VictoriaLogs v1.52.0 подтвердила parser boundaries; контейнер остановлен.
По запросу пользователя выполнен fast-forward merge в общую ветку (`e6c00f1`);
она содержит REQ-49–52. Код идентичен проверенному коммиту; push не выполнялся.


REQ-51 совместно проверен с REQ-49/50 в `codex/req-51-page-count-integration`:
[план и результаты](../.archive/docs/exec-plans/completed/req-51-page-count-integration.md).
440 backend passed / 7 внешних skipped; 383 frontend passed; полный Chromium
116 passed / 1 условный skip; build/OpenAPI и независимый review прошли.
REQ-51 слит fast-forward в `codex/query-performance-p0-plan` (`7105e27`);
общая ветка содержит REQ-49, REQ-50 и REQ-51.

REQ-50 совместно проверен с REQ-49 в `codex/req-50-refresh-integration`:
[результаты и ограничения](../.archive/docs/exec-plans/completed/req-50-refresh-integration.md).
REQ-50 слит fast-forward в `codex/query-performance-p0-plan` (`b3892f9`);
на момент этого слияния общая ветка содержала REQ-49 и REQ-50.

REQ-49 реализован в `codex/req-49-refresh-scheduler`:
[спецификация](../docs/specs/req-49-refresh-scheduler.md),
[план и проверки](../.archive/docs/exec-plans/completed/req-49-refresh-scheduler.md).
Самостоятельная ветка сохранена; REQ-49 слит в общую ветку коммитом `6bd6d75`.

REQ-50 реализовано независимо: [события и количество](../docs/specs/req-50-independent-page-count.md),
[итоговый план и проверки](../.archive/docs/exec-plans/completed/req-50-independent-page-count.md).

REQ-47 реализован: [спецификация](../docs/specs/req-47-pause-refresh-on-event-expand.md),
[итоговые планы и проверки](../.archive/docs/exec-plans/completed/req-47-pause-refresh-on-event-expand.md)
и [доработка](../.archive/docs/exec-plans/completed/req-47-resume-refresh-on-expand.md).

REQ-46 реализован: [спецификация](../docs/specs/req-46-widget-resize-collision.md),
[итоговый план и проверки](../.archive/docs/exec-plans/completed/req-46-widget-resize-collision.md).

REQ-45 уточнён: [трёхчастный toolbar и проверки](../.archive/docs/exec-plans/completed/req-45-quick-range-selector.md).

REQ-45 дополнен: [компактный picker и быстрые диапазоны](../.archive/docs/exec-plans/completed/req-45-picker-feedback.md).

REQ-45 дополнен: [компактные подписи preset-кнопок](../.archive/docs/exec-plans/completed/req-45-picker-button-labels.md).

REQ-45 дополнен: [упрощение Relative boundary](../.archive/docs/exec-plans/completed/req-45-relative-boundary-ui.md).

REQ-43 реализован: [спецификация](../docs/specs/req-43-table-header-autofit.md),
[итоговый план и проверки](../.archive/docs/exec-plans/completed/req-43-table-header-autofit.md).

Открытая VictoriaLogs поддержана при пустых общих credentials и
`auth_kind: "none"`: [действующий порядок](../docs/development.md#запуск-с-реальным-источником).
`make check` прошёл: Ruff, ty, 252 backend-теста и 278 frontend-тестов;
7 внешних integration-тестов пропущены.

Multi-host PostgreSQL исправлен:
[итоговый план](../.archive/docs/exec-plans/completed/postgres-multihost-env.md).
Host и port разбираются штатными list-transformers Lamb; `make backend-check`
и `make check` прошли: Ruff, ty, 235 backend-тестов и 277 frontend-тестов;
6 внешних integration-тестов пропущены.

Backend обновлён до Lamb 3.6.4:
[принятое решение](../docs/adr/0036-lamb-3-6-4-runtime.md).
Удалённые extras и `lamb.db` re-export заменены, добавлены обязательные locale
defaults; явные psycopg/asyncpg engine limits сохранены. Добавлены подключения
`default` (`read-write`) и `replica` (`prefer-standby`) для multi-host.
`make check` прошёл:
234 backend-теста и 277 frontend-тестов; 6 внешних integration-тестов
пропущены. Docker build не повторялся из-за ранее отклонённого доступа.

Backend переведён с psycopg2 на `psycopg[c]>=3.3.5`:
[принятое решение](../docs/adr/0035-psycopg3-sync-driver.md).
Sync migrations используют `postgresql+psycopg`, async request path сохраняет
asyncpg, а backend image компилирует C extension и оставляет runtime libpq.
`make check` прошёл: 234 backend-теста и 277 frontend-тестов; 6 внешних
integration-тестов пропущены. Docker build не выполнен из-за отклонённого
доступа к daemon.

REQ-41 реализован: [экспорт CSV/JSONL и проверки](../.archive/docs/exec-plans/completed/req-41-search-results-export.md).

REQ-35 реализован: [план и проверки](../.archive/docs/exec-plans/completed/req-35-initial-message-table-height.md).

Исходная таблица workspace переименована в `vui_workspaces` без rename
migration: [итоговый план](../.archive/docs/exec-plans/completed/vui-workspaces-table-name.md).
Mapping и `001.sql` согласованы, `vui_migrations` сохраняется. `make
backend-check` прошёл: 204 backend-теста, 6 внешних integration tests
пропущены.

Backend-контейнер переведён на Granian:
[итоговый план](../.archive/docs/exec-plans/completed/granian-container-runtime.md).
Локальный и серверный Compose используют единый command, workers задаются
через `VUI_BACKEND_WORKERS_COUNT`, Granian metrics включены. `make check` прошёл: 204
backend-теста и 231 frontend-тест; 6 внешних integration tests пропущены.
Обе Compose config проверки прошли.

Сборка backend image исправлена по pattern базового образа Chattti:
[итоговый план](../.archive/docs/exec-plans/completed/backend-docker-vcs-install.md).
Для commit-pinned `lamb` временно устанавливается Git, а несовместимый с VCS
`--require-hashes` удалён. `make backend-check` прошёл: 203 backend-теста,
6 внешних integration tests пропущены. Полная Docker build не запускалась,
поскольку доступ к локальному daemon не был разрешён.

`VuiRestView.app_state` удалён: [итоговый план](../.archive/docs/exec-plans/completed/typed-search-registry.md).
Lifespan публикует типизированный `SearchRegistry`, а core, search и workspace
views наследуются напрямую от Lamb `RestView`. `make check` прошёл: 202
backend-теста и 231 frontend-тест; 6 внешних integration tests ожидаемо
пропущены. Django system check прошёл с синтетической конфигурацией.

Лишний generic adapter layer удалён:
[итоговый план](../.archive/docs/exec-plans/completed/victorialogs-client-simplification.md).
VictoriaLogs расположен непосредственно в search как client, `source.py`
объединён с contracts, transport error снова vendor-specific. `make check`
прошёл: 199 backend-тестов и 231 frontend-тест; 6 внешних integration tests
ожидаемо пропущены.

Границы backend capabilities исправлены:
[итоговый план](../.archive/docs/exec-plans/completed/backend-capability-boundaries.md).
Остались два прикладных Django-модуля `search` и `workspace`; VictoriaLogs стал
внутренним adapter search, source contracts больше не vendor-specific, а
health/metrics перенесены в core. `make check` прошёл: 199 backend-тестов и
231 frontend-тест; 6 внешних integration tests ожидаемо пропущены.

Оставшиеся расхождения backend с Chattti устранены:
[итоговый план](../.archive/docs/exec-plans/completed/backend-chattti-cleanup.md).
Smoke-сценарии стали opt-in integration tests, aggregation перенесён внутрь
search, VictoriaLogs errors напрямую наследуют Lamb `ApiError`, а Loguru и
самодельные JSON sinks удалены. `make check` прошёл: 196 backend-тестов,
231 frontend-тест; 6 внешних integration tests ожидаемо пропущены.

Backend полностью выровнен с runtime-соглашениями Chattti:
[итоговый план](../.archive/docs/exec-plans/completed/chattti-runtime-layout-alignment.md).
Убраны `src` и standalone scripts, добавлены модульные management commands,
environment parsing на Lamb helpers, Django middleware chain, стандартные
ошибки Lamb и полный Docker build context. `make check` прошёл: 201 backend-тест,
Ruff, ty, TypeScript и 231 frontend-тест; 2 PostgreSQL integration-теста
пропущены без внешней БД. Django check, lock check и обе Compose config
проверки прошли. Docker build check не выполнен из-за отклонённого доступа к
локальному daemon.

Неполный перенос backend исправлен по архитектурным правилам `chattti-api`:
[итоговый план](../.archive/docs/exec-plans/completed/chattti-style-backend-correction.md).
Добавлены concrete modules, request-scoped Lamb DB sessions, async workspace
repository, нумерованные migrations и единый settings/logging contour.
`make check` прошёл: 204 backend-теста, Ruff, ty, TypeScript и 231 frontend-тест;
2 opt-in PostgreSQL integration-теста пропущены без внешней БД. Исторический
[первый проход](../.archive/docs/exec-plans/completed/django-lamb-backend.md)
сохранён как заменённый.

Environment-контракт завершён и проверен вместе с исправлением backend:
[результаты](../.archive/docs/exec-plans/completed/vui-environment-contract.md).

Контроль доступа передан внешней платформе:
[план и результаты](../.archive/docs/exec-plans/completed/external-access-boundary.md).

REQ-29 реализован и проверен: [план и результаты](../.archive/docs/exec-plans/completed/req-29-workspace-timezone.md).

REQ-28 реализован: [план и проверки](../.archive/docs/exec-plans/completed/req-28-grouped-table-repeats.md).

REQ-32 реализован: [план и проверки](../.archive/docs/exec-plans/completed/req-32-metric-display-names.md).

REQ-27 реализован: [план и проверки](../.archive/docs/exec-plans/completed/req-27-metric-column-names.md).
Общий make check ограничен базовым рассогласованием версий OpenAPI 0.1.3 и VERSION 0.1.4.

REQ-26 реализован и проверен: [план и результаты](../.archive/docs/exec-plans/completed/req-26-ordered-field-picker.md).

JSON logging contract реализован в приложении и production deployment:
[контракт логирования](../docs/adr/0018-json-stdout-container-logging.md).
Backend и Uvicorn пишут JSON в stdout, Nginx access logs используют
`graylog_json`; файловых log sinks нет. Production template использует формат
корпоративного образа без повторного объявления, а его неподдерживаемый JSON
error formatter заменён текстовым stdout error log.

Контракт контейнерных образов синхронизирован с Compose и документацией:
[план и проверки](../.archive/docs/exec-plans/completed/container-runtime-contract.md).
Оба runtime-контура явно запускают backend и используют общую edge-конфигурацию;
решение зафиксировано в ADR-0017. Проверки Compose, Dockerfile и ссылок прошли,
`make check` прошёл (124 backend-теста и 168 frontend-тестов). Полная сборка
образов не запускалась, поскольку дополнительный Docker-запуск не был разрешён
пользователем.

Анализ query path и масштабных узких мест завершён:
[отчёт по оптимизации](../docs/reports/query-performance-analysis-2026-09-08.md).

Версионность и CI/CD в `dev` проанализированы; инструкции выпуска и деплоя
обновлены. [Отчёт](../docs/reports/dev-version-ci-review-2026-09-08.md),
[завершённые задачи](../.archive/tasks/completed/todo-cutoff-2026-09-08-dev-release-docs.md).

Кнопки интервалов временной группировки уплотнены горизонтально и размещены
под двумя полями ввода. Проверка 08.09.2026: `make check` — Ruff, ty,
124 backend-теста, TypeScript и 168 frontend-тестов прошли; Playwright CLI
подтвердил один ряд из семи кнопок при ширине окна 600, 900, 1024 и 1280 px.

REQ-11 исправлен: [нативный каталог и проверки](../.archive/docs/exec-plans/completed/req-11-native-streams.md).

REQ-06/07 завершены: [план и результаты](../.archive/docs/exec-plans/completed/req-06-07.md).

Командная документация подготовлена: [результат](../.archive/docs/exec-plans/completed/team-documentation.md).

История завершённых работ: [архив задач](../.archive/tasks/completed/index.md).

REQ-10 завершён: [результат](../.archive/docs/exec-plans/completed/req-10.md).

Создание через настройки и редактор исправлены: [результат](../.archive/docs/exec-plans/completed/widget-editor-refinement.md).

Высота полей редактора уменьшена: [проверка](../.archive/docs/exec-plans/completed/compact-editor-controls.md).

REQ-12–15 завершены: [источники и таблицы](../.archive/docs/exec-plans/completed/workspace-sources-tables.md).

REQ-16–22 завершены: [планы и проверки](../.archive/tasks/completed/todo-cutoff-2026-09-08-req-16-22.md).
