"""Root URL configuration for the VUI API."""

from django.urls import include, path

from modules.auth.admin import AdminAccessView
from modules.search.source_admin import SourceAdminView

urlpatterns = [
    path("api/v1/auth/", include("modules.auth.urls")),
    path("api/v1/admin/access", AdminAccessView, name="auth-admin-access"),
    path("api/v1/admin/search", SourceAdminView, name="search-admin"),
    path("api/v1/", include("modules.workspace.urls")),
    path("", include("modules.search.urls")),
    path("", include("modules.core.urls")),
]
