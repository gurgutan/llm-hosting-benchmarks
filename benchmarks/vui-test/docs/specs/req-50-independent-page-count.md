# REQ-50: Независимая выдача событий и количества

Дата: 1 октября 2026 года. Статус: самостоятельная реализация проверена;
совместная приёмка с REQ-49 пройдена; результат `b3892f9` слит fast-forward
в `codex/query-performance-p0-plan` по запросу пользователя.
[План совместной приёмки](../../.archive/docs/exec-plans/completed/req-50-refresh-integration.md).
[Ветки и результаты проверки](../reports/query-performance-implementation-2026-10-01.md).

## Основание и независимость

[План P0](../exec-plans/active/query-performance-p0.md) и запрос пользователя
реализовать каждое требование отдельно. Ветка: `codex/req-50-independent-page-count`. Все ветки созданы
от общей базы `3841077` ветки `codex/query-performance-p0-plan`;
реализация не зависит от кода остальных требований. Совместная интеграция
и production deployment выполняются отдельно.

## Требования

1. Отдельные публичные page и hits операции; page фиксирует абсолютный [start,end), возвращает события без ожидания count. Существующий /search и экспорт сохраняют контракт.
2. Count исполняется отдельно с конечным deadline, включая очередь. Его loading/ready/unavailable/stale не подменяют статус страницы и ноль.
3. Каноническая первая Message Table использует уже полученные 100 событий и sentinel has_next. Field Profiles обнаруживаются из той же страницы.
4. Стандартный scalar count() берётся из hits только при идентичной области и канонической семантике spec; count(field), local filters, groupings и неподдерживаемые pipelines не подменяются.
5. Стандартный цикл делает максимум две upstream-операции; следующая страница — одну без recount. Все данные привязаны к поколению и абсолютной области.

## Публичный контракт

`POST /api/v1/search/page` принимает существующий query/source/streams/local
filter/time range и параметры страницы. Defaults: limit 100, offset 0,
sort `_time descending`; отдельная строка sentinel не включается в события.
Ответ содержит request/source ID, абсолютный `resolved_time_range`, logs,
`has_next`, warnings и timings; hits и total_count в нём отсутствуют.

`POST /api/v1/search/hits` принимает query/source/streams/local filter и только
абсолютный range страницы; relative range отклоняется как QUERY_RANGE_INVALID.
Ответ содержит hits и ту же абсолютную область. Отказ возвращает обычную API
ошибку, без пустого успешного count. Положительный конечный
`VUI_COUNT_DEADLINE_SECONDS=6` включает очередь и публикуется в Sources как
`query_limits.count_deadline_seconds`; default не является измеренным SLO.

Canonical scalar имеет одну count-метрику без поля/перцентиля, без группировок
и sort, пустой локальный фильтр, query limit null и row limit null/1. Применяются
filter-stage checks с кавычками/escaping; pipelines остаются на обычном пути
валидации aggregate. Предпросмотр ожидает уже исполняющийся count и не запускает
новый hits/aggregate. При ошибке диапазона зависимого чтения refresh
приостанавливается, поздние count/preview не возвращают результат в ready.
Локальные фильтры таблиц имеют собственный count, сохраняемый при перелистывании.

В совместном REQ-49 `SearchCycle` учитывает page, root hits, очереди custom
pages/counts и aggregate batch. Loading страницы заканчивается после page;
timer ждёт terminal status всего набора и выбранный интервал. Ошибки count
сохраняют события, но передают исходный retryable/permanent outcome scheduler.
Раскрытие отменяет исходные automatic операции, завершает shared count promise
как stale и сохраняет явные ручные page/widget запросы, начатые при pending
count. Отменённые первичные derived loads также выходят из loading в stale.

Решение: [ADR-0043](../adr/0043-independent-page-count.md).
Результаты: [execution plan](../../.archive/docs/exec-plans/completed/req-50-independent-page-count.md).

## Приёмка

API/contract tests и Playwright показывают страницу при заблокированном hits, отсутствие recount/повторов и корректные error/stale states. На неподвижных синтетических данных count совпадает с hits; snapshot isolation не обещается.

Полный `make check`, релевантные integration/contract checks, а для UI —
Playwright и build. Результаты и ограничения фиксируются в отдельном execution
plan требования. Численные defaults уточняются измерениями и не являются SLO.
