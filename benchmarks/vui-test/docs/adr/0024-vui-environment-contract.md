# ADR-0024: единый environment-контракт VUI

Дата: 10.09.2026. Статус: принято пользователем; заменяет имена из REQ-31 и
часть конфигурационного контракта ADR-0022.

## Контекст и решение

Product deployment перешёл на единый префикс `VUI_`. Backend читает каталог
источников из `VUI_SOURCES`, общие credentials basic-источников — из
`VUI_VICTORIA_LOGIN` и `VUI_VICTORIA_PASSWORD`, лимиты — из
`VUI_TIMEOUT_SECONDS`, `VUI_MAX_RESPONSE_BYTES`, `VUI_MAX_CONCURRENT` и
`VUI_MAX_QUEUED`, подключение каталога workspace — из `VUI_POSTGRES_*`.
Параметры Django runtime и уровня логов задаются через `VUI_DEBUG`,
`VUI_ALLOWED_HOSTS` и `VUI_LOG_LEVEL`; framework logging — через `LAMB_LOG_*`.

`VUI_SOURCES` обязателен и является единственным способом задать endpoint,
тип авторизации и tenant IDs источника. Общие credentials заполняют только
отсутствующие `login` и `password` basic-источника; значения внутри записи
источника имеют приоритет.

Явно пустые `VUI_VICTORIA_LOGIN` и `VUI_VICTORIA_PASSWORD` означают отсутствие
общих credentials. Это допустимо для открытого Source с `auth_kind: "none"`,
для которого backend не формирует `Authorization`; Source с `basic` сохраняет
требование полной пары credentials.

Старые `VICTORIALOGS_*`, одиночные параметры endpoint и зарезервированные
параметры Valkey не поддерживаются как aliases. Образ PostgreSQL выбирается
через `REGISTRY_IMAGE_POSTGRES`. Параметры публикации локального HTTP удалены
из environment-примера; пример фиксирован на loopback `127.0.0.1:8080`.

## Причины и последствия

Одинаковые имена в product deployment, приложении и локальных примерах
устраняют преобразование конфигурации между репозиториями. Обязательный каталог
исключает два конкурирующих способа описания Source. Обновление требует
одномоментно переименовать ключи до пересоздания backend; старое окружение
завершится явной ошибкой без чтения забытых credentials.

JSON-поля `login`, `password`, `account_id` и `project_id` не меняются.
Credentials остаются серверными секретами и не попадают во frontend,
workspace или диагностические сообщения.

## Последующее изменение

[ADR-0037](0037-optional-victorialogs-admission-control.md) разрешает явно
пустую пару `VUI_MAX_CONCURRENT=` и `VUI_MAX_QUEUED=`, отключающую локальные
общий семафор и очередь без изменения bounded defaults `4/8`.
[ADR-0038](0038-independent-aggregate-concurrency.md) отдельно добавляет
`VUI_MAX_CONCURRENT_AGGREGATES` с default `2`.
[ADR-0053](0053-backend-httpx-tls-verify.md) добавляет общую настройку
`VUI_HTTPX_VERIFY` с проверкой сертификатов по умолчанию.

## Проверка

Unit-тесты проверяют загрузку новых имён, приоритет credentials записи,
fallback общих credentials, маскирование секретов и отказ от старого
контракта. Contract-тесты сверяют Compose и оба environment-примера.

## Принятое целевое изменение

[ADR-0050](0050-application-access-control.md) и
[REQ-57](../../specs/057-access-control/spec.md) предусматривают перенос
источников, параметров поиска и лимитов в административный интерфейс.
Параметры запуска, подключения к БД, ключи и HTTPS остаются в deployment.
До реализации перехода environment-контракт этого ADR продолжает действовать;
старое окружение не объявляется заменённым одной фиксацией требования.
