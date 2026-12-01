"""Local authentication routes."""

from django.urls import path

from modules.auth.views import (
    LoginView,
    LogoutView,
    OwnAccessView,
    PasswordView,
    RefreshView,
    SessionView,
)

urlpatterns = [
    path("session", SessionView, name="auth-session"),
    path("access", OwnAccessView, name="auth-own-access"),
    path("login", LoginView, name="auth-login"),
    path("refresh", RefreshView, name="auth-refresh"),
    path("logout", LogoutView, name="auth-logout"),
    path("password", PasswordView, name="auth-password"),
]
