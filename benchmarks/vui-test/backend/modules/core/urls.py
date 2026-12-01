"""Django URL patterns for runtime health and metrics."""

from django.urls import path

from modules.core.views import BuildVersionView, LiveView, MetricsView, ReadyView

app_name = "core"
urlpatterns = [
    path("api/v1/version", BuildVersionView, name="build-version"),
    path("api/v1/health/live", LiveView, name="health-live"),
    path("api/v1/health/ready", ReadyView, name="health-ready"),
    path("metrics", MetricsView, name="metrics"),
]
