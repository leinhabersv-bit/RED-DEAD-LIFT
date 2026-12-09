"""Ownership checks and explicit access to request-scoped Supabase clients."""

from collections.abc import Callable, Iterator
from contextlib import contextmanager
from typing import Annotated
from uuid import UUID

from fastapi import Depends, HTTPException
from supabase import Client

from .authentication import AuthenticatedUser, require_user, unavailable
from .supabase_clients import privileged_client, user_client
from .supabase_config import SupabaseConfigurationError, SupabaseSettings, load_supabase_settings

CurrentUser = Annotated[AuthenticatedUser, Depends(require_user)]


def forbidden() -> HTTPException:
    return HTTPException(403, "Operation forbidden.")


def require_owner(user: AuthenticatedUser, stored_owner: UUID) -> None:
    """Check the owner from trusted repository data and conceal other users' records."""
    if user.user_id != stored_owner:
        raise HTTPException(404, "Resource not found.")


def _bound_settings(user: AuthenticatedUser) -> SupabaseSettings:
    try:
        settings = load_supabase_settings()
    except SupabaseConfigurationError:
        raise unavailable() from None
    if user.issuer != settings.url + "/auth/v1":
        raise unavailable()
    return settings


def scoped_supabase(user: CurrentUser) -> Iterator[Client]:
    with user_client(_bound_settings(user), user.access_token.get_secret_value()) as client:
        yield client


@contextmanager
def privileged_operation(
    user: AuthenticatedUser, *, authorize: Callable[[UUID], bool],
) -> Iterator[Client]:
    """Require an explicit trusted, operation-specific server policy before elevated access."""
    if authorize(user.user_id) is not True:
        raise forbidden()
    settings = _bound_settings(user)
    try:
        settings.require_secret()
    except SupabaseConfigurationError:
        raise unavailable() from None
    with privileged_client(settings) as client:
        yield client
