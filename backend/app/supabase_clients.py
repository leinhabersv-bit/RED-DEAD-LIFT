"""Separate, request-owned HTTP clients for user and privileged Supabase work."""

from collections.abc import Iterator
from contextlib import contextmanager

import httpx
from supabase import Client, create_client
from supabase.client import ClientOptions

from .supabase_config import (
    JWT,
    TIMEOUT_SECONDS,
    SupabaseConfigurationError,
    SupabaseSettings,
    legacy_role,
)


@contextmanager
def _client(settings: SupabaseSettings, key: str, access_token: str | None) -> Iterator[Client]:
    origin = httpx.URL(settings.url)

    def protect_request(request: httpx.Request) -> None:
        if request.url.userinfo or (
            request.url.scheme, request.url.host, request.url.port
        ) != (origin.scheme, origin.host, origin.port):
            raise SupabaseConfigurationError("Blocked a Supabase HTTP request outside the configured origin.")
        # The Python SDK defaults to using the API key as a bearer token.
        request.headers["apikey"] = key
        if access_token:
            request.headers["Authorization"] = f"Bearer {access_token}"
        elif key.startswith("sb_"):
            request.headers.pop("Authorization", None)

    with httpx.Client(
        base_url=settings.url,
        timeout=TIMEOUT_SECONDS,
        trust_env=False,
        follow_redirects=False,
        event_hooks={"request": [protect_request]},
    ) as transport:
        options = ClientOptions(
            headers={"Authorization": f"Bearer {access_token}"} if access_token else {},
            persist_session=False,
            auto_refresh_token=False,
            httpx_client=transport,
            postgrest_client_retry=False,
        )
        yield create_client(settings.url, key, options=options)


@contextmanager
def user_client(settings: SupabaseSettings, access_token: str) -> Iterator[Client]:
    """Use the publishable key and the caller's verified access JWT."""
    if not JWT.fullmatch(access_token) or legacy_role(access_token) != "authenticated":
        raise SupabaseConfigurationError("A user access JWT is required for user-scoped operations.")
    with _client(settings, settings.publishable_key.get_secret_value(), access_token) as client:
        yield client


@contextmanager
def privileged_client(settings: SupabaseSettings) -> Iterator[Client]:
    """Use a backend-only credential in an explicitly authorized server operation."""
    with _client(settings, settings.require_secret().get_secret_value(), None) as client:
        yield client
