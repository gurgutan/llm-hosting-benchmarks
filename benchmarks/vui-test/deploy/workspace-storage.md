# Каталог workspace и контроль доступа: эксплуатация

При `VUI_AUTH_ENABLED=false` каталог записей без владельца общий для допущенных клиентов,
доступ задаёт внешняя платформа, а credentials источников находятся в environment.
После активации локального режима каталог разграничен, а БД также хранит
учётные записи, назначения и зашифрованные credentials источников. БД содержит
конфиденциальные настройки, включая пользовательские запросы; события и
результаты поиска не сохраняются.

## Запуск

Подготовьте локальные `deploy/.env` и `deploy/.env.secrets` по
[инструкции развёртывания](README.md#environment-и-секреты).
Задайте `VUI_POSTGRES_PASS`. Значений по умолчанию для пароля БД нет.
По умолчанию `VUI_AUTH_ENABLED=false`, поэтому приложение открывается без входа;
его listener ограничен loopback.

```bash
docker compose --env-file deploy/.env --env-file deploy/.env.secrets -f deploy/compose.yaml up -d --build
docker compose --env-file deploy/.env --env-file deploy/.env.secrets -f deploy/compose.yaml ps -a
```

Сначала поднимается PostgreSQL (текущий default — `postgres:17.11-trixie`).
`migrate` применяет миграции, затем одноразовый `activate` проверяет состояние
локального входа и выполняет первую активацию при включённом режиме.
После успешного завершения обоих сервисов стартует backend. PostgreSQL не публикует
порт хоста. Том `workspace_data` сохраняется при `down`; не выполняйте `down -v`
для рабочего каталога. Пароль PostgreSQL при первом запуске инициализирует кластер:
изменение environment у существующего тома само по себе пароль роли не меняет.
Migration service выполняет Django/Lamb-команду `migrations_apply`; состояние
нумерованных Python/SQL migrations хранится в таблице `vui_migrations`.
Миграции 001–005 создают каталог, RBAC, источники, назначения и лимит входа.
Штатный Compose оставляет внешний контроль доступа до явной активации ниже.

## Активация локального контроля доступа

Для обновления действующего dev или продуктового стенда используйте
[инструкцию миграции](local-auth-migration.md).

### Автоматическая активация

Для первого запуска с локальным входом установите `VUI_AUTH_ENABLED=true` в
`deploy/.env`. В `deploy/.env.secrets` задайте `VUI_AUTH_ADMIN_PASSWORD` длиной
12–256 символов, `VUI_AUTH_SECRET_KEY` и каталог `VUI_SOURCES`. Затем выполните
`make up` из корня репозитория. После миграций Compose создаст `admin` в пустом
каталоге пользователей, импортирует источники и запустит приложение без
запроса пароля. Уже активированная БД использует сохранённый пароль `admin`.
Для HTTPS и локальной HTTP-проверки задайте origin и cookies по правилам
ниже. При переходе с существующего каталога сначала выполните проверку
миграций и резервное копирование по ручной процедуре.

### Ручная активация

Оставьте `VUI_AUTH_ENABLED=false` до завершения импорта. Сохраните прежний
`VUI_SOURCES` и Basic credentials в
`deploy/.env.secrets` и подготовьте `VUI_AUTH_SECRET_KEY`.
[Ключ шифрования источников](#ключ-шифрования-источников)

Из корня проекта соберите общий образ `backend` и `migrate` и выполните
предварительную проверку. Для [готовых образов](README.md#образы) загрузите
backend и frontend по digest одного релиза с реализацией 057. В этом случае
выполните `vui_compose pull backend frontend` вместо `vui_compose build backend`.

```bash
vui_compose() {
  docker compose --env-file deploy/.env --env-file deploy/.env.secrets \
    -f deploy/compose.yaml "$@"
}

vui_compose build backend
vui_compose run --pull never --rm migrate python manage.py migrations_apply --check-only
```

Проверка использует те же параметры подключения, что и backend, проверяет
доступность БД для записи и ищет конфликты имён. Она выполняется без записи в
БД. При ошибке воспользуйтесь [диагностикой миграций](#диагностика-миграций).
Для существующего каталога остановите frontend и backend в окне обслуживания
и сделайте [резервную копию](#резервная-копия) перед любыми изменениями.

```bash
vui_compose stop frontend backend
```

Если проверка нашла конфликты названий и вы выбрали автоматическое
переименование, после проверки резервной копии выполните миграции с флагом.
Команда оставит название самой ранней записи, остальным добавит свободные
числовые суффиксы и увеличит их ревизию на 1. Длинное название укорачивается
до допустимой длины с учётом суффикса. ID и остальная конфигурация сохраняются.

```bash
vui_compose run --pull never --rm migrate \
  python manage.py migrations_apply --rename-conflicting-workspaces
```

Примените штатные миграции, затем запустите ручную активацию.
Повторный запуск миграций пропустит уже применённые номера.

```bash
vui_compose run --pull never --rm migrate
vui_compose run --pull never --rm --no-deps backend python manage.py auth_activate --login admin
```

При пустом каталоге команда запросит пароль без эха и создаст первого
локального администратора. Допустимая длина пароля составляет 12–256 символов.
Для автоматизации передавайте пароль из защищённого источника через stdin
с `docker compose run -T` и `auth_activate --password-stdin`. Если
администратор уже создан, укажите его логин. Создание первой учётной записи
и импорт выполняются в одной транзакции. Команда переносит источники и
лимиты, сохраняет ID источников, ID и ревизии workspace и назначает прежним
workspace владельца. Остальным пользователям доступ назначают явно.
После успешного импорта повторный запуск сохраняет текущее состояние и
сразу сообщает о завершённом переходе.

После успешной активации задайте `VUI_AUTH_ENABLED=true` в `deploy/.env`,
укажите внешний HTTPS origin, например `VUI_AUTH_ORIGIN=https://vui.example.internal`,
и сохраните `VUI_AUTH_COOKIE_SECURE=true`. Только для отдельной локальной
HTTP-проверки допустимо `VUI_AUTH_COOKIE_SECURE=false` с origin
`http://127.0.0.1:8080`. Пересоздайте backend
и frontend обычной командой `up -d`; затем войдите и назначьте нужный доступ
пользователям и группам. `VUI_SOURCES` после импорта не требуется локальному
режиму. Сохраните исходный каталог источников как секрет для возможного
отката. Внешний режим показывает только workspace без владельца. Для возврата
к прежнему общему каталогу используйте копию БД, сделанную до активации.
Источники и лимиты изменяются в VUI. Каждый worker подхватывает новую ревизию
при следующем запросе. Пароли и Basic credentials доступны в UI только для
ввода или замены. LDAP остаётся следующим этапом.

### Ключ шифрования источников

Сохраните действующий Fernet-ключ в `VUI_AUTH_SECRET_KEY`. При первой
настройке сгенерируйте отдельный ключ из 32 случайных байтов в base64url
и сохраните его отдельно от копии БД. Если секреты хранятся в файле,
следующая команда добавит ключ в подготовленный `deploy/.env.secrets`
и сохранит уже заданное значение.

```bash
chmod 600 deploy/.env.secrets
python3 - <<'PY'
import base64
import secrets
from pathlib import Path

path = Path('deploy/.env.secrets')
if any(line.startswith('VUI_AUTH_SECRET_KEY=') for line in path.read_text().splitlines()):
    raise SystemExit('VUI_AUTH_SECRET_KEY already exists; retain the existing key')
key = base64.urlsafe_b64encode(secrets.token_bytes(32)).decode('ascii')
with path.open('a') as file:
    file.write(f'\nVUI_AUTH_SECRET_KEY={key}\n')
PY
```

### Диагностика миграций

После сбоя запуска прочитайте журналы `migrate` и `activate`, пока контейнеры доступны.

```bash
docker compose --env-file deploy/.env --env-file deploy/.env.secrets -f deploy/compose.yaml logs migrate activate
```

**`can't open file '/app/manage.py'`.** Обновите образ по инструкции
активации. `migrate` и `backend` используют общий образ.

**`PostgreSQL rejected the application login`.** `pg_isready` проверяет, принимает ли
PostgreSQL подключения. Пароль проверяет `migrations_apply --check-only`.
Для существующего тома укажите действующий пароль роли в
`VUI_POSTGRES_PASS`. Если роль должна использовать текущий пароль из
`deploy/.env.secrets`, запустите PostgreSQL и задайте этот пароль через
интерактивный `psql`. Введите его дважды по запросу.

```bash
docker compose --env-file deploy/.env --env-file deploy/.env.secrets -f deploy/compose.yaml up -d --wait postgres
docker compose --env-file deploy/.env --env-file deploy/.env.secrets -f deploy/compose.yaml exec postgres \
  sh -c 'psql -X -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB" -c "\\password"'
```

**`Workspace title conflicts require … rename(s)`.** В ранних версиях каталога
одноимённые записи могли сохраниться до появления уникального индекса.
Миграция 004 сравнивает имена без учёта регистра и краевых пробелов. При
переименовании вручную следующий запрос покажет конфликтующие записи общего
каталога. Для старой установки Alembic подставьте `saved_workspaces` вместо
`vui_workspaces`.

```bash
docker compose --env-file deploy/.env --env-file deploy/.env.secrets -f deploy/compose.yaml exec -T postgres \
  sh -c 'psql -X -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB"' <<'SQL'
WITH names AS (
    SELECT id, workspace ->> 'title' AS title,
           count(*) OVER (PARTITION BY lower(btrim(workspace ->> 'title'))) AS occurrences
    FROM vui_workspaces
    WHERE workspace ->> 'title' IS NOT NULL
)
SELECT id, title
FROM names
WHERE occurrences > 1
ORDER BY lower(btrim(title)), id;
SQL
```

При ручном переименовании задайте уникальные названия после резервного
копирования и повторите предварительную проверку. Миграция перенесёт
единственный старый каталог `saved_workspaces` под именем `vui_workspaces`.
Если оба каталога существуют и `saved_workspaces` содержит записи, сначала
сверьте их на копии БД и определите, какие данные переносить.

## HTTPS

HTTP listener по умолчанию привязан к loopback. Для команды приложение должно
быть доступно через внешнюю платформу с HTTPS и сетевой защитой; в прежнем
режиме она также обеспечивает контроль доступа.
Для локальной проверки TLS используйте overlay. Задайте абсолютные пути
`VUI_TLS_CERT` и `VUI_TLS_KEY` на сертификат с цепочкой и закрытый ключ вне Git,
а также порт `VUI_HTTPS_PORT`; listener остаётся на loopback/8443.

```bash
docker compose --env-file deploy/.env --env-file deploy/.env.secrets -f deploy/compose.yaml -f deploy/compose.tls.yaml up -d --build
curl --cacert /path/to/ca.crt -I https://localhost:8443/
curl --cacert /path/to/ca.crt https://localhost:8443/api/v1/workspaces
```

При `VUI_AUTH_ENABLED=false` оба запроса возвращают 200 без входа в VUI;
в локальном режиме каталог без сеанса возвращает 401. Проверяйте сертификат,
не используйте `curl -k` в эксплуатации. Backend доступен только из внутренней
сети. Проверяйте origin браузера через HTTPS proxy и сетевую границу.

## Резервная копия

Команды выполняются из корня проекта. Используйте новый путь файла: `noclobber`
предотвращает случайную перезапись. `pg_dump` получает пароль локально внутри
контейнера, он не включается в аргументы процесса на хосте. Backup содержит
согласованный снимок без остановки приложения.

```bash
umask 077
set -o noclobber
docker compose --env-file deploy/.env --env-file deploy/.env.secrets -f deploy/compose.yaml exec -T postgres \
  sh -c 'PGPASSWORD="$POSTGRES_PASSWORD" pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" --format=custom --no-owner --no-acl' \
  > /secure/backups/vui-YYYYMMDD.dump
test -s /secure/backups/vui-YYYYMMDD.dump
```

Проверяйте exit code `pg_dump`; непустой файл сам по себе не доказывает успешный
backup. При ошибке файл не считается резервной копией. Храните копию вне Docker
host с ограниченным доступом, шифрованием и принятой политикой retention. После
активации в снимке находятся зашифрованные секреты источников, парольные хеши
и отпечатки сеансов. Для восстановления нужен соответствующий
`VUI_AUTH_SECRET_KEY`, который хранится отдельно от копии БД.

## Проверяемое восстановление

Сначала восстановите в новую пустую БД `vui_restore_check` того же PostgreSQL 17.
Это сохраняет рабочую БД и позволяет проверить содержимое до переключения.

```bash
docker compose --env-file deploy/.env --env-file deploy/.env.secrets -f deploy/compose.yaml exec -T postgres \
  sh -c 'PGPASSWORD="$POSTGRES_PASSWORD" createdb -U "$POSTGRES_USER" vui_restore_check'
docker compose --env-file deploy/.env --env-file deploy/.env.secrets -f deploy/compose.yaml exec -T postgres \
  sh -c 'PGPASSWORD="$POSTGRES_PASSWORD" pg_restore -U "$POSTGRES_USER" -d vui_restore_check --exit-on-error --no-owner --no-acl' \
  < /secure/backups/vui-YYYYMMDD.dump
```

Успешный restore обязан завершиться с кодом 0.

Если копия создана после активации локального режима, до запуска backend с
восстановленной БД отзовите восстановленные сеансы, чтобы старые cookies не
восстановили доступ. Команда действует только на `vui_restore_check`; все
пользователи восстановленного контура должны войти заново.

```bash
docker compose --env-file deploy/.env --env-file deploy/.env.secrets -f deploy/compose.yaml exec -T postgres \
  sh -c 'PGPASSWORD="$POSTGRES_PASSWORD" psql -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d vui_restore_check -c "DELETE FROM vui_auth_sessions"'
```

Восстановленный backend должен получить тот же ключ шифрования, который
использовался на момент backup; копия БД сама по себе его не содержит.

Для синтетической приёмки до backup создайте через UI два workspace, запишите
их имена, ID и revision. После restore и отзыва сеансов подключите изолированный
backend к `vui_restore_check`, примените миграции и проверьте GET каталога и
документов с разрешённым сеансом, если локальный режим включён. Сравните ID,
revision и весь документ; затем измените один workspace и проверьте конфликт
со старой ревизией. Не запускайте поиски по восстановленной рабочей копии в
неавторизованном контуре.

Для аварийного переключения остановите frontend/backend, задайте
`VUI_POSTGRES_NAME=vui_restore_check` в `deploy/.env` и пересоздайте
`migrate`, `activate` и backend, затем frontend. Исходная БД остаётся доступна для отката.
Переключение откатывает каталог к моменту backup; согласуйте потерю последующих
сохранений до остановки. Не удаляйте исходную БД или том до проверки восстановления.
