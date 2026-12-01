# REQ-31: имена переменных окружения

Дата: 10.09.2026. Статус: реализовано; первоначальный контракт заменён
актуальным deployment-контрактом по [ADR-0024](../adr/0024-vui-environment-contract.md).

## Принятое требование

Backend и deployment используют единый набор имён:

| Назначение | Переменная |
| --- | --- |
| Каталог источников | `VUI_SOURCES` |
| Общий логин basic-источников | `VUI_VICTORIA_LOGIN` |
| Общий пароль basic-источников | `VUI_VICTORIA_PASSWORD` |
| Timeout upstream | `VUI_TIMEOUT_SECONDS` |
| Максимальный ответ upstream | `VUI_MAX_RESPONSE_BYTES` |
| Параллельные запросы | `VUI_MAX_CONCURRENT` |
| Очередь запросов | `VUI_MAX_QUEUED` |
| Параллельные агрегации | `VUI_MAX_CONCURRENT_AGGREGATES` |
| Django runtime | `VUI_DEBUG`, `VUI_ALLOWED_HOSTS` |
| Уровень логов | `VUI_LOG_LEVEL` |
| Lamb logging | `LAMB_LOG_JSON_ENABLE`, `LAMB_LOG_JSON_HIDE`, `LAMB_LOG_SQL_VERBOSE`, `LAMB_LOG_SQL_VERBOSE_THRESHOLD` |
| PostgreSQL | `VUI_POSTGRES_HOST`, `VUI_POSTGRES_PORT`, `VUI_POSTGRES_NAME`, `VUI_POSTGRES_USER`, `VUI_POSTGRES_PASS` |
| Образ PostgreSQL | `REGISTRY_IMAGE_POSTGRES` |

Политика проверки TLS при подключении к VictoriaLogs через `VUI_HTTPX_VERIFY`
определена в [REQ-58](../../specs/058-backend-httpx-tls/spec.md).

`VUI_SOURCES` обязателен. Endpoint, `auth_kind`, `account_id` и `project_id`
задаются только в его JSON-записях. Поля `login` и `password` записи остаются
необязательными: для basic-источника backend заполняет отсутствующее значение
из `VUI_VICTORIA_LOGIN` или `VUI_VICTORIA_PASSWORD`. Явное значение записи
имеет приоритет.

Обе общие переменные credentials могут быть явно пустыми: это означает
отсутствие общих credentials и поддерживает открытую VictoriaLogs при
`auth_kind: "none"`. Такой Source не получает заголовок `Authorization`.
`auth_kind: "basic"` по-прежнему требует полную пару credentials из записи
либо общего environment; неполная или отсутствующая пара отклоняется.

`VUI_POSTGRES_HOST` и `VUI_POSTGRES_PORT` принимают соответствующие друг другу
списки значений через запятую для multi-host PostgreSQL. Одиночные значения
задаются в том же формате без запятой.

`VUI_MAX_CONCURRENT` и `VUI_MAX_QUEUED` принимают положительные целые значения
либо одновременную пару явно пустых значений по
[ADR-0037](../adr/0037-optional-victorialogs-admission-control.md). Пустая пара
отключает общий семафор и локальную очередь; строка `None` поддерживается как
эквивалентный маркер. Если переменные
отсутствуют, сохраняются defaults `4/8`; смешанная пара и другие
неположительные или строковые значения недопустимы.

`VUI_MAX_CONCURRENT_AGGREGATES` независимо принимает положительное целое либо
пустое значение/`None` по [ADR-0038](../adr/0038-independent-aggregate-concurrency.md).
Отсутствующая переменная означает `2`. Для отключения общего и агрегатного
семафоров вместе все три значения оставляют пустыми.

## Удалённый контракт

Имена с префиксом `VICTORIALOGS_`, отдельные environment-поля одиночного
endpoint, резерв `VICTORIALOGS_VALKEY_*`, прежнее имя образа PostgreSQL и
параметры локальной публикации HTTP не поддерживаются. Старые имена не имеют
aliases и не должны присутствовать в актуальных environment-примерах.

Поля JSON-каталога не переименовываются. Credentials не передаются frontend,
не сохраняются в workspace и маскируются в ошибках конфигурации.

## Приёмка реализации

1. Backend загружает каталог, общие credentials, лимиты и runtime-настройки
   непосредственно из environment в Django settings.
2. DatabaseSettings и миграции используют только `VUI_POSTGRES_*`.
3. Compose, оба environment-примера и инструкции совпадают с product
   deployment по именам, не копируя его значения.
4. Тесты проверяют приоритет credentials записи, fallback общих credentials,
   маскирование секретов и отказ от старого контракта.
