import os
from contextlib import ExitStack
from dataclasses import dataclass, field
from typing import Annotated
from uuid import UUID

import httpx
from fastapi import Depends, HTTPException, Request
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from jwt import DecodeError, decode

from .repository import RepositoryUnavailableError, UserIntelligenceRepository
from .supabase_repository import SupabaseUserIntelligenceRepository


def get_current_user_id() -> UUID:
    return UUID("00000000-0000-4000-8000-000000000001")


@dataclass(frozen=True)
class UserDataAccess:
    user_id: UUID
    repository: UserIntelligenceRepository


@dataclass(frozen=True)
class SupabaseAccess:
    url: str
    public_key: str
    transport: httpx.BaseTransport | None = None
    write_key: str | None = field(default=None, repr=False)

    def __post_init__(self):
        url = httpx.URL(self.url)
        is_local = url.host in ("localhost", "127.0.0.1", "::1")
        if not url.host or (url.scheme != "https" and not (is_local and url.scheme == "http")):
            raise ValueError("SUPABASE_URL must use HTTPS or point to a local Supabase stack.")
        if url.userinfo or url.query or url.fragment or url.path != "/":
            raise ValueError("SUPABASE_URL must be the project origin.")
        if self.write_key and not self.write_key.startswith("sb_secret_"):
            try:
                role = decode(self.write_key, options={"verify_signature": False}).get("role")
            except DecodeError:
                role = None
            if role != "service_role":
                raise ValueError("Use a Supabase secret key or service role key for longitudinal writes.")
        if self.public_key.startswith("sb_publishable_"):
            return
        try:
            # Inspect the configured legacy key only to reject privileged credentials.
            if decode(self.public_key, options={"verify_signature": False}).get("role") == "anon":
                return
        except DecodeError:
            pass
        raise ValueError("Use a Supabase publishable key or a legacy anon key.")

    @classmethod
    def from_environment(cls) -> "SupabaseAccess | None":
        url = os.getenv("SUPABASE_URL")
        key = os.getenv("SUPABASE_PUBLISHABLE_KEY") or os.getenv("SUPABASE_ANON_KEY")
        write_key = os.getenv("SUPABASE_SECRET_KEY") or os.getenv("SUPABASE_SERVICE_ROLE_KEY")
        if url or key or write_key:
            if not url or not key:
                raise ValueError("Set both SUPABASE_URL and a Supabase public key.")
            return cls(url, key, write_key=write_key)
        return None


bearer = HTTPBearer(auto_error=False)


def get_user_data_access(
    request: Request,
    credentials: Annotated[HTTPAuthorizationCredentials | None, Depends(bearer)],
    demo_user_id: Annotated[UUID, Depends(get_current_user_id)],
):
    supabase: SupabaseAccess | None = request.app.state.supabase
    if supabase is None:
        if os.getenv("SAFEMOVE_ENV") != "development" or os.getenv("SAFEMOVE_ENABLE_MOCK") != "1":
            raise RepositoryUnavailableError
        if request.headers.get("authorization"):
            raise HTTPException(401, "Bearer authentication requires Supabase mode.", headers={"WWW-Authenticate": "Bearer"})
        yield UserDataAccess(demo_user_id, request.app.state.repository)
        return
    if credentials is None:
        raise HTTPException(401, "A Supabase access token is required.", headers={"WWW-Authenticate": "Bearer"})

    headers = {"apikey": supabase.public_key, "Authorization": f"Bearer {credentials.credentials}"}
    with ExitStack() as stack:
        client = stack.enter_context(httpx.Client(
            base_url=supabase.url, headers=headers, transport=supabase.transport, timeout=10.0, trust_env=False,
        ))
        try:
            response = client.get("/auth/v1/user")
        except httpx.RequestError:
            raise RepositoryUnavailableError from None
        if response.status_code in (400, 401, 403, 404):
            raise HTTPException(401, "The Supabase access token was rejected.", headers={"WWW-Authenticate": "Bearer"})
        if not response.is_success:
            raise RepositoryUnavailableError
        try:
            user = response.json()
            if not isinstance(user, dict) or not isinstance(user.get("id"), str):
                raise ValueError("Missing user identity.")
            user_id = UUID(user["id"])
        except (ValueError, RecursionError):
            raise RepositoryUnavailableError from None
        if user.get("is_anonymous") is True:
            raise HTTPException(403, "Sign in to a permanent account to use SafeMove.")
        writer = None
        if supabase.write_key:
            write_headers = {"apikey": supabase.write_key}
            if not supabase.write_key.startswith("sb_secret_"):
                write_headers["Authorization"] = f"Bearer {supabase.write_key}"
            writer = stack.enter_context(httpx.Client(
                base_url=supabase.url, headers=write_headers, transport=supabase.transport, timeout=10.0,
                trust_env=False,
            ))
        yield UserDataAccess(user_id, SupabaseUserIntelligenceRepository(client, user_id, writer))


CurrentUserData = Annotated[UserDataAccess, Depends(get_user_data_access)]
