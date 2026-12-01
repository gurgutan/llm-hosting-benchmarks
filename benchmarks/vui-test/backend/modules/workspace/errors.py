"""Lamb API errors exposed by workspace endpoints."""

from enum import IntEnum, unique

from lamb.exc import ApiError


@unique
class WorkspaceErrorCode(IntEnum):
    """Reserve stable application error codes for the workspace catalogue."""

    NotFound = 2001
    Conflict = 2002
    Unavailable = 2003
    NameConflict = 2004
    Forbidden = 2005
    SourceMissing = 2006
    Unauthenticated = 2007


class WorkspaceMissingError(ApiError):
    """Report a catalogue entry that no longer exists."""

    _status_code = 404
    _app_error_code = WorkspaceErrorCode.NotFound
    _message = "Workspace не найден"


class WorkspaceConflictError(ApiError):
    """Report an optimistic revision conflict."""

    _status_code = 409
    _app_error_code = WorkspaceErrorCode.Conflict
    _message = "Workspace изменён другим клиентом; черновик сохранён"


class WorkspaceNameConflictError(ApiError):
    """Report that another catalogue entry already uses the workspace name."""

    _status_code = 409
    _app_error_code = WorkspaceErrorCode.NameConflict
    _message = "Workspace с таким именем уже существует"


class WorkspaceUnavailableError(ApiError):
    """Report a temporary catalogue database failure."""

    _status_code = 503
    _app_error_code = WorkspaceErrorCode.Unavailable
    _message = "Каталог workspace временно недоступен"

    def __init__(self) -> None:
        super().__init__(error_details={"retryable": True})


class WorkspaceForbiddenError(ApiError):
    """Report a missing functional permission without identifying an object."""

    _status_code = 403
    _app_error_code = WorkspaceErrorCode.Forbidden
    _message = "Действие с workspace недоступно"


class WorkspaceSourceMissingError(ApiError):
    """Report an unavailable source without disclosing configuration details."""

    _status_code = 400
    _app_error_code = WorkspaceErrorCode.SourceMissing
    _message = "Источник workspace не найден"


class WorkspaceUnauthenticatedError(ApiError):
    """Reject a protected request without a resolved active session."""

    _status_code = 401
    _app_error_code = WorkspaceErrorCode.Unauthenticated
    _message = "Сеанс недействителен"
