"""Typed, opt-in Supabase configuration for the hosted SafeMove project."""

import base64
from collections.abc import Mapping
from dataclasses import dataclass
import json
import os
from pathlib import Path
import re

from dotenv import dotenv_values
from pydantic import SecretStr

PROJECT_ORIGIN = re.compile(r"https://[a-z0-9]{20}\.supabase\.co/?")
DASHBOARD_PROJECT = re.compile(r"https://supabase\.com/dashboard/project/([a-z0-9]{20})/?")
JWT = re.compile(r"[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+")
LOCAL_ENV = Path(__file__).resolve().parents[1] / ".env"
TIMEOUT_SECONDS = 8.0


class SupabaseConfigurationError(ValueError):
    """A safe-to-display configuration error containing setting names only."""


def legacy_role(value: str) -> str | None:
    if not JWT.fullmatch(value):
        return None
    payload = value.split(".")[1]
    try:
        decoded = json.loads(base64.urlsafe_b64decode(payload + "=" * (-len(payload) % 4)))
    except (ValueError, UnicodeError):
        return None
    if isinstance(decoded, dict) and isinstance(decoded.get("role"), str):
        return decoded["role"]
    return None


def _key(values: Mapping[str, str | None], name: str, legacy: str) -> SecretStr | None:
    raw = (values.get(name) or values.get(legacy) or "").strip()
    return SecretStr(raw) if raw else None


def _validate_key(key: SecretStr, name: str, prefix: str, role: str) -> None:
    raw = key.get_secret_value()
    if not re.fullmatch(rf"{prefix}[A-Za-z0-9_-]{{16,}}", raw) and legacy_role(raw) != role:
        raise SupabaseConfigurationError(f"{name} has an invalid key format or role.")


def normalize_project_url(value: str) -> str:
    value = value.strip()
    if PROJECT_ORIGIN.fullmatch(value):
        return value.rstrip("/")
    if dashboard := DASHBOARD_PROJECT.fullmatch(value):
        return f"https://{dashboard[1]}.supabase.co"
    raise SupabaseConfigurationError("SUPABASE_URL must be a hosted Supabase origin or its project dashboard URL.")


@dataclass(frozen=True)
class SupabaseSettings:
    url: str
    publishable_key: SecretStr
    secret_key: SecretStr | None = None

    def __post_init__(self) -> None:
        object.__setattr__(self, "url", normalize_project_url(self.url))
        _validate_key(self.publishable_key, "SUPABASE_PUBLISHABLE_KEY", "sb_publishable_", "anon")
        if self.secret_key is not None:
            _validate_key(self.secret_key, "SUPABASE_SECRET_KEY", "sb_secret_", "service_role")

    @classmethod
    def from_mapping(cls, values: Mapping[str, str | None]) -> "SupabaseSettings":
        raw_url = values.get("SUPABASE_URL") or ""
        if not raw_url.strip():
            raise SupabaseConfigurationError("SUPABASE_URL is missing.")
        publishable = _key(values, "SUPABASE_PUBLISHABLE_KEY", "SUPABASE_ANON_KEY")
        if publishable is None:
            raise SupabaseConfigurationError("SUPABASE_PUBLISHABLE_KEY is missing.")
        secret = _key(values, "SUPABASE_SECRET_KEY", "SUPABASE_SERVICE_ROLE_KEY")
        return cls(raw_url, publishable, secret)

    def require_secret(self) -> SecretStr:
        if self.secret_key is None:
            raise SupabaseConfigurationError("SUPABASE_SECRET_KEY is required for privileged operations.")
        return self.secret_key


def load_supabase_settings() -> SupabaseSettings:
    """Read backend/.env on demand. Explicit process variables take precedence."""
    try:
        local = dotenv_values(LOCAL_ENV, interpolate=False)
    except (OSError, UnicodeError):
        raise SupabaseConfigurationError("Unable to read backend/.env.") from None
    return SupabaseSettings.from_mapping({**local, **os.environ})
