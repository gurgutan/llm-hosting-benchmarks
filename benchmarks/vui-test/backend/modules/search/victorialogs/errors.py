"""VictoriaLogs transport errors exposed through the search API."""

from modules.search.errors import SearchError


class VictoriaLogsError(SearchError):
    """Report a normalized VictoriaLogs client failure."""
