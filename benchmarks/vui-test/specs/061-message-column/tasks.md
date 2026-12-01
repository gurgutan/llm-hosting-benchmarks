# Задачи REQ-61

Контракт: [spec.md](spec.md). Решение: [plan.md](plan.md).
Все проверки используют синтетические данные.

## Фаза 1: Подготовка и общий контракт

- [x] T001 Подготовить план и оценить совместимость в `specs/061-message-column/plan.md` и `research.md`.
- [x] T002 Добавить проверки необязательного признака в `frontend/src/features/workspace/model.test.ts` и `backend/tests/test_workspace_contracts.py`.
- [x] T003 Расширить строгие валидаторы в `frontend/src/features/workspace/model.ts` и `backend/modules/workspace/contracts.py`; синхронизировать `docs/generated/openapi.json` и `frontend/src/shared/api/schema.d.ts`.

## Фаза 2: US1 — выбор и колонка

Самостоятельная проверка: добавить `_msg`, изменить порядок и ширину,
проверить предпросмотр, применение и отмену.

- [x] T004 [US1] Добавить проверки выбора, замены, удаления и рендеринга в `frontend/src/features/workspace/MessageTableFields.test.tsx`, `editor.test.tsx` и `frontend/src/features/search/components.test.tsx`.
- [x] T005 [US1] Разрешить выбор и отображение `_msg`, согласовать признак и минимум ширины в `frontend/src/features/workspace/MessageTableFields.tsx`, `editor.tsx` и `frontend/src/features/search/components.tsx`.
- [x] T006 [US1] Проверить выбор, предпросмотр и изменение ширины в браузере через `frontend/e2e/message-column.spec.ts`.

## Фаза 3: US2 — независимый preview

Самостоятельная проверка: все четыре сочетания колонки и отдельной строки;
раскрытие и полное значение при отсутствии, пустом и длинном сообщении.

- [x] T007 [US2] Проверить четыре сочетания и раскрытие с клавиатуры в `frontend/src/features/search/components.test.tsx` и `frontend/e2e/message-column.spec.ts`.
- [x] T008 [US2] Обеспечить независимость настроек и доступное раскрытие в `frontend/src/features/search/components.tsx` и `frontend/src/features/workspace/MessageTableFields.tsx`.

## Фаза 4: US3 — восстановление и совместимость

Самостоятельная проверка: старые настройки не меняют вид; новый выбор, позиция
и ширина переживают локальное сохранение, каталог и связанные переходы.

- [x] T009 [US3] Добавить проверки старого и нового форматов в `frontend/src/features/workspace/store.test.ts`, `catalogApi.test.ts`, `frontend/src/features/search/tableTransfer.test.ts` и `backend/tests/test_workspace_api.py`.
- [x] T010 [US3] Сохранить явный выбор и нормализовать legacy в `frontend/src/features/workspace/store.ts`, `editor.tsx` и связанных путях загрузки.
- [x] T011 [US3] Проверить Save/Load и переход в контекст/drilldown в `frontend/e2e/message-column.spec.ts`.

## Фаза 5: Документация и передача

- [x] T012 Согласовать `docs/adr/`, `docs/specs/`, `ARCHITECTURE.md`, `README.md`, `docs/usage.md` и инструкции запуска с реализованным контрактом и ограничением отката.
- [x] T013 Выполнить `make openapi`, `make check`, `make frontend-e2e`, проверить diff и ссылки; записать результаты в `specs/061-message-column/tasks.md`.
- [x] T014 Сверить реализацию с FR-001–008, SC-001–004 и планом через converge в `specs/061-message-column/tasks.md`.

## Зависимости и порядок

T002 → T003; затем US1 и US2 используют общий контракт и таблицу. US3 опирается
на явный выбор US1. Тесты каждого сценария пишутся до его реализации. Общие
файлы редактируются последовательно. После T012 выполняются общие проверки и
converge; выявленные пробелы закрываются до передачи.

## Review

- `make openapi` — frontend declarations синхронизированы с OpenAPI.
- `make check` — Ruff и ty прошли; pytest: 896 passed, 33 skipped;
  TypeScript и Vitest: 448 passed. Пропущены opt-in проверки, в том числе
  интеграции с PostgreSQL и реальными источниками.
- `make frontend-e2e` — 137 passed, 1 skipped: условный сценарий отключённого
  часового пояса. Проверки используют синтетические ответы API; подключение к
  реальному VictoriaLogs не проверялось.
- Проверены 332 локальные ссылки в затронутых документах, их anchors и
  `git diff --check`; документация, REQ и история ADR согласованы с кодом.
- Analyze до реализации: все восемь FR и четыре критерия успеха покрыты задачами,
  критических противоречий нет. Converge после реализации: 8 FR, 4 критерия
  успеха и три пользовательских сценария сверены с кодом и проверками; пробелов
  не обнаружено, дополнительные задачи не потребовались.
- Прежние версии frontend/backend не поддерживают workspace с новым ключом;
  порядок обновления и отката описан в [deploy/README.md](../../deploy/README.md#обновление-rollback-и-остановка).
