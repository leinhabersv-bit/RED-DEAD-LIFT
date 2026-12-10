"""Read-only model catalog probes using documented API origins and headers."""

from dataclasses import dataclass, field
from typing import Literal

import httpx
from pydantic import BaseModel, ConfigDict, Field, TypeAdapter

from .config import IDENTIFIER, ProviderSettings
from .reliability import InvalidProviderResponse, ProviderExecutor, ProviderResult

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


_eleven_catalog = TypeAdapter(list[_ElevenModel])


@dataclass(frozen=True, slots=True)
class CatalogReadiness:
    model_count: int
    configured_model: Literal["unconfigured", "listed", "not_listed"]
    http_status: int
    model_ids: tuple[str, ...] = field(default=(), repr=False)


def _catalog(settings: ProviderSettings, response: httpx.Response) -> CatalogReadiness:
    if response.headers.get("Content-Type", "").split(";", 1)[0].strip().lower() != "application/json":
        raise InvalidProviderResponse
    if settings.provider == "adaption":
        if response.status_code != httpx.codes.OK:
            raise InvalidProviderResponse
        models = [item.id for item in _AdaptionCatalog.model_validate_json(response.content).data]
    else:
        models = [item.model_id for item in _eleven_catalog.validate_json(response.content)]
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
    return CatalogReadiness(len(models), match, response.status_code, ids)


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
        headers["Accept"] = "application/json"
        headers["Accept-Encoding"] = "identity"
        async with httpx.AsyncClient(
            base_url=settings.origin, timeout=settings.timeout_seconds,
            follow_redirects=False, trust_env=False, transport=transport,
        ) as client:
            async with client.stream("GET", path, headers=headers) as response:
                metadata = {"Content-Type": response.headers.get("Content-Type", "")}
                if hint := response.headers.get("Retry-After"):
                    metadata["Retry-After"] = hint
                body = bytearray()
                if response.is_success:
                    if response.headers.get("Content-Encoding", "identity").lower() != "identity":
                        raise InvalidProviderResponse(response.status_code)
                    async for chunk in response.aiter_bytes(chunk_size=16_384):
                        body.extend(chunk)
                        if len(body) > MAX_CATALOG_BYTES:
                            raise InvalidProviderResponse(response.status_code)
                return httpx.Response(response.status_code, headers=metadata, content=bytes(body))

    return await executor.execute(settings, request, lambda response: _catalog(settings, response), replay_safe=True)
