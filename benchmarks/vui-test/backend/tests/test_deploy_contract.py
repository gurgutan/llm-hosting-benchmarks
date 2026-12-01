"""Deployment contract tests for Compose and the migration script."""

import ast
import base64
import json
import os
import runpy
import subprocess
import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).parents[2]
DEPLOY = ROOT / "deploy"


def test_local_auth_migration_supports_python_3_9_syntax() -> None:
    """Parse the standalone migration script with the documented minimum grammar."""
    script = DEPLOY / "migrate-local-auth.py"
    ast.parse(
        script.read_text(encoding="utf-8"), filename=str(script), feature_version=(3, 9)
    )


@pytest.fixture
def migration_environment() -> dict[str, str]:
    """Provide a standalone backend environment for migration tests."""
    return {
        "VUI_AUTH_SECRET_KEY": base64.urlsafe_b64encode(bytes(32)).decode(),
        "VUI_AUTH_ADMIN_PASSWORD": "fixture-admin-password",
        "VUI_AUTH_ORIGIN": "https://vui.example",
        "VUI_POSTGRES_HOST": "pg-main",
        "VUI_POSTGRES_PORT": "5432",
        "VUI_POSTGRES_NAME": "fixture",
        "VUI_POSTGRES_USER": "fixture",
    }


def test_local_auth_migration_requires_browser_origin(
    migration_environment: dict[str, str],
) -> None:
    """Reject migration when neither the CLI nor Compose specifies the origin."""
    script = runpy.run_path(str(DEPLOY / "migrate-local-auth.py"))
    del migration_environment["VUI_AUTH_ORIGIN"]
    with pytest.raises(script["MigrationError"], match="--origin"):
        script["_inputs"]({"backend": {"environment": migration_environment}})


def test_local_auth_migration_accepts_tags_and_pins_pulled_images(
    monkeypatch: pytest.MonkeyPatch,
    migration_environment: dict[str, str],
) -> None:
    """Use the registry digests during migration when .env contains tags."""
    script = runpy.run_path(str(DEPLOY / "migrate-local-auth.py"))
    repository = "harbor.example:5443/project/vui"
    variables = script["IMAGE_VARIABLES"]
    pinned = {
        "backend": f"{repository}/backend@sha256:" + "a" * 64,
        "frontend": f"{repository}/frontend@sha256:" + "b" * 64,
    }
    images = {name: f"{repository}/{name}:dev" for name in variables}
    services: dict[str, dict[str, object]] = {
        name: {"image": image} for name, image in images.items()
    }
    services["backend"]["environment"] = migration_environment
    script["_inputs"](services)

    for name, variable in variables.items():
        monkeypatch.setenv(variable, images[name])

    def command_output(args: list[str], **_options: object) -> str:
        if args[:3] == ["docker", "image", "inspect"]:
            name = args[-1].rsplit("/", 1)[1].split(":")[0]
            return json.dumps(["other.example/copy@sha256:" + "c" * 64, pinned[name]])
        assert args == ["docker", "compose", "config", "--format", "json"]
        return json.dumps(
            {
                "services": {
                    name: {"image": os.environ[variable]}
                    for name, variable in variables.items()
                }
            }
        )

    monkeypatch.setattr(subprocess, "check_output", command_output)
    script["_pin_migration_images"](["docker", "compose"], services)
    assert {
        name: os.environ[variable] for name, variable in variables.items()
    } == pinned


@pytest.mark.parametrize(
    ("hosts", "ports", "primary_port"),
    [
        ("pg-main", "5432", 5432),
        ("pg-main,pg-replica", "5432", 5432),
        ("pg-replica,pg-main", "5433,5434", 5434),
    ],
)
def test_local_auth_migration_targets_the_primary_for_backup_and_migrations(
    monkeypatch: pytest.MonkeyPatch,
    migration_environment: dict[str, str],
    hosts: str,
    ports: str,
    primary_port: int,
) -> None:
    """Select the same endpoint for PostgreSQL tools and management commands."""
    script = runpy.run_path(str(DEPLOY / "migrate-local-auth.py"))
    migration_environment.update(VUI_POSTGRES_HOST=hosts, VUI_POSTGRES_PORT=ports)
    settings = script["_inputs"]({"backend": {"environment": migration_environment}})
    commands: list[list[str]] = []

    def run(args: list[str], **_options: object) -> None:
        commands.append(args)

    monkeypatch.setattr(subprocess, "run", run)
    compose = ["docker", "compose"]
    script["_pg"](compose, settings, "pg_dump", "--dbname", settings.database)
    script["_manage"](compose, settings, "migrations_apply", "--check-only")

    assert commands[0][2:7] == ["exec", "-T", "-e", f"PGPORT={primary_port}", "pg-main"]
    assert commands[1][-9:] == [
        "-e",
        "VUI_POSTGRES_HOST=pg-main",
        "-e",
        f"VUI_POSTGRES_PORT={primary_port}",
        "backend",
        "python",
        "manage.py",
        "migrations_apply",
        "--check-only",
    ]
    assert migration_environment["VUI_POSTGRES_HOST"] == hosts
    assert migration_environment["VUI_POSTGRES_PORT"] == ports


def test_local_auth_migration_expands_a_shared_backend_port() -> None:
    """Pass an explicit port per host to asyncpg at backend startup."""
    script = runpy.run_path(str(DEPLOY / "migrate-local-auth.py"))
    ports = subprocess.check_output(
        [
            sys.executable,
            "-c",
            script["BACKEND_START"],
            sys.executable,
            "-c",
            'import os; print(os.environ["VUI_POSTGRES_PORT"])',
        ],
        env={
            **os.environ,
            "VUI_POSTGRES_HOST": "pg-main,pg-replica",
            "VUI_POSTGRES_PORT": "5432",
        },
        text=True,
    )
    assert ports.strip() == "5432,5432"


def test_local_auth_migration_checks_nginx_from_the_backend_container(
    monkeypatch: pytest.MonkeyPatch,
    migration_environment: dict[str, str],
) -> None:
    """Check the deployed HTTP proxy using the browser's virtual host."""
    script = runpy.run_path(str(DEPLOY / "migrate-local-auth.py"))
    settings = script["_inputs"](
        {"backend": {"environment": migration_environment}}, "https://vui.example:8443"
    )
    commands: list[list[str]] = []

    def run(args: list[str], **_options: object) -> None:
        commands.append(args)

    monkeypatch.setattr(subprocess, "run", run)
    script["_start_application"](["docker", "compose"], settings, "admin")

    assert commands[-2][-1] == "nginx"
    assert commands[-1] == [
        "docker",
        "compose",
        "exec",
        "-T",
        "backend",
        "python",
        "-c",
        script["CHECK_NGINX"],
        "vui.example:8443",
    ]


def _service(compose: str, name: str, next_name: str | None = None) -> str:
    """Return one service block from the stable Compose example."""
    start = compose.index(f"\n  {name}:\n")
    end = compose.index(f"\n  {next_name}:\n", start) if next_name else len(compose)
    return compose[start:end]


def test_deploy_compose_keeps_product_image_and_startup_contract() -> None:
    """Keep image overrides and database readiness aligned with production."""
    compose = (DEPLOY / "compose.yaml").read_text()
    postgres = _service(compose, "postgres", "migrate")
    migrate = _service(compose, "migrate", "backend")
    backend = _service(compose, "backend", "activate")
    activate = _service(compose, "activate", "frontend")
    frontend_start = compose.index("  frontend:")
    frontend = compose[frontend_start : compose.index("\nnetworks:", frontend_start)]
    tls = (DEPLOY / "compose.tls.yaml").read_text()

    assert "${REGISTRY_IMAGE_POSTGRES:-postgres:17.11-trixie}" in postgres
    assert "ports:" not in postgres
    assert "workspace_data:/var/lib/postgresql/data" in postgres
    assert "condition: service_healthy" in migrate
    assert "python, manage.py, migrations_apply" in migrate
    assert "vui.asgi:application" in backend
    assert 'command: ["granian"' in backend
    assert '"${VUI_BACKEND_WORKERS_COUNT:-1}"' in backend
    assert '"--interface", "asgi"' in backend
    assert '"--backlog", "1024"' in backend
    assert '"--metrics", "--metrics-address", "0.0.0.0"' in backend
    assert "uvicorn" not in backend
    assert "logging.json" not in backend
    assert "${REGISTRY_IMAGE_VUI_BACKEND" in compose.partition("\nservices:")[0]
    for service in (migrate, activate, backend):
        assert "<<: *backend_image" in service
    assert "auth_activate, --login, admin, --startup" in activate
    assert "migrate:\n        condition: service_completed_successfully" in activate
    assert "activate:\n        condition: service_completed_successfully" in backend
    assert "VUI_AUTH_ADMIN_PASSWORD: ${VUI_AUTH_ADMIN_PASSWORD:-}" in activate
    assert compose.count("\n      VUI_AUTH_ADMIN_PASSWORD:") == 1
    assert "ports:" not in backend
    assert "${REGISTRY_IMAGE_VUI_FRONTEND" in frontend
    assert '"127.0.0.1:8080:8080"' in frontend
    assert "${REGISTRY_IMAGE_NGINX" in tls
    assert "VICTORIALOGS_" not in compose
    assert "VUI_SOURCES:" in backend
    assert "VUI_HTTPX_VERIFY: ${VUI_HTTPX_VERIFY-true}" in backend
    assert "${VUI_MAX_CONCURRENT-4}" in backend
    assert "${VUI_MAX_QUEUED-8}" in backend
    assert "${VUI_MAX_CONCURRENT_AGGREGATES-2}" in backend
    assert "${VUI_COUNT_DEADLINE_SECONDS-6}" in backend
    assert "VUI_POSTGRES_HOST:" in migrate


def test_deploy_environment_examples_separate_secrets() -> None:
    """Keep public settings and credentials in separate example files."""
    assert not (ROOT / ".env.example").exists()
    public = (DEPLOY / ".env.example").read_text()
    secrets = (DEPLOY / ".env.secrets.example").read_text()
    secret_names = {
        "VUI_VICTORIA_LOGIN",
        "VUI_VICTORIA_PASSWORD",
        "VUI_SOURCES",
        "VUI_POSTGRES_PASS",
        "VUI_AUTH_SECRET_KEY",
        "VUI_AUTH_ADMIN_PASSWORD",
    }

    for name in secret_names:
        assert f"{name}=" not in public
        assert f"{name}=" in secrets
    assert "VICTORIALOGS_" not in public + secrets
    assert "VUI_BIND_ADDRESS=" not in public + secrets
    assert "VUI_HTTP_PORT=" not in public + secrets
    assert "REGISTRY_IMAGE_POSTGRES=postgres:17.11-trixie" in public
    assert "REGISTRY_IMAGE_NGINX=" in public
    assert "VUI_BACKEND_WORKERS_COUNT=1" in public
    assert "VUI_HTTPX_VERIFY=true" in public
    assert "Only the three existing semaphores can be disabled" in public
    assert "VUI_MAX_CONCURRENT_AGGREGATES=2" in public
    assert "VUI_COUNT_DEADLINE_SECONDS=6" in public
    assert "API_WORKERS_COUNT" not in public


def test_nginx_only_routes_application_traffic() -> None:
    """Keep local routing independent of platform access control."""
    nginx = (DEPLOY / "nginx.conf").read_text()

    assert "auth_basic" not in nginx
    assert "auth_request" not in nginx
    assert "location = /_auth" not in nginx
    assert nginx.count('proxy_set_header Authorization "";') == 2


def test_make_targets_use_deploy_compose() -> None:
    """Use the shared Compose file and environment in both Make targets."""
    assert not (ROOT / "compose.yaml").exists()
    readme = (DEPLOY / "README.md").read_text()
    dry_run = subprocess.run(
        ["make", "--no-print-directory", "--dry-run", "up", "down"],
        cwd=ROOT,
        check=True,
        capture_output=True,
        text=True,
    )
    commands = dry_run.stdout.splitlines()
    compose = (
        "docker compose --env-file deploy/.env --env-file deploy/.env.secrets"
        " -f deploy/compose.yaml"
    )

    assert "--env-file .env --env-file .env.secrets" in readme
    assert f"{compose} up --build -d" in commands
    assert f"{compose} down" in commands
