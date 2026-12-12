"""Read-only provider catalog probes."""

from dataclasses import dataclass, field
from typing import Literal

import httpx
from pydantic import BaseModel, ConfigDict, Field, TypeAdapter

from .config import ELEVENLABS_IDENTIFIER, IDENTIFIER, ProviderSettings
from .reliability import InvalidProviderResponse, ProviderExecutor, ProviderResult, bounded_response

MAX_CATALOG_BYTES = 256 * 1024


class _AdaptionModel(BaseModel):
    model_config = ConfigDict(strict=True)
    id: str = Field(min_length=1, max_length=256)


class _AdaptionCatalog(BaseModel):
    model_config = ConfigDict(strict=True)
    object: Literal["list"]
    data: list[_AdaptionModel]


class _ElevenModel(BaseModel):
    model_config = ConfigDict(strict=True)
    model_id: str = Field(min_length=1, max_length=256)
    can_do_text_to_speech: bool | None = None


class _ElevenVoice(BaseModel):
    model_config = ConfigDict(strict=True)
    voice_id: str = Field(min_length=1, max_length=256)


class _ElevenVoices(BaseModel):
    model_config = ConfigDict(strict=True)
    voices: list[_ElevenVoice]
    has_more: bool


_eleven_catalog = TypeAdapter(list[_ElevenModel])


@dataclass(frozen=True, slots=True)
class CatalogReadiness:
    model_count: int
    configured_model: Literal["unconfigured", "listed", "not_listed"]
    http_status: int
    model_ids: tuple[str, ...] = field(default=(), repr=False)
    configured_model_supports_tts: bool | None = None


@dataclass(frozen=True, slots=True)
class VoiceCatalogReadiness:
    voice_count: int
    configured_voice: Literal["unconfigured", "listed", "not_listed", "not_seen"]
    http_status: int
    has_more: bool


def _check_eleven_ids(settings: ProviderSettings, ids: list[str]) -> None:
    key = settings.api_key.get_secret_value() if settings.api_key else None
    if any(not ELEVENLABS_IDENTIFIER.fullmatch(value) or (key and key in value) for value in ids):
        raise InvalidProviderResponse


def _catalog(settings: ProviderSettings, response: httpx.Response) -> CatalogReadiness:
    supports_tts = None
    if settings.provider == "adaption":
        models = [item.id for item in _AdaptionCatalog.model_validate_json(response.content).data]
    else:
        catalog = _eleven_catalog.validate_json(response.content)
        models = [item.model_id for item in catalog]
        _check_eleven_ids(settings, models)
        if len(models) != len(set(models)):
            raise InvalidProviderResponse
        supports_tts = next((item.can_do_text_to_speech for item in catalog if item.model_id == settings.model_id), None)
    match: Literal["unconfigured", "listed", "not_listed"] = "unconfigured"
    ids: tuple[str, ...] = ()
    if settings.provider == "adaption":
        key = settings.api_key.get_secret_value() if settings.api_key else None
        if any(
            not IDENTIFIER.fullmatch(model) or (key and key in model)
            or model.startswith(("pt_live_", "pt_test_", "sb_secret_"))
            for model in models
        ):
            raise InvalidProviderResponse
        ids = tuple(sorted(set(models)))
    if settings.model_id:
        match = "listed" if settings.model_id in models else "not_listed"
    return CatalogReadiness(len(models), match, response.status_code, ids, supports_tts)


async def check_catalog(
    settings: ProviderSettings, executor: ProviderExecutor, *, transport: httpx.AsyncBaseTransport | None = None,
) -> ProviderResult[CatalogReadiness]:
    """Issue a metadata GET only when called explicitly with enabled settings."""

    async def request() -> httpx.Response:
        assert settings.api_key is not None
        key = settings.api_key.get_secret_value()
        if settings.provider == "adaption":
            path = "/api/v1/models"
            headers = {"Authorization": f"Bearer {key}"}
            if settings.organization_id:
                headers["X-Organization-Id"] = settings.organization_id
        else:
            path = "/v1/models"
            headers = {"xi-api-key": key}
        return await bounded_response(settings, "GET", path, headers=headers, media_type="application/json",
                                      max_bytes=MAX_CATALOG_BYTES, transport=transport)

    return await executor.execute(settings, request, lambda response: _catalog(settings, response), replay_safe=True)


async def check_voice_catalog(
    settings: ProviderSettings, executor: ProviderExecutor, *, transport: httpx.AsyncBaseTransport | None = None,
) -> ProviderResult[VoiceCatalogReadiness]:
    """Fetch a single bounded page of ElevenLabs voice metadata."""
    if settings.provider != "elevenlabs":
        raise ValueError("Voice catalog requires ElevenLabs settings.")

    async def request() -> httpx.Response:
        assert settings.api_key is not None
        params = {"page_size": "10", "include_total_count": "false"}
        if settings.voice_id:
            params["voice_ids"] = settings.voice_id
        return await bounded_response(
            settings, "GET", "/v2/voices", headers={"xi-api-key": settings.api_key.get_secret_value()},
            media_type="application/json", max_bytes=MAX_CATALOG_BYTES, params=params, transport=transport,
        )

    def validate(response: httpx.Response) -> VoiceCatalogReadiness:
        catalog = _ElevenVoices.model_validate_json(response.content)
        ids = [voice.voice_id for voice in catalog.voices]
        _check_eleven_ids(settings, ids)
        match: Literal["unconfigured", "listed", "not_listed", "not_seen"] = "unconfigured"
        if settings.voice_id:
            if settings.voice_id in ids:
                match = "listed"
            else:
                match = "not_seen" if catalog.has_more else "not_listed"
        return VoiceCatalogReadiness(len(ids), match, response.status_code, catalog.has_more)

    return await executor.execute(settings, request, validate)
