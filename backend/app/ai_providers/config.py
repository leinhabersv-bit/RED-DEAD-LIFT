"""Typed server-side provider configuration, loaded only on demand."""

from collections.abc import Mapping
from dataclasses import dataclass, field
import os
from pathlib import Path
import re
from typing import Literal

from dotenv import dotenv_values
from pydantic import SecretStr

Provider = Literal["adaption", "elevenlabs"]
Environment = Literal["development", "mock", "production"]
LOCAL_ENV = Path(__file__).resolve().parents[2] / ".env"
ORIGINS: Mapping[Provider, str] = {
    "adaption": "https://api.prod.adaptionlabs.ai",
    "elevenlabs": "https://api.elevenlabs.io",
}
IDENTIFIER = re.compile(r"[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}")
ELEVENLABS_IDENTIFIER = re.compile(r"[A-Za-z0-9][A-Za-z0-9_-]{0,255}")


class ProviderConfigurationError(ValueError):
    """Configuration issue whose message contains only setting names."""


def _flag(values: Mapping[str, str | None], name: str) -> bool:
    value = (values.get(name) or "0").strip().lower()
    if value in {"1", "true"}:
        return True
    if value in {"0", "false"}:
        return False
    raise ProviderConfigurationError(f"{name} must be true, false, 1, or 0.")


def _bounded_number(
    values: Mapping[str, str | None], name: str, default: int, minimum: int, maximum: int,
) -> int:
    try:
        value = int(values.get(name) or default)
    except ValueError:
        raise ProviderConfigurationError(f"{name} must be an integer.") from None
    if not minimum <= value <= maximum:
        raise ProviderConfigurationError(f"{name} must be between {minimum} and {maximum}.")
    return value


def _identifier(values: Mapping[str, str | None], name: str, pattern: re.Pattern[str] = IDENTIFIER) -> str | None:
    value = (values.get(name) or "").strip()
    if value and not pattern.fullmatch(value):
        raise ProviderConfigurationError(f"{name} must be a provider identifier.")
    return value or None


@dataclass(frozen=True, slots=True)
class ProviderSettings:
    provider: Provider
    enabled: bool
    api_key: SecretStr | None = None
    timeout_seconds: int = 5
    max_retries: int = 1
    model_id: str | None = field(default=None, repr=False)
    voice_id: str | None = field(default=None, repr=False)
    organization_id: str | None = field(default=None, repr=False)

    def __post_init__(self) -> None:
        if self.provider not in ORIGINS:
            raise ProviderConfigurationError("Unknown provider.")
        if type(self.timeout_seconds) is not int or not 1 <= self.timeout_seconds <= 30:
            raise ProviderConfigurationError("Provider timeout must be an integer from 1 to 30.")
        if type(self.max_retries) is not int or not 0 <= self.max_retries <= 2:
            raise ProviderConfigurationError("Provider retries must be an integer from 0 to 2.")
        if self.api_key is not None and not re.fullmatch(r"[!-~]{1,512}", self.api_key.get_secret_value()):
            raise ProviderConfigurationError("Provider credential has an invalid header format.")
        if any(value and not IDENTIFIER.fullmatch(value) for value in (
            self.model_id, self.voice_id, self.organization_id,
        )):
            raise ProviderConfigurationError("Provider model, voice, and organization settings must be identifiers.")
        if self.provider == "elevenlabs":
            key = self.api_key.get_secret_value() if self.api_key else None
            if any(value and (not ELEVENLABS_IDENTIFIER.fullmatch(value) or (key and key in value))
                   for value in (self.model_id, self.voice_id)):
                raise ProviderConfigurationError("ElevenLabs model and voice settings must be safe identifiers.")

    @property
    def origin(self) -> str:
        return ORIGINS[self.provider]


@dataclass(frozen=True, slots=True)
class ProviderConfiguration:
    environment: Environment
    adaption: ProviderSettings
    elevenlabs: ProviderSettings

    @classmethod
    def from_mapping(
        cls, values: Mapping[str, str | None], *, only: Provider | None = None,
    ) -> "ProviderConfiguration":
        environment = (values.get("SAFEMOVE_ENV") or "development").strip().lower()
        if environment not in {"development", "mock", "production"}:
            raise ProviderConfigurationError("SAFEMOVE_ENV must be development, mock, or production.")
        mock = _flag(values, "SAFEMOVE_ENABLE_MOCK")
        if environment == "production" and mock:
            raise ProviderConfigurationError("SAFEMOVE_ENABLE_MOCK cannot be enabled in production.")
        if mock:
            environment = "mock"

        def provider(name: Provider) -> ProviderSettings:
            prefix = name.upper()
            if environment == "mock" or (only is not None and only != name) or not _flag(values, f"{prefix}_ENABLED"):
                return ProviderSettings(name, enabled=False)
            raw_origin = (values.get(f"{prefix}_BASE_URL") or ORIGINS[name]).strip()
            if raw_origin not in {ORIGINS[name], ORIGINS[name] + "/"}:
                raise ProviderConfigurationError(f"{prefix}_BASE_URL must be the documented HTTPS API origin.")
            raw_key = (values.get(f"{prefix}_API_KEY") or "").strip()
            if raw_key and not re.fullmatch(r"[!-~]{1,512}", raw_key):
                raise ProviderConfigurationError(f"{prefix}_API_KEY has an invalid header format.")
            return ProviderSettings(
                provider=name, enabled=True, api_key=SecretStr(raw_key) if raw_key else None,
                timeout_seconds=_bounded_number(values, f"{prefix}_TIMEOUT_SECONDS", 5, 1, 30),
                max_retries=_bounded_number(values, f"{prefix}_MAX_RETRIES", 1, 0, 2),
                model_id=_identifier(values, f"{prefix}_MODEL_ID", ELEVENLABS_IDENTIFIER if name == "elevenlabs" else IDENTIFIER),
                voice_id=_identifier(values, "ELEVENLABS_VOICE_ID", ELEVENLABS_IDENTIFIER) if name == "elevenlabs" else None,
                organization_id=_identifier(values, "ADAPTION_ORGANIZATION_ID") if name == "adaption" else None,
            )

        return cls(environment, provider("adaption"), provider("elevenlabs"))


def load_provider_configuration(*, only: Provider | None = None) -> ProviderConfiguration:
    """Prefer process values and avoid expanding references in the local env file."""
    try:
        local = dotenv_values(LOCAL_ENV, interpolate=False)
    except (OSError, UnicodeError):
        raise ProviderConfigurationError("Unable to read backend/.env.") from None
    return ProviderConfiguration.from_mapping({**local, **os.environ}, only=only)
