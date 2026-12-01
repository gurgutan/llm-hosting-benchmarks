# Анализ производительности запросов при сотнях миллионов логов

Дата анализа: 8 сентября 2026 года.

Сверка с версией 0.1.20 от 1 октября 2026 года и согласованные направления
доработок: [план P0](../exec-plans/active/query-performance-p0.md). Исторический
текст ниже сохранён: утверждение о full-retention каталоге устарело после
REQ-44, а трактовка стоимости `sort … limit` уточнена в новом плане.

## Резюме

Текущий контур корректно ограничивает время, размер ответа и число одновременно
исполняемых upstream-операций, но остаётся POC-контуром и не готов к нагрузке,
где один диапазон содержит сотни миллионов событий. Главный фактор риска — не
общее число сохранённых логов, а число строк и полей, которые VictoriaLogs должен
прочитать и агрегировать для каждого пользовательского действия.

Перед нагрузочной приёмкой необходимо закрыть пять блокирующих проблем:

1. один поиск стандартного workspace создаёт пять upstream-операций, включая
   три независимых подсчёта одной выборки;
2. каждая страница Message Table заново считает весь диапазон и использует
   глубокий `offset` после глобальной сортировки;
3. агрегаты по времени и высоким cardinality не имеют вычислительного бюджета;
   лимит ответа срабатывает уже после дорогой работы VictoriaLogs;
4. автообновление может отменять и немедленно перезапускать медленный запрос,
   не давая ему завершиться;
5. frontend сейчас всегда отправляет пустой выбор стримов, поэтому широкий
   запрос по умолчанию не получает самого важного ограничения области поиска.

Наличие timeout не делает запрос дешёвым: оно только ограничивает длительность
одной попытки после того, как CPU, RAM и I/O upstream уже были заняты.

## Объём и метод

Проверены публичные модели API, Search orchestration, VictoriaLogs client,
компилятор агрегаций, Message Table, автообновление, подсказки, визуализации,
метрики и deployment-контур. Выводы сопоставлены с действующими спецификациями
и ADR репозитория и с официальными материалами VictoriaLogs:

- [HTTP Query API](https://docs.victoriametrics.com/victorialogs/querying/);
- [LogsQL: performance tips и troubleshooting](https://docs.victoriametrics.com/victorialogs/logsql/);
- [Метрики VictoriaLogs](https://docs.victoriametrics.com/victorialogs/metrics/);
- [FAQ о тяжёлых запросах](https://docs.victoriametrics.com/victorialogs/faq/).

Это статический архитектурный анализ с проверкой существующих тестов, а не
benchmark на целевом источнике. Текущая документация проекта также прямо
фиксирует отсутствие согласованного concurrent benchmark и production SLO.

## Фактическая стоимость стандартного поиска

После нажатия «Найти» стандартный workspace с одной Message Table и виджетом
«Количество сообщений» выполняет:

| Шаг | Upstream endpoint | Назначение | Пересматриваемый диапазон |
| --- | --- | --- | --- |
| основной Search | `/select/logsql/query` | первые 100 событий | выбранный диапазон до получения лимита |
| основной Search | `/select/logsql/hits` | точный count и buckets | вся подходящая выборка |
| Message Table, страница 1 | `/select/logsql/query` | те же первые 100 событий с sort/offset | выборка для сортировки |
| Message Table, страница 1 | `/select/logsql/hits` | тот же точный count | вся подходящая выборка |
| виджет count | `/select/logsql/query` со `stats count()` | тот же точный count | вся подходящая выборка |

Итого: пять upstream-операций на один цикл по умолчанию. Основной список
событий затем нужен главным образом для определения наблюдаемых типов полей и
empty-state; Message Table всё равно запрашивает страницу повторно. `hits.total`
показывается в заголовке, а scalar count повторно получает то же число.

При интервале обновления 5 секунд это до 60 upstream-операций в минуту на одну
вкладку, если цикл успевает завершаться. Для 20 одновременно открытых вкладок —
арифметически до 1200 операций в минуту без действий пользователя. Если цикл
не укладывается в 5 секунд, возникает более плохой режим отмены и перезапуска.

Кодовые основания:

- Search всегда параллельно вызывает logs и hits:
  [`search/service.py`](../../backend/modules/search/service.py#L155);
- Message Table всегда вызывает тот же Search API с `offset`, включая первую
  страницу: [`messageTables.ts`](../../frontend/src/features/workspace/messageTables.ts#L80);
- стандартный workspace одновременно создаёт count и Message Table:
  [`controller.tsx`](../../frontend/src/features/workspace/controller.tsx#L217);
- count является отдельной scalar-агрегацией:
  [`presets.ts`](../../frontend/src/features/workspace/presets.ts#L41).

## Узкие места

### P0. Повторное полное сканирование и блокировка выдачи подсчётом

`Search._execute()` ждёт одновременно logs и hits. Если 100 последних событий
найдены быстро, но count по сотням миллионов строк занимает 8 секунд, пользователь
не увидит события до завершения или timeout подсчёта. После этого Message Table
повторяет обе операции, а scalar count выполняет третий полный подсчёт.

Рекомендация:

- разделить дешёвую загрузку страницы событий и дорогой count/histogram;
- отдавать первую страницу сразу, count догружать независимо и с более коротким
  бюджетом;
- использовать первичную страницу для стандартной Message Table вместо
  повторного запроса;
- вычислять стандартный scalar count из уже полученного total;
- при переходе по страницам выполнять только page query, не `hits`;
- добавить singleflight для одинаковых операций одного Source, query и
  абсолютного диапазона.

Целевой показатель: стандартный первый поиск — не более двух upstream-операций,
переход страницы — одна операция без повторного count.

### P0. Offset-пагинация после глобальной сортировки

Для любой страницы, включая первую, adapter строит `sort by (...) offset N
limit 101`. Чем глубже страница, тем больше подходящих строк VictoriaLogs должен
просмотреть и упорядочить перед возвратом 101 события. Официальная документация
отмечает, что результаты без сортировки отдаются потоково, а сортировка отключает
это преимущество; для последних N событий query endpoint уже поддерживает
оптимизированный `limit=N`.

Текущий контракт также не имеет snapshot isolation: late arrivals и retention
могут сдвигать offset, создавая дубли и пропуски.

Рекомендация:

- заменить номер страницы на opaque cursor/keyset pagination;
- для сортировки по времени передавать границу `_time` и детерминированный
  tie-breaker; окончательный контракт требует стабильного `_event_id`, работа
  над которым уже отмечена как gate в проекте;
- до появления стабильного курсора запретить переход на произвольную последнюю
  страницу, ограничить максимальную глубину и использовать «следующие 100»;
- для первой страницы по `_time desc` использовать нативный `limit=N` либо
  проверенный `first N by (_time desc)`, а не полный `sort`;
- точный total получать один раз на execution context, а не на каждой странице.

Код: [`search/victorialogs/client.py`](../../backend/modules/search/victorialogs/client.py#L289)
и [`TablePagination.tsx`](../../frontend/src/features/workspace/TablePagination.tsx#L4).

### P0. Неограниченная стоимость агрегаций

`row_limit` для field grouping не имеет верхней границы. Для любой агрегации с
time grouping лимит строк снимается полностью. Пользователь может выбрать
10-секундный шаг на 24 часа: это 8640 точек на серию. Вторая группировка по полю
умножает число строк на cardinality поля, до трёх метрик увеличивают стоимость
обработки, а шесть виджетов могут повторить её разными запросами.

Ограничение ответа 256 KiB защищает VUI от большого результата, но не защищает
VictoriaLogs от построения групп, percentile/cardinality, сортировки и подготовки
строк. Timeout также начинает защищать только после запуска тяжёлой операции.

Рекомендация требует изменения REQ-24 и ADR-0016:

- ввести серверный query budget, отдельный от пользовательского `row_limit`;
- ограничить число временных buckets, например согласованным бюджетом 300–1000,
  и автоматически повышать минимальный interval;
- задать технический максимум результата field grouping, подтверждённый
  benchmark; превышение возвращать как явную ошибку до upstream-вызова;
- запретить time × field без ограничения числа серий; для top-N series сначала
  выбирать ограниченный набор категорий, затем строить временной ряд;
- отдельно ограничить тяжёлые `cardinality` и percentile на широких диапазонах;
- учитывать оценочную стоимость `range × buckets × series × metrics`, а не
  только число виджетов;
- применять weighted concurrency: тяжёлая агрегация не должна стоить столько же,
  сколько страница из 100 событий.

Код: [`search/schemas.py`](../../backend/modules/search/schemas.py#L285),
[`aggregation/compiler.py`](../../backend/modules/aggregation/compiler.py#L215)
и [`search/victorialogs/client.py`](../../backend/modules/search/victorialogs/client.py#L138).

### P0. Автообновление создаёт бесконечный churn

`setInterval` запускает следующий refresh независимо от незавершённого предыдущего.
Новый Search отменяет активный. При выбранных 5 секундах и типичном времени
тяжёлого запроса 5–10 секунд вкладка способна постоянно отменять запрос на
полпути, повторно занимая upstream и не публикуя новый результат.

Рекомендация:

- перейти на `setTimeout`, планируемый после завершения предыдущего цикла;
- при in-flight запросе пропускать tick, а не отменять полезную работу;
- добавить jitter между вкладками, exponential backoff после 429/timeout и
  паузу после нескольких последовательных ошибок;
- не разрешать 5-секундный refresh для широкого диапазона или тяжёлых widgets;
- различать ручную отмену устаревшего запроса и scheduler refresh в метриках.

Код: [`App.tsx`](../../frontend/src/App.tsx#L330) и
[`search/execution.ts`](../../frontend/src/features/search/execution.ts#L20).

### P0. Оптимизированная область по стримам фактически не используется

Backend умеет добавлять `_stream_id:in(...)`, но frontend жёстко задаёт пустой
список стримов, потому что панель временно скрыта. Таким образом стандартный
пользовательский путь не подталкивает к stream filter. Официальная документация
VictoriaLogs называет time filter и максимально узкий stream filter главными
условиями уменьшения числа читаемых блоков; обычный exact filter по stream field
не эквивалентен stream selector по стоимости.

При этом будущий каталог стримов сам опасен: каждый вызов строит `uniq` по
`*` без start/end, то есть за весь retention, и серверного cache нет.

Рекомендация:

- вернуть выбор стрима до допуска широких диапазонов либо требовать явный
  stream scope для 6–24 часов;
- показывать пользователю оценку ширины области и предупреждать запрос `*`;
- каталог строить через нативные stream endpoints, сверив их контракт с версией
  целевого VictoriaLogs;
- cache каталога на сервере с TTL, singleflight и stale-while-revalidate;
- не пересчитывать full-retention каталог при каждом открытии страницы;
- если полный retention обязателен продуктово, вынести каталог в фоново
  обновляемый metadata contour.

Код: [`App.tsx`](../../frontend/src/App.tsx#L29),
[`streams.py`](../../backend/modules/search/streams.py#L73) и
[`search/victorialogs/client.py`](../../backend/modules/search/victorialogs/client.py#L153).

### P1. Читаются и передаются все поля каждого события

UI показывает выбранные колонки, но SearchRequest не передаёт их adapter, а
VictoriaLogs возвращает полное событие. Для широких событий это лишние disk I/O,
декодирование JSON, память backend, сетевой трафик и память browser. Лимит 8 MiB
ограничивает ответ, но 100 широких событий всё равно могут его превысить.

Рекомендация:

- добавить в page contract явную проекцию полей;
- всегда включать `_time`, поля таблицы, поле сортировки и минимальные служебные
  идентификаторы;
- полное событие загружать лениво при раскрытии строки;
- добавить byte budget на страницу и ограничение размера одного события;
- включить gzip/brotli на reverse proxy после измерения CPU-компромисса.

Официальные performance tips VictoriaLogs рекомендуют `fields` pipe именно для
уменьшения чтения и распаковки колонок.

### P1. Подсказки не передают prefix в VictoriaLogs

Frontend ждёт 300 мс и имеет короткий cache, но backend вызывает `field_names`
и `field_values` без параметра upstream `filter=substring`. Полученные значения
фильтруются уже в браузере. Для `field_names` переданный `limit` не является
доказанным upstream-ограничением: adapter сначала читает и декодирует весь JSON,
и только затем берёт первые элементы. Для values VictoriaLogs возвращает
произвольное ограниченное множество; локальная фильтрация может не найти prefix
даже при наличии подходящих значений.

Рекомендация:

- расширить API prefix-параметром и передавать его в upstream `filter`;
- использовать `ignore_pipes=1` для discovery endpoints либо отклонять pipeline;
- выполнять values только по явному действию или для узкого time/stream scope;
- добавить server-side singleflight и короткий cache с ограничением в байтах;
- объединить загрузку Field Panel и autocomplete, чтобы не делать параллельные
  `field_names` для одного контекста.

Код: [`suggestions.ts`](../../frontend/src/features/suggestions/suggestions.ts#L141)
и [`search/victorialogs/client.py`](../../backend/modules/search/victorialogs/client.py#L108).

### P1. Admission control локален и не учитывает реальную стоимость

На Source разрешены четыре операции и восемь ожидающих. Уже 20 одновременно
стартующих стандартных Search создают 40 logs/hits операций до table/widgets:
при синхронном burst четыре начнутся, восемь попадут в очередь, остальные могут
быть отклонены. С другой стороны, VictoriaLogs по умолчанию способен использовать
все CPU cores на каждый запрос, поэтому даже четыре тяжёлые агрегации могут
перегрузить upstream.

Лимит отдельный для каждого Source и каждого процесса. Добавление источников или
реплик backend умножает реальную параллельность. Очередь перед aggregate semaphore
не ограничена общим admission budget. `UPSTREAM_QUEUE_FULL` сейчас превращается
в HTTP 503, а не 429.

Рекомендация:

- общий process-level и source-level weighted limiter;
- ограниченная очередь до создания внутренних tasks;
- per-user/per-tenant rate limit на ingress/vmauth;
- согласовать на VictoriaLogs `-search.maxQueryTimeRange`,
  `-search.maxQueryDuration`, `-search.maxConcurrentRequests` и
  `-search.maxQueueDuration`; меньший `options(concurrency=N)` для тяжёлых
  запросов вводить только после benchmark;
- корректный 429 с `Retry-After` для локальной перегрузки;
- одинаковая политика при горизонтальном масштабировании, а не умножение caps.

Код: [`settings.py`](../../backend/vui/settings.py#L65),
[`search/service.py`](../../backend/modules/search/service.py#L289) и
[`search/victorialogs/client.py`](../../backend/modules/search/victorialogs/client.py#L204).

### P1. Любые pipelines могут попасть в дорогие вспомогательные операции

Основной Search разрешает pipeline query. `hits`, `field_names` и `field_values`
не передают `ignore_pipes=1`. Message Table с пустым локальным filter также не
валидирует filter-only base query и добавляет свой sort/offset после пользовательских
pipes. Это увеличивает стоимость и делает смысл count/page зависимым от pipeline.

Рекомендация: разделить filter-stage query и аналитический pipeline в публичном
контракте. Для table, hits и suggestions использовать только проверенный filter
stage; произвольные аналитические pipelines исполнять отдельным bounded endpoint.

### P1. Нет межзапросного coalescing/cache для дорогих результатов

Дедупликация агрегаций действует только внутри одного batch и только для точного
совпадения compiled query. Одинаковые вкладки и пользователи повторяют работу.
Cache Message Table живёт только в одной вкладке, очищается при каждом новом
execution и ограничен количеством записей, но не объёмом памяти.

Безопасная последовательность оптимизации:

1. singleflight одинаковых in-flight запросов;
2. короткий cache только для точного абсолютного диапазона;
3. cache count/field metadata отдельно от событий;
4. для relative range — только явно bucket-aligned freshness contract, чтобы
   cache не выдавал себя за более свежий результат.

### P2. Визуализация деградирует квадратично

`chartData()` для каждой точки каждой серии выполняет линейный `rows.find()`.
Для time × field результат фактически имеет квадратичную сложность по числу
строк. Затем React создаёт интерактивный SVG-элемент для каждой точки, а data
table рендерит все строки без виртуализации. Несколько тысяч строк способны
заблокировать main thread даже раньше сетевого лимита.

Рекомендация: один раз индексировать rows через `Map`, ограничивать число
отрисованных серий, выполнять downsampling временных рядов до ширины графика и
виртуализировать длинные таблицы.

Код: [`chartData.ts`](../../frontend/src/features/workspace/chartData.ts#L10),
[`charts.tsx`](../../frontend/src/features/workspace/charts.tsx#L10) и
[`renderers.tsx`](../../frontend/src/features/workspace/renderers.tsx#L47).

### P2. Метрики показывают симптомы, но не стоимость

VUI считает число, duration, in-flight, queue, parsed rows/bytes и cancellations.
Однако upstream duration не включает queue wait, нет histogram ожидания, размера
ответа на операцию, cache/singleflight hit ratio, bucket/series count, refresh
churn и причины admission reject. Не используются `VL-Request-Duration-Seconds`
и метрики VictoriaLogs по прочитанным байтам/строкам.

Рекомендация:

- histogram queue wait и end-to-end latency по operation kind;
- rows/bytes/buckets/series на запрос без raw query и без high-cardinality labels;
- hash нормализованного query только в структурном логе/trace;
- метрики cache hit, coalesced request, scheduler skip, 429 и cancellation reason;
- dashboard по `vl_storage_per_query_*`, active queries, concurrency и slow query;
- выборочная диагностика тяжёлых запросов через `query_stats`, без записи Log
  Events и raw query в общий telemetry contour.

## Целевая форма query path

```text
Search execution context (source + filter + absolute range)
  ├─ event page: selected fields, limit 101, cursor         → сразу в UI
  ├─ count/hits: один раз, отдельный короткий budget         → heading/count
  ├─ aggregate batch: validated cost budget + weighted queue → widgets
  └─ metadata: prefix-filtered, cached, explicit             → suggestions

Page next
  └─ event page with cursor                                  → без recount

Auto refresh
  └─ следующий цикл только после завершения предыдущего + jitter/backoff
```

## Рекомендуемый порядок работ

### Этап 1 — убрать умножение запросов

- переиспользовать первую страницу в Message Table;
- не выполнять hits на переходах страниц;
- переиспользовать total для стандартного count;
- сделать auto-refresh non-overlapping;
- вернуть 429 для переполненной очереди;
- добавить метрики числа upstream-операций на одно UI execution.

Ожидаемый эффект: сокращение стандартного цикла с пяти upstream-операций до
двух и устранение бесконечных отмен.

### Этап 2 — ограничить вычислительную сложность

- принять новый ADR о server-side query budget;
- ограничить buckets, series, technical rows и тяжёлые aggregators;
- вернуть stream scope в основной UX;
- добавить projection полей;
- передавать prefix и `ignore_pipes` в discovery endpoints.

### Этап 3 — заменить пагинацию и добавить совместное использование результата

- cursor/keyset contract и детерминированный event identity;
- singleflight и bounded cache;
- lazy full-event load;
- линейная подготовка chart data, downsampling и virtualization.

### Этап 4 — нагрузочная приёмка

До изменения production-лимитов нужен отдельный benchmark на версии и
конфигурации целевого VictoriaLogs. Официальный FAQ рекомендует загрузить
репрезентативные 1–10% production-данных, выполнить типичные запросы и
экстраполировать ресурсы.

Минимальная матрица:

- 15 минут / 1 час / 6 часов / 24 часа;
- `*`, узкий stream filter, точный field filter, phrase и отрицательный filter;
- page 1, page 10 и максимально разрешённая глубина;
- count, percentile, cardinality, field grouping и time × field;
- manual и auto-refresh;
- 1, 5 и 20 конкурентных пользователей;
- cold/warm run и одновременно активный ingestion.

Фиксировать p50/p95/p99 latency, timeout/429, scanned rows/bytes, CPU, RAM,
disk I/O, active queries, queue wait, cancellations, response bytes и
число upstream-операций на пользовательское действие. SLO и технические caps
следует утвердить по результатам этого прогона, а не переносить из POC.

## Проверка анализа

- Выборочные backend-тесты query orchestration, pagination, aggregation limits
  и adapter: 45 тестов прошли.
- Выборочные frontend-тесты Message Table, workspace controller и search
  execution: 16 тестов прошли.
- Целевой VictoriaLogs и реальные Log Events не использовались.
- Версия целевого VictoriaLogs, профиль cardinality, hardware и ingestion rate
  неизвестны; поэтому отчёт ранжирует архитектурные риски, но не обещает
  конкретную production latency.

## Итог

Первый приоритет — не «увеличить timeout» и не «добавить реплики», а уменьшить
число полных сканирований на одно действие и запретить запросы с неограниченной
стоимостью. После устранения request amplification, offset pagination и
overlapping refresh можно измерять реальные пределы VictoriaLogs и выбирать
ресурсы. Масштабирование текущего контура без этих изменений умножит нагрузку,
но не устранит её источник.
