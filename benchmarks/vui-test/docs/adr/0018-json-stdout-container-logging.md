# ADR-0018: JSON-логирование контейнеров только в stdout

## Статус

Принято 8 сентября 2026 года. Дополняет ADR-0017.
Часть о backend logging уточнена ADR-0027, server runtime — ADR-0031.

## Контекст

Контейнеры должны отдавать runtime- и access-логи внешней платформе через
console streams, не создавая собственных log-файлов. Каждая строка должна быть
самостоятельным JSON-объектом. В прежнем контуре Loguru сериализовал только
сообщения приложения в stderr, Uvicorn выводил startup и access logs обычным
текстом, а frontend отключал часть access logs. Production topology определяет
внешняя платформа.

Docker-драйвер `json-file` относится к хранению вывода платформой и создаёт
файлы на host. Компоненты не должны выбирать этот способ хранения за
эксплуатационный контур.

## Решение

- Backend logging теперь определяется ADR-0027; отдельный Loguru sink удалён.
- Единая `LOGGING` configuration находится в Django `vui/settings.py` и при
  импорте ASGI application настраивает стандартные Django и Lamb loggers до
  startup приложения. Отдельного runtime-файла логирования нет; Granian пишет
  собственные lifecycle-сообщения в console stream runtime.
- Frontend SPA и внешний production edge остаются на Nginx. Для HTTP access
  logs используется `log_format graylog_json escape=json`, вывод направляется
  в `/dev/stdout`. Фактические frontend и production edge binaries отклоняют
  параметр `json` у `error_log`, поэтому native errors остаются текстовыми в
  stdout без файлового sink.
- `deploy/compose.yaml` подключает `deploy/nginx.conf` для `/healthz`,
  `/api`, `/metrics` и SPA.
- Полный JSON для Nginx errors требует совместимого образа либо отдельного
  wrapper/collector; текущий runtime их не содержит.
- Compose не задаёт logging driver и политику хранения. Сбор, retention и
  доставка stdout принадлежат Docker daemon, Kubernetes или другой платформе.
- Request bodies, raw search query и Log Events в runtime/access logs не
  включаются.

## Причины

- Одинаковый построчный JSON можно принимать без эвристик для двух компонентов.
- В образах и mounted volumes нет log-файлов и лог-ротации приложения.
- Платформа может независимо выбирать ephemeral, journald или внешний collector.

## Последствия

- Базовый frontend-образ использует `frontend/nginx.conf`.
- `log_format` применяется к access log. Frontend и production edge используют
  поддерживаемый текстовый `error_log` в stdout. Entry point работает тихо.
- `docker compose logs` доступен только если выбранный Docker logging driver
  сохраняет или пересылает stdout. Эта настройка находится вне приложения.
- Backend в соответствии с ADR-0027 использует стандартный console stream
  `logging.StreamHandler` (`stderr`); Nginx access logs пишет в stdout. Оба
  потока состоят из самостоятельных JSON-объектов.
  Nginx error logs остаются текстовым исключением.

## Проверка

- Unit-тест JSON formatter backend и статического запрета файловых sinks.
- `nginx -t` для frontend и edge-конфигураций.
- Запуск контейнеров, HTTP-запрос к health/API/SPA и разбор backend stderr и
  Nginx stdout через JSON parser.
- Валидация `deploy/compose.yaml` по [ADR-0017](0017-runtime-owned-container-topology.md#проверка)
  и `make check`.

JSON access format подтверждается официальной документацией Nginx для
[`log_format ... escape=json`](https://nginx.org/en/docs/http/ngx_http_log_module.html#log_format).
