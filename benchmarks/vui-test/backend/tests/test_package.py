"""Tests for the VUI backend package boundary."""

import vui


def test_backend_package_is_importable() -> None:
    """Expose the backend package to its tests."""
    assert vui.__doc__ == "VUI backend package."
