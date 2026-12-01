"""Production Django ASGI entrypoint for VUI."""

import os

os.environ.setdefault("DJANGO_SETTINGS_MODULE", "vui.settings")

from django_asgi_lifespan.asgi import get_asgi_application

application = get_asgi_application()
