"""Guard the Django and Lamb backend architecture boundaries."""

import json
import os
import subprocess
import sys
from pathlib import Path
from types import SimpleNamespace
from typing import Any, cast

from lamb.db.session import DeclarativeBase

from migrations.utils import migrations_discover
from modules.auth.models import AuthUser
from modules.core.models import Migration, SavedWorkspace
from modules.search.source_models import SearchSource
from modules.workspace.models import WorkspaceUserGrant
from vui import settings

ROOT = Path(__file__).resolve().parents[2]
BACKEND = ROOT / "backend"


def test_lamb_owns_sync_and_async_database_sessions() -> None:
    """Configure Lamb PostgreSQL drivers and request middleware centrally."""
    assert set(settings.LAMB_DB_CONFIG) == {"default", "replica"}
    targets = {"default": "read-write", "replica": "prefer-standby"}
    for database_name, target in targets.items():
        database = cast(dict[str, Any], settings.LAMB_DB_CONFIG[database_name])
        assert database["driver"] == "postgresql+psycopg"
        assert database["async_driver"] == "postgresql+asyncpg"
        assert database["engine_options"]["pool_size"] == 5
        assert database["engine_options"]["max_overflow"] == 5
        assert database["aengine_options"]["pool_size"] == 50
        assert database["aengine_options"]["max_overflow"] == 5
        for option_name in ("connect_options", "aconnect_options"):
            options = database[option_name]
            assert options(SimpleNamespace(multi_host=False), True, True) == {}
            assert options(SimpleNamespace(multi_host=True), True, True) == {
                "target_session_attrs": target
            }
    assert "lamb.middleware.db.LambSQLAlchemyMiddleware" in settings.MIDDLEWARE
    assert settings.LAMB_DEVICE_DEFAULT_LOCALE == "en_US"
    assert settings.LAMB_DEVICE_INFO_LOCALE_VALID_SEPS == ("_", "-")


def test_database_environment_supports_multiple_hosts_and_ports() -> None:
    """Parse PostgreSQL host and port environment values as Lamb lists."""
    environment = os.environ | {
        "VUI_POSTGRES_HOST": "db-1,db-2",
        "VUI_POSTGRES_PORT": "5432,5433",
    }
    output = subprocess.run(
        [
            sys.executable,
            "-c",
            (
                "from vui import settings; import json; "
                "print(json.dumps([settings.VUI_POSTGRES_HOST, "
                "settings.VUI_POSTGRES_PORT]))"
            ),
        ],
        cwd=BACKEND,
        env=environment,
        check=True,
        capture_output=True,
        text=True,
    )

    assert json.loads(output.stdout) == [["db-1", "db-2"], [5432, 5433]]


def test_victorialogs_admission_limits_can_be_disabled_independently() -> None:
    """Parse explicitly empty common and aggregate upstream limits."""
    environment = os.environ | {
        "VUI_MAX_CONCURRENT": "",
        "VUI_MAX_QUEUED": "",
        "VUI_MAX_CONCURRENT_AGGREGATES": "",
    }
    output = subprocess.run(
        [
            sys.executable,
            "-c",
            (
                "from vui import settings; import json; "
                "print(json.dumps([settings.VUI_MAX_CONCURRENT, "
                "settings.VUI_MAX_QUEUED, "
                "settings.VUI_MAX_CONCURRENT_AGGREGATES]))"
            ),
        ],
        cwd=BACKEND,
        env=environment,
        check=True,
        capture_output=True,
        text=True,
    )

    assert json.loads(output.stdout) == [None, None, None]


def test_aggregate_limit_keeps_its_independent_default() -> None:
    """Keep two aggregate slots when only the common limiter is disabled."""
    environment = os.environ | {
        "VUI_MAX_CONCURRENT": "",
        "VUI_MAX_QUEUED": "",
    }
    environment.pop("VUI_MAX_CONCURRENT_AGGREGATES", None)
    output = subprocess.run(
        [
            sys.executable,
            "-c",
            ("from vui import settings; print(settings.VUI_MAX_CONCURRENT_AGGREGATES)"),
        ],
        cwd=BACKEND,
        env=environment,
        check=True,
        capture_output=True,
        text=True,
    )

    assert output.stdout.strip() == "2"


def test_victorialogs_admission_limits_reject_mixed_mode() -> None:
    """Prevent an ambiguous queue configuration without a concurrency cap."""
    environment = os.environ | {
        "VUI_MAX_CONCURRENT": "",
        "VUI_MAX_QUEUED": "8",
    }
    output = subprocess.run(
        [sys.executable, "-c", "from vui import settings"],
        cwd=BACKEND,
        env=environment,
        check=False,
        capture_output=True,
        text=True,
    )

    assert output.returncode != 0
    assert "must both be None or positive integers" in output.stderr


def test_psycopg3_is_an_explicit_backend_dependency() -> None:
    """Select psycopg 3 even when Lamb also installs psycopg2."""
    project = (BACKEND / "pyproject.toml").read_text()
    lock = (BACKEND / "uv.lock").read_text()
    assert '"lamb[boost]"' in project
    assert 'rev = "v3.6.4"' in project
    assert '"psycopg[c]>=3.3.5"' in project
    assert 'name = "psycopg"' in lock
    assert 'name = "psycopg-c"' in lock
    assert 'name = "psycopg-binary"' not in lock
    assert 'name = "psycopg2-binary"' in lock


def test_django_settings_owns_environment_parsing() -> None:
    """Avoid a second settings object and implicit dotenv loading."""
    source = (BACKEND / "vui/settings.py").read_text()
    assert "dpath_value(" in source
    assert "os.environ" in source
    assert "pydantic_settings" not in source
    assert "BaseSettings" not in source
    assert "env_file" not in source


def test_all_database_models_use_the_shared_lamb_base() -> None:
    """Keep module-owned tables in the shared Lamb metadata."""
    for model in (
        SavedWorkspace,
        Migration,
        AuthUser,
        SearchSource,
        WorkspaceUserGrant,
    ):
        assert issubclass(model, DeclarativeBase)
    assert SavedWorkspace.__tablename__ == "vui_workspaces"
    assert Migration.__tablename__ == "vui_migrations"


def test_numbered_migrations_replace_alembic() -> None:
    """Expose ordered workspace and authentication migrations through Django."""
    discovered = migrations_discover()
    assert list(discovered) == [1, 2, 3, 4, 5]
    assert all(path.name == f"{number:03d}.py" for number, path in discovered.items())
    initial_sql = (BACKEND / "migrations/sql/001.sql").read_text()
    ownership_sql = (BACKEND / "migrations/sql/004.sql").read_text()
    assert "CREATE TABLE IF NOT EXISTS vui_workspaces" in initial_sql
    assert "CREATE UNIQUE INDEX" not in initial_sql
    assert "uq_vui_workspaces_legacy_title_ci" in ownership_sql
    assert "uq_vui_workspaces_owner_title_ci" in ownership_sql
    assert "lower(btrim(workspace ->> 'title'))" in ownership_sql
    assert "saved_workspaces" not in initial_sql
    assert "migrations.apps.MigrationsConfig" in settings.INSTALLED_APPS
    assert not (BACKEND / "vui/workspace/migrations").exists()
    assert not (BACKEND / "logging.json").exists()
    assert not (BACKEND / "vui/config.py").exists()
    assert not (BACKEND / "src").exists()
    assert not (BACKEND / "scripts").exists()


def test_application_middleware_is_declared_in_django_settings() -> None:
    """Keep the ASGI entrypoint free of a manually composed HTTP stack."""
    assert settings.MIDDLEWARE == [
        "modules.core.middleware.HttpMetricsMiddleware",
        "django.middleware.common.CommonMiddleware",
        "django_asgi_lifespan.middleware.LifespanStateMiddleware",
        "lamb.middleware.db.LambSQLAlchemyMiddleware",
        "modules.auth.middleware.AuthBoundaryMiddleware",
        "modules.workspace.middleware.WorkspaceCacheMiddleware",
        "lamb.middleware.rest.LambRestApiJsonMiddleware",
    ]
    assert "SameOriginMutationMiddleware" not in (BACKEND / "vui/asgi.py").read_text()


def test_backend_image_copies_the_complete_runtime_tree() -> None:
    """Keep project packages, migrations, and management commands in the image."""
    dockerfile = (BACKEND / "Dockerfile").read_text()
    assert "COPY . /app" in dockerfile
    assert "PYTHONPATH=/app" in dockerfile
    assert "PYTHONPATH=/app/src" not in dockerfile
    assert "build-essential git libpq-dev libpq5" in dockerfile
    assert "purge --yes --auto-remove build-essential git libpq-dev" in dockerfile


def test_backend_image_supports_the_locked_lamb_vcs_dependency() -> None:
    """Install the commit-pinned VCS package without impossible hash mode."""
    dockerfile = (BACKEND / "Dockerfile").read_text()
    assert "apt-get install --yes --no-install-recommends" in dockerfile
    assert "build-essential git libpq-dev libpq5" in dockerfile
    assert "apt-get purge --yes --auto-remove" in dockerfile
    assert "build-essential git libpq-dev" in dockerfile
    assert "--require-hashes" not in dockerfile


def test_granian_is_the_container_asgi_runtime() -> None:
    """Keep Granian installed for Compose while Uvicorn remains a dev tool."""
    project = (BACKEND / "pyproject.toml").read_text()
    assert '"granian[uvloop]>=' in project
    assert '"uvicorn>=' in project


def test_live_checks_are_integration_tests_not_management_commands() -> None:
    """Keep assertions in tests and management commands for operations only."""
    assert not (BACKEND / "modules/aggregation").exists()
    assert not (BACKEND / "modules/search/management").exists()
    assert not (BACKEND / "modules/search/victorialogs/management").exists()
    integration = BACKEND / "tests/integration"
    assert {
        "test_live_api.py",
        "test_aggregation_feedback_live.py",
        "test_aggregation_limits_live.py",
        "test_count_consistency_live.py",
    } <= {path.name for path in integration.glob("test_*.py")}


def test_only_http_capabilities_are_django_apps() -> None:
    """Keep vendor integrations out of the Django application registry."""
    assert "modules.core.apps.CoreConfig" in settings.INSTALLED_APPS
    assert "modules.search.apps.SearchConfig" in settings.INSTALLED_APPS
    assert "modules.workspace.apps.WorkspaceConfig" in settings.INSTALLED_APPS
    assert not any("victorialogs" in app for app in settings.INSTALLED_APPS)
    assert not (BACKEND / "modules/workspaces").exists()
    assert not (BACKEND / "modules/victorialogs").exists()
    assert not (BACKEND / "modules/search/victorialogs/apps.py").exists()
    assert not (BACKEND / "modules/search/adapters").exists()


def test_victorialogs_is_an_internal_search_client() -> None:
    """Keep the single source client internal without a generic adapter layer."""
    search = BACKEND / "modules/search"
    application_files = [
        path for path in search.rglob("*.py") if "victorialogs" not in path.parts
    ]
    assert all(
        "modules.search.victorialogs" not in path.read_text()
        for path in application_files
    )
    client = (search / "victorialogs/client.py").read_text()
    assert "class VictoriaLogsClient" in client
    assert "from modules.search.contracts import" in client
    assert not (search / "source.py").exists()


def test_runtime_routes_live_in_core_not_search() -> None:
    """Keep health and metrics out of the search HTTP capability."""
    search_urls = (BACKEND / "modules/search/urls.py").read_text()
    core_urls = (BACKEND / "modules/core/urls.py").read_text()
    assert "health" not in search_urls
    assert "metrics" not in search_urls
    assert "api/v1/health/live" in core_urls
    assert "api/v1/health/ready" in core_urls
    assert 'path("metrics"' in core_urls


def test_workspace_views_construct_the_request_repository_directly() -> None:
    """Keep test-only repository selection out of production application state."""
    views = (BACKEND / "modules/workspace/views.py").read_text()
    test_app = (BACKEND / "tests/asgi_app.py").read_text()
    assert "WorkspaceRepository(view.db_session)" in views
    assert "WorkspaceRepository(view.db_session, actor)" in views
    assert "repository_for" not in views
    assert not (BACKEND / "modules/workspace/utils.py").exists()
    assert "workspaces" not in test_app


def test_views_use_a_typed_search_registry_not_generic_application_state() -> None:
    """Keep runtime search lookup owned by search instead of a base view."""
    backend_sources = list((BACKEND / "modules").rglob("*.py"))
    source_text = "\n".join(path.read_text() for path in backend_sources)
    assert "VuiRestView" not in source_text
    assert "app_state" not in source_text
    assert not (BACKEND / "modules/search/utils.py").exists()
    assert (
        "class SearchRegistry" in (BACKEND / "modules/search/registry.py").read_text()
    )
    for relative in (
        "modules/core/views.py",
        "modules/search/views.py",
        "modules/workspace/views.py",
    ):
        assert "RestView" in (BACKEND / relative).read_text()
