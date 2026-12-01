# REQ-51: Конечная глубина пагинации

Дата: 1 октября 2026 года. Статус: самостоятельная реализация и совместная
приёмка с REQ-49/50 проверены; слито в `codex/query-performance-p0-plan`.
[Ветки и результаты проверки](../reports/query-performance-implementation-2026-10-01.md).

## Основание и независимость

[План P0](../exec-plans/active/query-performance-p0.md) и запрос пользователя
реализовать каждое требование отдельно. Ветка: `codex/req-51-pagination-depth`. Все ветки созданы
от общей базы `3841077` ветки `codex/query-performance-p0-plan`;
реализация не зависит от кода остальных требований.
Совместная ветка `codex/req-51-page-count-integration` от `dbf692a` объединяет
её с REQ-49/50; [план приёмки](../../.archive/docs/exec-plans/completed/req-51-page-count-integration.md).
По последующему запросу пользователя совместный результат слит fast-forward
в `codex/query-performance-p0-plan` (`7105e27`); исходная самостоятельная ветка
сохранена. Production deployment выполняется отдельно.

## Требования

1. Сервер публикует конечный максимум глубины/offset в query_limits и проверяет его до upstream. Предварительный default: 100 страниц по 100 событий; VUI_MAX_PAGE_OFFSET=9900.
2. UI не предлагает переход за техническую границу; отличает последнюю разрешённую страницу от конца всей выборки и предлагает сузить query/time.
3. Неизвестный count использует has_next в пределах cap; значения из URL/UI не обходят server check.
4. Экспорт до 10000 событий при offset=0 и context сохраняют возможности. Cursor и изменение ingestion не входят в это требование.

## Реализованный контракт

`VUI_MAX_PAGE_OFFSET` принимает конечное неотрицательное целое; значение
по умолчанию 9900. Ноль разрешает первую страницу; пустая строка и `None`
не отключают защиту. `GET /api/v1/sources` возвращает
`query_limits.max_page_offset`. Сервер допускает точную границу и отвечает
HTTP 400 с `error_details.code=PAGE_OFFSET_EXCEEDED`, `retryable=false`
для большего offset до upstream. Проверка общая для legacy `/search`
(logs и hits) и `/search/page` (только logs).

UI получает максимум страницы как `floor(max_page_offset / 100) + 1`;
до получения лимита доступна первая страница. При большом известном total
кнопка «Последняя доступная страница» ведёт к cap, а summary сохраняет полное
число событий и страниц. Подпись «Доступно страниц: N» предлагает сузить запрос
или диапазон. При loading/unavailable/stale независимого count REQ-50
навигация использует `has_next`; cap блокирует Next даже при `has_next=true`.
Поздний точный count не увеличивает технический предел. Count считает полную
область, включая события за cap, и не запрашивается повторно при перелистывании.
Setter страниц ограничивает программные переходы и отклоняет NaN/Infinity.

`has_next` отражает оставшиеся события, а не разрешение перехода за cap.
Экспорт offset=0/limit=10000 сохраняет признак неполноты и при cap=0;
context использует прежние окно и limit.

Решение: [ADR-0044](../adr/0044-pagination-depth-limit.md).

## Приёмка

Граница offset и отказ сверх неё без upstream, unknown count/partial last page, сортировки и browser-навигация. Регрессии export/context. Значение default является технической политикой, не production SLO.

Полный `make check`, релевантные integration/contract checks, а для UI —
Playwright и build. Результаты и ограничения фиксируются в отдельном execution
plan требования. Численные defaults уточняются измерениями и не являются SLO.

[Итоговый план и результаты](../../.archive/docs/exec-plans/completed/req-51-pagination-depth.md).
