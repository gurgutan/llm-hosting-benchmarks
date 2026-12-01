"""Compose the production ASGI stack with deterministic test boundaries."""

from types import SimpleNamespace

from modules.search.registry import SearchRegistration, SearchRegistry
from vui.asgi import application


class InjectedApplication:
    """Attach deterministic services without starting external resources."""

    def __init__(self, search=None) -> None:
        registrations = (
            (SearchRegistration("victorialogs", "VictoriaLogs", search),)
            if search is not None
            else ()
        )
        self.state = SimpleNamespace(
            search_registry=SearchRegistry(registrations),
        )

    async def __call__(self, scope, receive, send) -> None:
        state = dict(scope.get("state", {}))
        state.update(vars(self.state))
        await application({**scope, "state": state}, receive, send)


def create_app(search=None) -> InjectedApplication:
    """Create an isolated application for transport contract tests."""
    return InjectedApplication(search=search)
