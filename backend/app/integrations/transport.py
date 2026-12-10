import os
from datetime import UTC, datetime
from email.utils import parsedate_to_datetime
from math import ceil
from typing import Literal

import httpx

from ..personalization.schemas import Schema


FailureCode = Literal["timeout", "rate_limited", "provider_error", "provider_rejected", "invalid_response"]


class ProviderStatus(Schema):
    provider: str
    state: Literal["mock", "unconfigured", "configured", "available", "degraded"]
    reason: str | None = None


class ProviderFailure(Exception):
    def __init__(
        self, code: FailureCode, *, transient: bool = False, retry_after_seconds: int | None = None,
    ):
        super().__init__(code)
        self.code = code
        self.transient = transient
        self.retry_after_seconds = retry_after_seconds


def timeout_from_env(name: str, default: float) -> float:
    value = float(os.getenv(name, str(default)))
    if not 0 < value <= 30:
        raise ValueError(f"{name} must be greater than 0 and at most 30 seconds.")
    return value


def retry_after(value: str | None) -> int | None:
    if not value:
        return None
    if value.isascii() and value.isdecimal() and len(value) <= 10:
        return int(value)
    try:
        date = parsedate_to_datetime(value)
        return max(0, ceil((date.astimezone(UTC) - datetime.now(UTC)).total_seconds()))
    except (TypeError, ValueError, OverflowError):
        return None


async def post_bytes(
    client: httpx.AsyncClient,
    url: str,
    *,
    headers: dict,
    payload: dict,
    media_type: str,
    max_bytes: int,
    params: dict | None = None,
) -> bytes:
    try:
        async with client.stream("POST", url, headers=headers, json=payload, params=params) as response:
            status = response.status_code
            if not response.is_success:
                delay = retry_after(response.headers.get("Retry-After"))
                if status == 429:
                    raise ProviderFailure("rate_limited", transient=True, retry_after_seconds=delay)
                if status in (408, 500, 502, 503, 504):
                    raise ProviderFailure("provider_error", transient=True, retry_after_seconds=delay)
                raise ProviderFailure("provider_rejected")
            if response.headers.get("Content-Type", "").split(";")[0].strip().lower() != media_type:
                raise ProviderFailure("invalid_response")
            content = bytearray()
            async for chunk in response.aiter_bytes():
                if len(content) + len(chunk) > max_bytes:
                    raise ProviderFailure("invalid_response")
                content.extend(chunk)
            if not content:
                raise ProviderFailure("invalid_response")
            return bytes(content)
    except httpx.TimeoutException:
        raise ProviderFailure("timeout", transient=True) from None
    except httpx.RequestError:
        raise ProviderFailure("provider_error", transient=True) from None
