"""Configure Django before backend test modules import Lamb database types."""

import os

os.environ.setdefault("VUI_POSTGRES_HOST", "localhost")
os.environ.setdefault("VUI_POSTGRES_PORT", "5432")
os.environ.setdefault("VUI_POSTGRES_NAME", "vui_test")
os.environ.setdefault("VUI_POSTGRES_USER", "vui_test")
os.environ.setdefault("VUI_POSTGRES_PASS", "synthetic-password")
os.environ.setdefault(
    "VUI_SOURCES",
    '[{"id":"victorialogs","name":"VictoriaLogs",'
    '"base_url":"http://victorialogs.test","auth_kind":"none"}]',
)
os.environ.setdefault("DJANGO_SETTINGS_MODULE", "vui.settings")
