"""Safe HTTP responses and request checks for application authentication."""

from django.conf import settings
from django.http import HttpRequest, JsonResponse

SESSION_HEADER = "X-VUI-Session"


def auth_json(payload: dict[str, object], status: int = 200) -> JsonResponse:
    """Return an uncached response from the authentication boundary."""
    response = JsonResponse(payload, status=status)
    response["Cache-Control"] = "no-store"
    return response


def auth_error(status: int, code: str, message: str) -> JsonResponse:
    """Expose a stable error without request, cookie or database details."""
    return auth_json(
        {"error_code": 3001, "error_message": message, "error_details": {"code": code}},
        status,
    )


def session_changed() -> JsonResponse:
    """Reject an operation issued for a different browser session."""
    return auth_error(409, "AUTH_SESSION_CHANGED", "Сеанс в браузере изменился")


def allowed_write(request: HttpRequest) -> bool:
    """Require a same-origin client request for cookie-backed writes."""
    if request.headers.get("X-VUI-Request") != "1":
        return False
    origin = request.headers.get("Origin")
    if origin is None:
        return True
    expected = settings.VUI_AUTH_ORIGIN or f"{request.scheme}://{request.get_host()}"
    return origin == expected
