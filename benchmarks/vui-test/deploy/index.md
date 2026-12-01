# Развёртывание

- [Переход dev и продуктового стенда на локальный вход](local-auth-migration.md).
- [Каталог workspace: запуск, HTTPS, backup и restore](workspace-storage.md).
- [Public environment example](.env.example) и
  [secret environment example](.env.secrets.example) — разделённые параметры.
- [Основной runbook](../docs/release-and-ci.md).
- [compose.yaml](compose.yaml) — общая конфигурация для локальной сборки
  и запуска из Harbor-образов. Задаёт сети, PostgreSQL, миграции и активацию
  локального входа перед backend.
- `compose.tls.yaml`, `tls.conf` — пример HTTPS edge с внешними сертификатами.
- `nginx.conf` — UI и API proxy локального контура.
