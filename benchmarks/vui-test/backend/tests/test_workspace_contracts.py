"""Verify strict workspace configuration storage contracts."""

import json
from copy import deepcopy
from pathlib import Path

import pytest
from pydantic import ValidationError

from modules.workspace.contracts import WorkspaceDocument
from modules.workspace.schemas import CreateWorkspaceInput, UpdateWorkspaceInput


def workspace_document():
    """Return a synthetic workspace with a table and an aggregation."""
    return {
        "schemaVersion": 1,
        "workspaceId": "draft",
        "title": "Example",
        "sourceId": "sample",
        "query": "*",
        "timeRange": {"preset": "15m", "startIso": None, "endIso": None},
        "refreshPolicy": "off",
        "fieldProfiles": [
            {
                "fieldName": "_time",
                "displayName": "Time",
                "observedKind": "timestamp",
                "usageKind": "timestamp",
                "formatterHint": None,
                "unit": None,
                "visible": True,
                "order": 0,
                "allowedAggregators": ["count", "min", "max"],
            }
        ],
        "widgets": [
            {
                "id": "table",
                "kind": "message_table",
                "title": "Messages",
                "layout": {"x": 0, "y": 0, "w": 12, "h": 4},
                "query": {"filterClause": "", "limit": 100},
                "columns": ["_time"],
                "showMessageInNewRow": True,
                "sortField": "_time",
                "sortDirection": "descending",
            },
            {
                "id": "count",
                "kind": "aggregation",
                "title": "Count",
                "layout": {"x": 0, "y": 4, "w": 12, "h": 4},
                "query": {"filterClause": "", "limit": None},
                "data": {
                    "groupings": [],
                    "metrics": [
                        {
                            "id": "m",
                            "aggregator": "count",
                            "fieldName": None,
                            "percentile": None,
                            "displayName": None,
                        }
                    ],
                    "sort": [],
                    "rowLimit": None,
                },
                "visualization": {"kind": "single_number", "unit": None},
            },
        ],
    }


def test_workspace_roundtrip_preserves_omitted_optional_fields():
    """Storage must not materialize previously absent optional keys."""
    document = workspace_document()
    parsed = WorkspaceDocument.model_validate(document)
    assert parsed.model_dump(mode="json", exclude_unset=True) == document
    assert (
        WorkspaceDocument.model_validate_json(
            parsed.model_dump_json(exclude_unset=True)
        )
        == parsed
    )


def test_workspace_roundtrip_preserves_explicit_message_column():
    """Keep the selected column and widths while leaving legacy documents intact."""
    document = workspace_document()
    document["fieldProfiles"].append({
        **document["fieldProfiles"][0],
        "fieldName": "_msg",
        "displayName": "Message",
        "observedKind": "string",
        "usageKind": "string",
        "allowedAggregators": ["count"],
        "order": 1,
    })
    document["widgets"][0].update({
        "columns": ["_time", "_msg"],
        "messageColumnSelected": True,
        "columnWidths": {"_msg": 240},
    })
    parsed = WorkspaceDocument.model_validate(document)
    assert parsed.model_dump(mode="json", exclude_unset=True) == document


def test_openapi_documents_optional_message_selection():
    """Expose the optional, boolean workspace field without requiring it."""
    schema_path = Path(__file__).resolve().parents[2] / "docs/generated/openapi.json"
    table = json.loads(schema_path.read_text())["components"]["schemas"]["MessageTableWidgetSpec"]
    assert table["properties"]["messageColumnSelected"]["type"] == "boolean"
    assert "messageColumnSelected" not in table["required"]


@pytest.mark.parametrize("selected", [1, "true", None, True])
def test_message_column_selection_rejects_invalid_marker(selected):
    """Require a boolean marker and a selected _msg when it is true."""
    document = workspace_document()
    document["widgets"][0]["messageColumnSelected"] = selected
    with pytest.raises(ValidationError):
        WorkspaceDocument.model_validate(document)


def test_workspace_roundtrip_preserves_precise_relative_range():
    """Store two relative offsets without materializing legacy preset fields."""
    document = workspace_document()
    document["timeRange"] = {
        "preset": None,
        "startIso": None,
        "endIso": None,
        "relativeFrom": "5m",
        "relativeUntil": "2m",
    }
    parsed = WorkspaceDocument.model_validate(document)
    assert parsed.model_dump(mode="json", exclude_unset=True) == document

    document["timeRange"]["relativeUntil"] = "now"
    parsed = WorkspaceDocument.model_validate(document)
    assert parsed.model_dump(mode="json", exclude_unset=True) == document


@pytest.mark.parametrize(
    "path",
    [
        (),
        ("timeRange",),
        ("fieldProfiles", 0),
        ("widgets", 0),
        ("widgets", 1, "data"),
        ("widgets", 1, "visualization"),
    ],
)
@pytest.mark.parametrize("key", ["credentials", "results", "logs"])
def test_unknown_properties_are_rejected_recursively(path, key):
    """Runtime data and credential containers cannot enter any schema level."""
    document = workspace_document()
    target = document
    for part in path:
        target = target[part]
    target[key] = "private-sentinel"
    with pytest.raises(ValidationError) as error:
        WorkspaceDocument.model_validate(document)
    assert "private-sentinel" not in str(error.value)


@pytest.mark.parametrize(
    "path,value",
    [
        (("widgets", 0, "layout", "x"), True),
        (("widgets", 0, "query", "limit"), "100"),
        (("widgets", 0, "columns"), ["unknown"]),
        (("widgets", 0, "columnWidths"), {"_time": 144}),
        (("widgets", 0, "showMessageInNewRow"), 1),
        (("widgets", 1, "data", "metrics", 0, "fieldName"), "_time"),
        (
            ("widgets", 1, "data", "sort"),
            [{"targetId": "unknown", "direction": "ascending"}],
        ),
        (("fieldProfiles", 0, "allowedAggregators"), ["sum"]),
        (("title",), "  "),
        (("streamIds",), ["same", "same"]),
        (
            ("timeRange",),
            {"preset": None, "startIso": "2026-01-02", "endIso": "2026-01-01"},
        ),
        (
            ("timeRange",),
            {
                "preset": None,
                "startIso": None,
                "endIso": None,
                "relativeFrom": "2m",
                "relativeUntil": "5m",
            },
        ),
        (("query",), "q" * 65537),
        (("schemaVersion",), True),
        (("schemaVersion",), 1.0),
    ],
)
def test_invalid_values_and_references_are_rejected(path, value):
    """Validate configuration semantics rather than accepting arbitrary JSON."""
    document = workspace_document()
    target = document
    for part in path[:-1]:
        target = target[part]
    target[path[-1]] = value
    with pytest.raises(ValidationError):
        WorkspaceDocument.model_validate(document)


def test_widget_limit_is_enforced():
    """Reject oversized widget collections even with unique identifiers."""
    document = workspace_document()
    widget = document["widgets"][0]
    document["widgets"] = [dict(deepcopy(widget), id=str(index)) for index in range(7)]
    with pytest.raises(ValidationError):
        WorkspaceDocument.model_validate(document)


def test_revision_is_required_positive_and_strict():
    """Updates must carry an integer optimistic concurrency revision."""
    document = workspace_document()
    assert CreateWorkspaceInput(workspace=document).workspace.title == "Example"
    for revision in (None, 0, -1, True, "1"):
        with pytest.raises(ValidationError):
            UpdateWorkspaceInput.model_validate(
                {"workspace": document, "revision": revision}
            )
