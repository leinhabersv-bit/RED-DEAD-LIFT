"""Verify Supabase user JWTs before admitting a caller to a protected operation."""

from dataclasses import dataclass
from functools import lru_cache
from threading import Lock
from time import monotonic
from uuid import UUID

from fastapi import Depends, HTTPException, Request
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
import httpx
import jwt
from pydantic import SecretStr
from typing import Annotated

from .supabase_config import JWT, SupabaseConfigurationError, SupabaseSettings, load_supabase_settings

JWKS_TTL = 300
ROTATION_COOLDOWN = 5
AUTH_TIMEOUT = 4.0
ASYMMETRIC = {"ES256": "EC", "RS256": "RSA"}
REQUIRED_CLAIMS = ("iss", "aud", "sub", "exp", "iat", "role")
bearer = HTTPBearer(auto_error=False, scheme_name="SupabaseBearer")


class InvalidAccessToken(Exception):
    """Authentication did not establish a valid user identity."""


class AuthenticationUnavailable(Exception):
    """The trusted provider could not supply verification evidence."""


@dataclass(frozen=True, slots=True)
class AuthenticatedUser:
    user_id: UUID
    issuer: str
    access_token: SecretStr


class SupabaseTokenVerifier:
    def __init__(self, settings: SupabaseSettings, *, transport: httpx.BaseTransport | None = None):
        self._origin = settings.url
        self._publishable = settings.publishable_key
        self.issuer = f"{settings.url}/auth/v1"
        self._transport = transport
        self._keys: dict[str, jwt.PyJWK] = {}
        self._expires_at = self._rotation_after = self._retry_after = 0.0
        self._lock = Lock()

    def _get(self, path: str, *, headers: dict[str, str] | None = None) -> httpx.Response:
        try:
            with httpx.Client(
                base_url=self._origin, transport=self._transport, timeout=AUTH_TIMEOUT,
                trust_env=False, follow_redirects=False,
            ) as client:
                return client.get(path, headers=headers)
        except httpx.RequestError:
            raise AuthenticationUnavailable from None

    def _refresh_keys(self) -> None:
        response = self._get("/auth/v1/.well-known/jwks.json")
        if response.status_code != 200:
            raise AuthenticationUnavailable
        try:
            document = response.json()
            entries = document["keys"]
            if not isinstance(entries, list) or len(entries) > 32:
                raise ValueError
            keys: dict[str, jwt.PyJWK] = {}
            for entry in entries:
                algorithm, kid = entry.get("alg"), entry.get("kid")
                if algorithm not in ASYMMETRIC or entry.get("use", "sig") != "sig":
                    continue
                if (
                    not isinstance(kid, str) or not kid or kid in keys
                    or entry.get("kty") != ASYMMETRIC[algorithm]
                    or (algorithm == "ES256" and entry.get("crv") != "P-256")
                ):
                    raise ValueError
                keys[kid] = jwt.PyJWK.from_dict(entry, algorithm=algorithm)
        except (ValueError, TypeError, KeyError, AttributeError, jwt.PyJWTError):
            raise AuthenticationUnavailable from None
        self._keys = keys
        self._expires_at = monotonic() + JWKS_TTL

    def _key(self, kid: str, algorithm: str) -> jwt.PyJWK:
        with self._lock:
            now = monotonic()
            missing = kid not in self._keys
            expired = now >= self._expires_at
            if (expired or missing) and now < self._retry_after:
                raise AuthenticationUnavailable
            if expired or (missing and now >= self._rotation_after):
                try:
                    self._refresh_keys()
                except AuthenticationUnavailable:
                    self._retry_after = monotonic() + ROTATION_COOLDOWN
                    raise
                if not expired:
                    self._rotation_after = monotonic() + ROTATION_COOLDOWN
            key = self._keys.get(kid)
            if key is None or key.algorithm_name != algorithm:
                raise InvalidAccessToken
            return key

    def _legacy_subject(self, token: str) -> UUID:
        # Supabase verifies legacy signatures with its shared key. The API key is public.
        response = self._get("/auth/v1/user", headers={
            "apikey": self._publishable.get_secret_value(),
            "Authorization": "Bearer " + token,
        })
        if response.status_code in (401, 403):
            raise InvalidAccessToken
        if response.status_code != 200:
            raise AuthenticationUnavailable
        try:
            return UUID(response.json()["id"])
        except (TypeError, ValueError, KeyError, AttributeError):
            raise AuthenticationUnavailable from None

    def verify(self, token: str) -> AuthenticatedUser:
        if len(token) > 8192 or not JWT.fullmatch(token):
            raise InvalidAccessToken
        provider_subject = None
        try:
            header = jwt.get_unverified_header(token)
            algorithm = header.get("alg")
            if not isinstance(algorithm, str) or "crit" in header:
                raise InvalidAccessToken
            options = {
                "require": list(REQUIRED_CLAIMS), "verify_exp": True, "verify_iat": True,
                "verify_nbf": True, "verify_aud": True, "verify_iss": True, "verify_sub": True,
            }
            key = None
            if algorithm == "HS256":
                provider_subject = self._legacy_subject(token)
                # Claim decoding is permitted only after Auth accepted this exact token.
                options["verify_signature"] = False
            elif algorithm in ASYMMETRIC:
                kid = header.get("kid")
                if not isinstance(kid, str) or not 1 <= len(kid) <= 256:
                    raise InvalidAccessToken
                key = self._key(kid, algorithm)
            else:
                raise InvalidAccessToken
            claims = jwt.decode(
                token, key=key, algorithms=[algorithm], issuer=self.issuer,
                audience="authenticated", options=options,
            )
            if (
                claims["role"] != "authenticated"
                or any(type(claims[name]) is not int for name in ("exp", "iat", "nbf") if name in claims)
                or claims["exp"] <= claims["iat"]
            ):
                raise InvalidAccessToken
            subject = UUID(claims["sub"])
            if not subject.int or (provider_subject is not None and provider_subject != subject):
                raise InvalidAccessToken
        except (jwt.PyJWTError, ValueError, TypeError, OverflowError):
            raise InvalidAccessToken from None
        return AuthenticatedUser(subject, self.issuer, SecretStr(token))


@lru_cache(maxsize=4)
def _verifier(origin: str, publishable: SecretStr) -> SupabaseTokenVerifier:
    return SupabaseTokenVerifier(SupabaseSettings(origin, publishable))


def unauthorized() -> HTTPException:
    return HTTPException(401, "Authentication required.", headers={"WWW-Authenticate": "Bearer"})


def unavailable() -> HTTPException:
    return HTTPException(503, "Authentication temporarily unavailable.")


def require_user(
    request: Request,
    credentials: Annotated[HTTPAuthorizationCredentials | None, Depends(bearer)],
) -> AuthenticatedUser:
    if credentials is None or len(request.headers.getlist("Authorization")) != 1:
        raise unauthorized()
    try:
        settings = load_supabase_settings()
        return _verifier(settings.url, settings.publishable_key).verify(credentials.credentials)
    except InvalidAccessToken:
        raise unauthorized() from None
    except (SupabaseConfigurationError, AuthenticationUnavailable):
        raise unavailable() from None
