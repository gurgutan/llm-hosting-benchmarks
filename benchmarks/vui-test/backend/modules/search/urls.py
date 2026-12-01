"""Django URL patterns for search endpoints."""

from django.urls import path

from modules.search.views import (
    AggregateView,
    ContextView,
    FieldsView,
    FieldValuesView,
    SearchExportView,
    SearchHitsView,
    SearchPageView,
    SearchView,
    SourcesView,
    StreamsView,
)

app_name = "search"
urlpatterns = [
    path("api/v1/sources", SourcesView, name="sources"),
    path("api/v1/streams", StreamsView, name="streams"),
    path("api/v1/search", SearchView, name="search"),
    path("api/v1/search/export", SearchExportView, name="search-export"),
    path("api/v1/search/page", SearchPageView, name="search-page"),
    path("api/v1/search/hits", SearchHitsView, name="search-hits"),
    path("api/v1/search/context", ContextView, name="search-context"),
    path("api/v1/search/fields", FieldsView, name="search-fields"),
    path("api/v1/search/field-values", FieldValuesView, name="search-field-values"),
    path("api/v1/search/aggregate", AggregateView, name="search-aggregate"),
]
