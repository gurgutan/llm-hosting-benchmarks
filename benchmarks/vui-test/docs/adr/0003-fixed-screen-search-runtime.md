# ADR-0003: Ограниченный runtime фиксированного экрана поиска

## Статус

Принято 3 сентября 2026 года. Частично дополнено и заменено решениями
[о workspace](0004-graylog-search-workspace-poc.md),
[подсказках](0005-bounded-search-autocomplete.md),
[запуске поиска](0007-explicit-search-execution.md) и
[переносе таблицы](0008-message-table-transfer.md). Ограничения исходного
фиксированного UI описывают этап принятия этого ADR, а не текущий интерфейс.
Ограничение «без PostgreSQL и auth» заменено
[ADR-0022](0022-shared-workspace-catalog.md): общий серверный каталог настроек
и внешним контролем доступа. Ниже сохранены исходные границы первого вертикального среза.

## Контекст

Integration POC должен проверить работу с одним заранее настроенным
VictoriaLogs и дать оператору цельный экран исследования логов. Постоянная
база, пользовательские источники, dashboards и произвольные widgets в эту
стадию не входят. Credentials нельзя передавать браузеру или включать в URL.

## Решение

- ASGI composition root создаёт один `httpx.AsyncClient` на lifecycle процесса. URL Source и
  HTTP Basic credentials поступают только из environment.
- `VictoriaLogsClient` скрывает form encoding, tenant headers, JSON Lines,
  лимиты, cancellation и нормализованные ошибки за тремя typed operations:
  query, hits и field names.
- `Search` разрешает Time range один раз и параллельно вызывает query и hits.
  Ошибка hits допускает частичный snapshot с logs; ошибка logs завершает
  поиск. Context выполняет только query в окне ±5 секунд.
- Исторический контракт ограничивал обычный поиск 1000 событиями (расширен
  до 10000 в [ADR-0034](0034-search-results-export.md)), диапазоном 24 часа
  (заменён настраиваемым пределом в [ADR-0039](0039-query-range-protection.md)),
  timeout 8 секунд, общим deadline 10 секунд, телом 8 MiB, четырьмя
  одновременными upstream operations и очередью из восьми operations.
- React реализует фиксированный экран: LogsQL, Time range, hits, таблица,
  раскрытие полей, выбор колонок, context и refresh. Новый запрос отменяет
  предыдущий, а Query State сохраняется только во fragment URL.
- OpenAPI backend является единственным межмодульным контрактом. TypeScript
  declarations генерируются из `docs/generated/openapi.json`.
- Контейнерный frontend публикуется только на loopback
  `127.0.0.1:8080`; расширение сетевого доступа требует отдельного решения.

## Последствия

- Первый вертикальный срез запускается без PostgreSQL, Redis, vmauth и auth
  приложения.
- Браузер не знает endpoint и credentials VictoriaLogs.
- Ограничения и фиксированный layout уменьшают число upstream-вызовов и
  позволяют измерить пользу экрана до проектирования dashboard-платформы.
- Fragment URL может содержать чувствительный текст LogsQL; он не отправляется
  серверу, но пользователь должен учитывать это при передаче ссылки.
- Типы значений VictoriaLogs пока не нормализуются: live-проверка показала, что
  выбранные плоские поля приходят строками, включая `elapsed_time` и status.

## Отклонённые варианты

- Прямой доступ браузера к VictoriaLogs отклонён из-за утечки endpoint и
  credentials, CORS и отсутствия server-side limits.
- Общий Python/TypeScript package отклонён: OpenAPI уже задаёт необходимый
  контракт без второго источника истины.
- Произвольные widgets и drag-and-drop layout отложены до подтверждения пользы
  фиксированного экрана.

## Последующее изменение

[ADR-0014](0014-workspace-source-and-table-contract.md) вводит каталог Sources
и пагинацию таблиц. Ограничение относится к размеру одного запроса, а не
общему количеству доступных через страницы событий. Позднее
[ADR-0034](0034-search-results-export.md) расширяет его до 10000.
