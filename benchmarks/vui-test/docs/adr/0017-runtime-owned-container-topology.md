# ADR-0017: Runtime владеет topology контейнерных компонентов

## Статус

Принято 8 сентября 2026 года. Контракт логирования дополнен
[ADR-0018](0018-json-stdout-container-logging.md). Выбор server runtime изменён
[ADR-0031](0031-granian-container-runtime.md).

## Контекст

GitLab CI публикует отдельные backend и frontend образы в Harbor. Адрес
backend, внешний порт, health checks и способ маршрутизации зависят от среды:
локального Compose, серверного Compose или внешней платформы. Встраивание
команды backend и API-proxy во все образы связывало их с одной topology и
дублировало обязанности deployment-контура.

После отделения этих обязанностей прежние Compose-файлы стали неполными:
backend завершался без команды, а корневой frontend не направлял `/api` в
backend. Контракт образов и runtime должен быть явным и одинаково проверяемым.

## Решение

- Backend Dockerfile устанавливает locked production-зависимости в системный
  Python и копирует приложение, но не задаёт `CMD` и опубликованный порт.
- Frontend Dockerfile собирает SPA и включает базовую конфигурацию Nginx без
  знания backend или внешнего ingress.
- Compose и внешние платформы явно задают команду ASGI server, порты, health checks
  и edge routing.
- Локальный и серверный запуск используют `deploy/compose.yaml`. Он подключает
  `deploy/nginx.conf` для `/healthz`, `/api`, `/metrics` и SPA.
  Product deployment повторяет route и readiness contract своим внешним Nginx.
- Команды запуска передают `deploy/.env` и `deploy/.env.secrets` через
  явные параметры `--env-file`.
- Отсутствие `EXPOSE` не закрывает порт внутри контейнера; доступность задаётся
  сетями и публикацией портов runtime.

## Причины

- Один образ можно использовать в средах с разными ingress и security policy.
- Адрес внутреннего сервиса не вшивается во frontend-артефакт.
- Локальный и серверный запуск остаются воспроизводимыми через явный Compose.
- Production dependencies проверяются lock-файлом и hash-значениями без
  включения package manager в итоговый backend runtime.

## Последствия

- Backend-образ нельзя считать самостоятельно запускаемым без команды runtime.
- Запуск одного frontend-образа показывает SPA, но запросы API требуют внешней
  маршрутизации.
- Любой новый deployment-контур обязан повторить command, port, health и route
  contract; расхождение проверяется до публикации окружения.

## Проверка

- Из корня репозитория выполните
  `docker compose --env-file deploy/.env --env-file deploy/.env.secrets -f deploy/compose.yaml config --quiet`.
- Сборка обоих образов и проверка `/healthz` и `/api/v1/health/ready` через
  опубликованный frontend endpoint.
