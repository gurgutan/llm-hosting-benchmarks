#!/usr/bin/env python3
"""Migrate an existing VUI Compose project to local access."""

import argparse
import base64
import binascii
import fcntl
import json
import os
import re
import subprocess
import sys
import tempfile
from dataclasses import dataclass, field
from pathlib import Path
from urllib.parse import SplitResult, urlsplit
from uuid import uuid4

APP_SERVICES = ("backend", "frontend", "nginx")
IMAGE_VARIABLES = {
    "backend": "REGISTRY_IMAGE_VUI_BACKEND",
    "frontend": "REGISTRY_IMAGE_VUI_FRONTEND",
}
ENV_FILE = Path(".env")
OVERRIDE = Path(".env.vui-local-auth.compose.json")
NGINX_TEMPLATE = Path(".env.vui-local-auth.api-web.conf.template")
AUTH_KEY = "VUI_AUTH_SECRET_KEY"
ADMIN_PASSWORD = "VUI_AUTH_ADMIN_PASSWORD"
PG_LOGIN = (
    'export PGHOST=127.0.0.1 PGUSER="$POSTGRES_USER" PGPASSWORD="$POSTGRES_PASSWORD"; '
    'exec "$@"'
)
NGINX_BASIC = re.compile(
    r"(?m)^([ \t]*location /(?:api/)? \{\n)([ \t]*)"
    r"auth_basic_user_file[^\n]+;\n[ \t]*auth_basic[ \t]+\"User Access\";"
)

# The asyncpg dialect needs an explicit port for every host in a list.
BACKEND_START = """
import os, sys

hosts = [host for host in os.environ["VUI_POSTGRES_HOST"].split(",") if host]
ports = [port for port in os.environ["VUI_POSTGRES_PORT"].split(",") if port]
if len(hosts) > 1 and len(ports) == 1:
    os.environ["VUI_POSTGRES_PORT"] = ",".join(ports * len(hosts))
os.execvp(sys.argv[1], sys.argv[1:])
"""

CHECK_LOGIN = """
import http.client, json, sys
from http.cookies import SimpleCookie
from urllib.parse import urlsplit

origin, login = sys.argv[1:]
headers = {
    "Host": urlsplit(origin).netloc, "Origin": origin,
    "X-VUI-Request": "1", "Content-Type": "application/json",
}
connection = http.client.HTTPConnection("127.0.0.1", 8000, timeout=10)
payload = json.dumps({"login": login, "password": sys.stdin.read()})
connection.request("POST", "/api/v1/auth/login", payload, headers)
response = connection.getresponse()
if response.status != 200:
    sys.exit(f"VUI login returned HTTP {response.status}")
cookies = SimpleCookie()
for name, value in response.getheaders():
    if name.lower() == "set-cookie":
        cookies.load(value)
response.read()
if not cookies or any(not cookie["secure"] for cookie in cookies.values()):
    sys.exit("VUI did not return Secure session cookies")
headers["Cookie"] = "; ".join(f"{key}={cookie.value}" for key, cookie in cookies.items())
connection.request("GET", "/api/v1/workspaces", headers=headers)
response = connection.getresponse()
catalogue_status = response.status
response.read()
connection.request("POST", "/api/v1/auth/logout", headers=headers)
if connection.getresponse().status != 204 or catalogue_status != 200:
    sys.exit("Could not read the workspace catalogue or end the test session")
"""

CHECK_NGINX = """
import http.client, json, sys, time

headers = {"Host": sys.argv[1]}
for attempt in range(6):
    connection = http.client.HTTPConnection("nginx", 80, timeout=2)
    try:
        connection.request("GET", "/", headers=headers)
        page = connection.getresponse()
        page.read()
        connection.request("GET", "/api/v1/auth/session", headers=headers)
        response = connection.getresponse()
        payload = response.read()
        session = json.loads(payload) if response.status == 200 else None
        connection.request("GET", "/api/v1/workspaces", headers=headers)
        catalogue = connection.getresponse()
        status = f"страница {page.status}, сеанс {response.status}, каталог {catalogue.status}"
        if (
            page.status == 200
            and isinstance(session, dict)
            and session.get("enabled") is True
            and catalogue.status == 401
            and not catalogue.getheader("WWW-Authenticate")
        ):
            sys.exit(0)
    except (OSError, http.client.HTTPException, ValueError) as error:
        status = type(error).__name__
    finally:
        connection.close()
    if attempt < 5:
        time.sleep(2)
sys.exit(f"HTTP-проверка через nginx не прошла ({status}).")
"""


class MigrationError(Exception):
    """Report an actionable migration failure without printing secrets."""


@dataclass(frozen=True)
class Project:
    """The name and configuration files of the running deployment."""

    name: str
    files: list[Path]

    def compose(self) -> list[str]:
        """Build a Compose command that addresses this project."""
        command = ["docker", "compose", "--env-file", str(ENV_FILE), "-p", self.name]
        for path in self.files:
            command.extend(("-f", str(path)))
        return command


@dataclass(frozen=True)
class Settings:
    """Inputs for migrating the app database and testing local access."""

    origin: SplitResult
    password: bytes = field(repr=False)
    database: str
    role: str
    primary_port: int


def _capture(args):
    return subprocess.check_output(args, text=True, stderr=subprocess.PIPE).strip()


def _compose_run(compose, *args, check=True, **options):
    return subprocess.run([*compose, *args], check=check, **options)


def _one_off(compose, service, *args, environment=(), **options):
    flags = ["--rm", "-T", "--no-deps", "--pull", "never"]
    for assignment in environment:
        flags.extend(("-e", assignment))
    return _compose_run(compose, "run", *flags, service, *args, **options)


def _running_project(project_name):
    root = Path.cwd()
    container_ids = _capture(
        ["docker", "ps", "-q", "--filter", "label=com.docker.compose.service=pg-main"]
    ).splitlines()
    projects = []
    for container_id in container_ids:
        labels = json.loads(
            _capture(
                ["docker", "inspect", "-f", "{{json .Config.Labels}}", container_id]
            )
        )
        directory = labels.get("com.docker.compose.project.working_dir")
        name = labels.get("com.docker.compose.project")
        if (
            directory
            and Path(directory).resolve() == root
            and (not project_name or name == project_name)
        ):
            projects.append((name, labels["com.docker.compose.project.config_files"]))
    if len(projects) != 1:
        raise MigrationError(
            "Ожидался один запущенный pg-main в текущем checkout. При нескольких проектах укажите --project."
        )
    name, files = projects[0]
    paths = [Path(filename).resolve() for filename in files.split(",")]
    if paths[0] != root / "docker-compose.yml":
        raise MigrationError(
            "Первым Compose-файлом pg-main должен быть docker-compose.yml из текущего checkout."
        )
    return Project(name, [path for path in paths if path != OVERRIDE.resolve()])


def _primary_port(environment):
    hosts = [
        host for host in (environment.get("VUI_POSTGRES_HOST") or "").split(",") if host
    ]
    if "pg-main" not in hosts:
        raise MigrationError("Укажите pg-main в списке VUI_POSTGRES_HOST.")

    ports = [
        port for port in (environment.get("VUI_POSTGRES_PORT") or "").split(",") if port
    ]
    if len(ports) == 1:
        value = ports[0]
    elif len(ports) == len(hosts):
        value = ports[hosts.index("pg-main")]
    else:
        raise MigrationError(
            "Задайте один VUI_POSTGRES_PORT или по одному порту для каждого хоста."
        )
    try:
        port = int(value)
    except ValueError:
        port = 0
    if not 1 <= port <= 65535:
        raise MigrationError("Укажите корректный порт pg-main в VUI_POSTGRES_PORT.")
    return port


def _inputs(services, origin_url=None):
    environment = services["backend"]["environment"]
    secret = environment.get(AUTH_KEY, "")
    password = environment.get(ADMIN_PASSWORD, "")
    try:
        valid_key = len(base64.b64decode(secret, altchars=b"-_", validate=True)) == 32
    except (
        binascii.Error,
        ValueError,
        TypeError,
    ):
        valid_key = False
    if not valid_key:
        raise MigrationError(f"Задайте действительный Fernet-ключ в {AUTH_KEY} в .env.")
    if (
        not password
        or not 12 <= len(password) <= 256
        or re.search(r"[\r\n\0]", password)
    ):
        raise MigrationError(
            f"Задайте однострочный {ADMIN_PASSWORD} длиной 12–256 символов в .env."
        )
    origin = urlsplit(origin_url or environment.get("VUI_AUTH_ORIGIN") or "")
    if (
        origin.scheme != "https"
        or not origin.hostname
        or origin.path
        or origin.query
        or origin.fragment
        or origin.username is not None
        or origin.port == 0
    ):
        raise MigrationError(
            "Укажите HTTPS origin через --origin или VUI_AUTH_ORIGIN."
        )
    database = environment.get("VUI_POSTGRES_NAME")
    role = environment.get("VUI_POSTGRES_USER")
    if not database or not role:
        raise MigrationError(
            "Задайте VUI_POSTGRES_NAME и VUI_POSTGRES_USER в действующем .env."
        )
    return Settings(
        origin, password.encode(), database, role, _primary_port(environment)
    )


def _image_digest(image):
    if "@" in image:
        return image

    # A colon in the registry address is a port, so strip the tag from the last component.
    repository = (
        image.rsplit(":", 1)[0] if image.rfind(":") > image.rfind("/") else image
    )
    digests = (
        json.loads(
            _capture(
                [
                    "docker",
                    "image",
                    "inspect",
                    "--format",
                    "{{json .RepoDigests}}",
                    image,
                ]
            )
        )
        or []
    )
    for digest in digests:
        if digest.startswith(f"{repository}@"):
            return digest
    raise MigrationError(f"Docker не вернул digest загруженного образа {image}.")


def _pin_migration_images(compose, services):
    images = {name: _image_digest(services[name]["image"]) for name in IMAGE_VARIABLES}
    # Shell variables take precedence over .env for these Compose calls only.
    os.environ.update(
        {variable: images[name] for name, variable in IMAGE_VARIABLES.items()}
    )
    resolved = json.loads(_capture([*compose, "config", "--format", "json"]))[
        "services"
    ]
    for name, image in images.items():
        if resolved[name]["image"] != image:
            raise MigrationError(
                f"Compose должен использовать {IMAGE_VARIABLES[name]} для образа {name}."
            )
        print(f"{name}: {image}", flush=True)


def _write_atomic(path, data, mode=0o600):
    with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as output:
        temporary = Path(output.name)
        try:
            output.write(data)
            output.close()
            temporary.chmod(mode)
            temporary.replace(path)
        finally:
            temporary.unlink(missing_ok=True)


def _configure(services, origin):
    templates = next(
        volume["source"]
        for volume in services["nginx"]["volumes"]
        if volume["type"] == "bind" and volume["target"] == "/etc/nginx/templates"
    )
    source = Path(templates) / "api-web.conf.template"
    updated, count = NGINX_BASIC.subn(r"\1\2auth_basic off;", source.read_text())
    if count != 2:
        raise MigrationError(
            "В шаблоне Nginx ожидаются блоки / и /api/ со штатным Basic Auth."
        )
    overlay = {
        name: {"environment": {AUTH_KEY: "", ADMIN_PASSWORD: ""}} for name in services
    }
    backend = overlay["backend"]
    backend["environment"].update(
        {
            AUTH_KEY: "${VUI_AUTH_SECRET_KEY:?Set VUI_AUTH_SECRET_KEY}",
            "VUI_AUTH_ENABLED": "true",
            "VUI_AUTH_ORIGIN": origin.geturl(),
            "VUI_AUTH_COOKIE_SECURE": "true",
        }
    )
    backend["command"] = [
        "python",
        "-c",
        BACKEND_START,
        "granian",
        "--host",
        "0.0.0.0",
        "--port",
        "8000",
        "--workers",
        "${VUI_BACKEND_WORKERS_COUNT:-1}",
        "--interface",
        "asgi",
        "vui.asgi:application",
        "--backlog",
        "1024",
        "--metrics",
        "--metrics-address",
        "0.0.0.0",
    ]
    backend["healthcheck"] = {
        "test": [
            "CMD",
            "python",
            "-c",
            "import http.client, sys; "
            "connection = http.client.HTTPConnection('127.0.0.1', 8000, timeout=2); "
            "connection.request('GET', '/api/v1/health/ready', headers={'Host': sys.argv[1]}); "
            "sys.exit(connection.getresponse().status != 200)",
            origin.netloc,
        ]
    }
    overlay["frontend"]["healthcheck"] = {
        "test": ["CMD", "wget", "--quiet", "--spider", "http://127.0.0.1/"],
    }
    overlay["nginx"]["volumes"] = [
        {
            "type": "bind",
            "source": f"./{NGINX_TEMPLATE}",
            "read_only": True,
            "target": "/etc/nginx/templates/api-web.conf.template",
        }
    ]
    _write_atomic(NGINX_TEMPLATE, updated.encode(), mode=0o644)
    _write_atomic(OVERRIDE, json.dumps({"services": overlay}, indent=2).encode())
    return source


def _save_rollback(project, services, backup, template, original_env):
    base = project.compose()
    (backup / ".env").write_bytes(original_env)
    (backup / template.name).write_bytes(template.read_bytes())
    (backup / "project.json").write_text(
        json.dumps(
            {
                "name": project.name,
                "compose_files": [str(path) for path in project.files],
            },
            indent=2,
        )
    )
    for index, path in enumerate(project.files):
        (backup / f"{index}-{path.name}").write_bytes(path.read_bytes())
    rollback = {
        name: {"environment": {AUTH_KEY: "", ADMIN_PASSWORD: ""}} for name in services
    }
    for service in APP_SERVICES:
        containers = _capture([*base, "ps", "--all", "--quiet", service]).splitlines()
        if len(containers) != 1:
            raise MigrationError(f"Для отката нужен один исходный контейнер {service}.")
        image = _capture(["docker", "inspect", "-f", "{{.Image}}", containers[0]])
        tag = f"vui-local-auth-rollback/{service}:{backup.name}"
        subprocess.run(["docker", "image", "tag", image, tag], check=True)
        rollback[service]["image"] = tag
    (backup / "rollback.compose.json").write_text(
        json.dumps({"services": rollback}, indent=2)
    )


def _pg(compose, settings, *args, **options):
    pg_login = [
        "exec",
        "-T",
        "-e",
        f"PGPORT={settings.primary_port}",
        "pg-main",
        "sh",
        "-ec",
        PG_LOGIN,
        "pg-main",
    ]
    return _compose_run(compose, *pg_login, *args, **options)


def _verify_restore(compose, dump, settings):
    restore_db = f"vui_auth_restore_{uuid4().hex[:16]}"
    psql = ["psql", "-X", "-v", "ON_ERROR_STOP=1"]
    timescale = _pg(
        compose,
        settings,
        *psql,
        "-At",
        "--dbname",
        settings.database,
        "-c",
        "SELECT extversion FROM pg_extension WHERE extname = 'timescaledb'",
        stdout=subprocess.PIPE,
        text=True,
    ).stdout.strip()
    _pg(
        compose,
        settings,
        "createdb",
        "--template=template0",
        "--owner",
        settings.role,
        restore_db,
    )
    try:
        target = [*psql, "--dbname", restore_db]
        if timescale:
            _pg(
                compose,
                settings,
                *target,
                "-v",
                f"extension_version={timescale}",
                input=b"CREATE EXTENSION timescaledb VERSION :'extension_version';\nSELECT timescaledb_pre_restore();\n",
                stdout=subprocess.DEVNULL,
            )
        with dump.open("rb") as archive:
            restore = ["pg_restore", "--exit-on-error", "--dbname", restore_db]
            _pg(compose, settings, *restore, stdin=archive)
        if timescale:
            _pg(
                compose,
                settings,
                *target,
                "-c",
                "SELECT timescaledb_post_restore()",
                stdout=subprocess.DEVNULL,
            )
        _pg(
            compose,
            settings,
            *target,
            "-v",
            f"app_role={settings.role}",
            input=(
                b'SET ROLE :"app_role";\n'
                b"SELECT format('SELECT 1 FROM %s LIMIT 1', relation) "
                b"FROM (VALUES (to_regclass('public.vui_workspaces')), "
                b"(to_regclass('public.saved_workspaces'))) AS tables(relation) "
                b"WHERE relation IS NOT NULL \\gexec\n"
            ),
            stdout=subprocess.DEVNULL,
        )
    finally:
        _pg(compose, settings, "dropdb", "--if-exists", "--force", restore_db)


def _persist_project(project, original_env):
    config_files = [
        os.path.relpath(path) for path in [*project.files, OVERRIDE.resolve()]
    ]
    compose_file = ":".join(config_files).replace("'", "\\'")
    block = (
        f"\n# VUI local authentication\nCOMPOSE_FILE='{compose_file}'\n"
        f"COMPOSE_PROJECT_NAME={project.name}\n"
    ).encode()
    if ENV_FILE.read_bytes() != original_env:
        raise MigrationError(
            ".env изменён во время миграции. Проверьте файл перед повтором."
        )
    if not original_env.endswith(block):
        _write_atomic(ENV_FILE.resolve(), original_env + block)


def _manage(compose, settings, *args, **options):
    environment = (
        "VUI_POSTGRES_HOST=pg-main",
        f"VUI_POSTGRES_PORT={settings.primary_port}",
    )
    _one_off(
        compose,
        "backend",
        "python",
        "manage.py",
        *args,
        environment=environment,
        **options,
    )


def _start_application(compose, settings, login):
    up = ["up", "--no-deps", "--pull", "never", "--wait", "--wait-timeout", "120"]
    _compose_run(compose, *up, "backend", "frontend")
    login_check = ["exec", "-T", "backend", "python", "-c", CHECK_LOGIN]
    _compose_run(
        compose, *login_check, settings.origin.geturl(), login, input=settings.password
    )
    _one_off(compose, "nginx", "nginx", "-t")
    _compose_run(compose, *up, "nginx")
    _compose_run(
        compose,
        "exec",
        "-T",
        "backend",
        "python",
        "-c",
        CHECK_NGINX,
        settings.origin.netloc,
    )


def _switch(project, compose, settings, login, backup, original_env):
    base = project.compose()
    running = set(
        _capture([*base, "ps", "--status", "running", "--services"]).splitlines()
    )
    active_app = [service for service in APP_SERVICES if service in running]
    writes_started = False
    try:
        print(
            "Остановка приложения, резервная копия и пробное восстановление.",
            flush=True,
        )
        _compose_run(base, "stop", "nginx", "frontend", "backend")
        dump = backup / "workspace.dump"
        with dump.open("xb") as archive:
            dump_args = ["pg_dump", "--format=custom", "--dbname", settings.database]
            _pg(compose, settings, *dump_args, stdout=archive)
        _verify_restore(compose, dump, settings)
        _manage(compose, settings, "migrations_apply", "--check-only")

        print("Миграции, активация и проверка входа.", flush=True)
        writes_started = True
        _manage(compose, settings, "migrations_apply")
        _manage(
            compose,
            settings,
            "auth_activate",
            "--login",
            login,
            "--password-stdin",
            input=settings.password + b"\n",
        )
        _start_application(compose, settings, login)
        _persist_project(project, original_env)
    except (
        OSError,
        ValueError,
        subprocess.SubprocessError,
        MigrationError,
        KeyboardInterrupt,
    ):
        if writes_started:
            _compose_run(compose, "stop", "nginx", check=False)
            print(
                f"Схема могла измениться. Для отката используйте {backup}.",
                file=sys.stderr,
            )
        elif active_app:
            _compose_run(base, "start", *active_app, check=False)
        raise


def _migrate(args):
    original_env = ENV_FILE.read_bytes()
    ENV_FILE.chmod(0o600)
    project = _running_project(args.project)
    base = project.compose()
    services = json.loads(_capture([*base, "config", "--format", "json"]))["services"]
    if not {"pg-main", *APP_SERVICES}.issubset(services):
        raise MigrationError(
            "В Compose-проекте ожидаются сервисы pg-main, backend, frontend и nginx."
        )
    settings = _inputs(services, args.origin)
    pg_environment = ["exec", "-T", "pg-main", "sh", "-ec"]
    running_database = _capture(
        [*base, *pg_environment, 'printf "%s" "$VUI_POSTGRES_NAME"']
    )
    if settings.database != running_database:
        raise MigrationError(
            "VUI_POSTGRES_NAME в .env не совпадает с БД действующего pg-main."
        )
    template = _configure(services, settings.origin)
    compose = [*base, "-f", str(OVERRIDE)]
    _capture([*compose, "config", "--quiet"])
    args.backup_dir.mkdir(mode=0o700, parents=True, exist_ok=True)
    backup = Path(
        tempfile.mkdtemp(prefix="vui-before-local-auth-", dir=args.backup_dir.resolve())
    )
    print(f"Проект {project.name}. Файлы для отката и дамп: {backup}", flush=True)
    _save_rollback(project, services, backup, template, original_env)
    _compose_run(compose, "pull", *IMAGE_VARIABLES)
    _pin_migration_images(compose, services)
    _manage(compose, settings, "migrations_apply", "--check-only")
    _switch(project, compose, settings, args.admin_login, backup, original_env)
    print(
        f"Локальный вход проверен внутри стенда. Откройте {settings.origin.geturl()} в браузере. "
        f"Резервная копия сохранена в {backup}"
    )


def main():
    """Read options and run the migration once for this checkout."""
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--backup-dir",
        type=Path,
        default=Path(".env.vui-local-auth-backups"),
        help="Directory for the database dump and rollback configuration",
    )
    parser.add_argument("--project", help="Name of the running Compose project")
    parser.add_argument("--origin", help="HTTPS origin used by the browser")
    parser.add_argument(
        "--admin-login", default="admin", help="Local administrator login"
    )
    args = parser.parse_args()
    os.umask(0o077)
    for key in (AUTH_KEY, ADMIN_PASSWORD, "VUI_AUTH_ORIGIN", *IMAGE_VARIABLES.values()):
        os.environ.pop(key, None)
    try:
        with Path(".env.vui-local-auth.lock").open("a") as lock:
            try:
                fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
            except BlockingIOError:
                raise MigrationError(
                    "Миграция в этом checkout уже выполняется."
                ) from None
            _migrate(args)
    except MigrationError as error:
        print(str(error), file=sys.stderr)
        return 1
    except (
        KeyError,
        ValueError,
        StopIteration,
        OSError,
        subprocess.SubprocessError,
        KeyboardInterrupt,
    ):
        print(
            "Миграция остановлена. Проверьте Docker, Compose, .env и вывод последнего шага.",
            file=sys.stderr,
        )
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
