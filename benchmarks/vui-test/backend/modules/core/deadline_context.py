"""Expose the cause of cancellation without coupling transport to its caller."""

from collections.abc import Callable, Iterator
from contextlib import contextmanager
from contextvars import ContextVar

_EXPIRED: ContextVar[Callable[[], bool] | None] = ContextVar(
    "producer_deadline_expired", default=None
)


@contextmanager
def deadline_context(expired: Callable[[], bool]) -> Iterator[None]:
    """Expose a live owning timer probe through asynchronous cleanup."""
    token = _EXPIRED.set(expired)
    try:
        yield
    finally:
        _EXPIRED.reset(token)


def deadline_expired() -> bool:
    """Classify cancellation as deadline only with proof from its owning timer."""
    expired = _EXPIRED.get()
    return expired is not None and expired()
