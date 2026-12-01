"""Django URL patterns for the shared workspace catalogue."""

from django.urls import path

from modules.workspace.views import (
    WorkspaceAccessView,
    WorkspaceCatalogView,
    WorkspaceDetailView,
    WorkspaceRecipientsView,
)

app_name = "workspace"
urlpatterns = [
    path("workspaces", WorkspaceCatalogView, name="catalogue"),
    path("workspaces/<uuid:identifier>", WorkspaceDetailView, name="detail"),
    path("workspaces/<uuid:identifier>/access", WorkspaceAccessView, name="access"),
    path(
        "workspaces/<uuid:identifier>/recipients",
        WorkspaceRecipientsView,
        name="recipients",
    ),
]
