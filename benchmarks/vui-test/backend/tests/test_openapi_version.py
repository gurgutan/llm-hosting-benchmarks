"""Verify the checked documentation contract and release version."""

import json
import tomllib
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]


def test_documented_openapi_matches_release_version() -> None:
    """Keep the standalone OpenAPI artifact on the released version."""
    manifest = tomllib.loads((ROOT / "backend/pyproject.toml").read_text())
    frontend_manifest = json.loads((ROOT / "frontend/package.json").read_text())
    backend_module = (ROOT / "backend/vui/__init__.py").read_text()
    expected = (ROOT / "VERSION").read_text().strip()
    schema = json.loads((ROOT / "docs/generated/openapi.json").read_text())
    assert manifest["project"]["version"] == expected
    assert frontend_manifest["version"] == expected
    assert f'__version__ = "{expected}"' in backend_module
    assert schema["info"]["version"] == expected


def test_documented_openapi_describes_backend_version_endpoint() -> None:
    """Keep the runtime endpoint and its generated contract aligned."""
    schema = json.loads((ROOT / "docs/generated/openapi.json").read_text())
    assert schema["paths"]["/api/v1/version"]["get"]["operationId"] == "buildVersion"
    assert schema["paths"]["/api/v1/version"]["get"]["responses"]["200"]["content"][
        "application/json"
    ]["schema"] == {"$ref": "#/components/schemas/BuildVersionOutput"}
    assert schema["paths"]["/api/v1/version"]["get"]["responses"]["200"][
        "headers"
    ]["Cache-Control"]["schema"] == {"const": "no-store", "type": "string"}


def test_documented_openapi_has_no_backend_authentication_contract() -> None:
    """Keep external access control outside the backend API artifact."""
    schema = json.loads((ROOT / "docs/generated/openapi.json").read_text())
    assert "/api/v1/auth/check" not in schema["paths"]
    assert "security" not in schema
    assert "securitySchemes" not in schema.get("components", {})


def test_documented_errors_use_the_standard_lamb_shape() -> None:
    """Document the default Lamb error serializer without a custom envelope."""
    schema = json.loads((ROOT / "docs/generated/openapi.json").read_text())
    error_schema = schema["components"]["schemas"]["ErrorOutput"]
    assert set(error_schema["required"]) == {
        "error_code",
        "error_message",
        "error_details",
    }
    assert "ErrorDetailOutput" not in schema["components"]["schemas"]
