"""Unit checks for normalized and non-plaintext login bucket identifiers."""

import hashlib

from modules.auth.login_limit import _login_bucket_key


def test_login_bucket_uses_the_authentication_normalization() -> None:
    """Equivalent login spellings consume the same bucket."""
    expected = f"login:{hashlib.sha256(b'strasse').hexdigest()}"
    assert _login_bucket_key("  Straße ") == expected
    assert _login_bucket_key("ＳＴＲＡＳＳＥ") == expected
    assert _login_bucket_key("strassf") != expected


def test_login_bucket_accepts_unpaired_surrogates_without_storing_input() -> None:
    """Unusual JSON strings still get a bounded non-plaintext bucket key."""
    assert len(_login_bucket_key("\ud800")) == 70
