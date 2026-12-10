"""Bounded ElevenLabs synthesis for a reviewed, server-owned guidance catalog."""

from collections import OrderedDict
from collections.abc import Mapping
from dataclasses import dataclass, field
from time import monotonic

import httpx

from .config import ELEVENLABS_IDENTIFIER, ProviderConfigurationError, ProviderSettings
from .reliability import (
    InvalidProviderResponse, ProviderExecutor, ProviderFailure, ProviderObservation, ProviderResult,
    bounded_response, configured_availability,
)
from .safety import OPTION_ID, CoachingContext

MAX_TEXT_CHARS = 280
MAX_AUDIO_BYTES = 512 * 1024
AUDIO_TYPE = "audio/mpeg"
OUTPUT_FORMAT = "mp3_22050_32"
OPERATION_TTL = 15 * 60
MAX_OPERATIONS = 256
CACHE_TTL = 5 * 60
MAX_CACHED_CLIPS = 8


@dataclass(frozen=True, slots=True)
class ApprovedVoiceLine:
    """Static text reviewed for disclosure to the provider."""

    text: str = field(repr=False)
    cacheable: bool = False

    def __post_init__(self) -> None:
        if (not isinstance(self.text, str) or not 1 <= len(self.text) <= MAX_TEXT_CHARS
                or not self.text.strip() or not self.text.isprintable()):
            raise ValueError("Approved speech must contain 1–280 printable characters.")


def _mp3(response: httpx.Response) -> bytes:
    body = response.content
    start = 0
    if body.startswith(b"ID3"):
        if len(body) < 10 or any(byte > 127 for byte in body[6:10]):
            raise InvalidProviderResponse
        for byte in body[6:10]:
            start = (start << 7) | byte
        start += 20 if body[3] == 4 and body[5] & 0x10 else 10

    header = body[start:start + 4]
    # Inspect the first complete MPEG-2 Layer III frame at 22.05 kHz.
    if len(header) != 4 or header[0] != 0xFF or header[1] & 0xFE != 0xF2 or header[2] & 0x0C:
        raise InvalidProviderResponse
    bitrate = (0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160, 0)[header[2] >> 4]
    frame_length = 72_000 * bitrate // 22_050 + ((header[2] >> 1) & 1)
    if not bitrate or len(body) - start < frame_length:
        raise InvalidProviderResponse
    return body


class ElevenLabsVoice:
    """One service instance per worker event loop, with a fixed model, voice and catalog."""

    def __init__(
        self, settings: ProviderSettings, executor: ProviderExecutor, approved: Mapping[str, ApprovedVoiceLine], *,
        allow_synthesis: bool = False, cache_static_audio: bool = False, zero_retention: bool = False,
        transport: httpx.AsyncBaseTransport | None = None,
    ) -> None:
        if settings.provider != "elevenlabs":
            raise ProviderConfigurationError("Voice synthesis requires ElevenLabs settings.")
        if any(not OPTION_ID.fullmatch(option) or not isinstance(line, ApprovedVoiceLine)
               for option, line in approved.items()):
            raise ValueError("Use reviewed voice lines keyed by approved option IDs.")
        self._settings = settings
        self._executor = executor
        self._approved = dict(approved)
        self._allow_synthesis = allow_synthesis
        self._cache_static_audio = cache_static_audio
        self._zero_retention = zero_retention
        self._transport = transport
        self._submitted: dict[str, float] = {}
        self._cache: OrderedDict[str, tuple[float, bytes]] = OrderedDict()
        self._in_flight = False

    async def synthesize(
        self, context: CoachingContext, guidance_id: str, *, operation_id: str,
    ) -> ProviderResult[bytes]:
        """Attempt an approved cue once per opaque server-generated operation ID."""
        if context.gate() != "allowed" or not (line := self._approved.get(guidance_id)):
            return ProviderResult(None, ProviderObservation("unavailable", failure=ProviderFailure("unavailable")))
        settings = self._settings
        state = configured_availability(settings)
        if not self._allow_synthesis or state == "disabled":
            return ProviderResult(None, ProviderObservation("disabled", failure=ProviderFailure("disabled")))
        if state == "missing_credentials":
            return ProviderResult(None, ProviderObservation(state, failure=ProviderFailure("missing_credentials")))
        assert settings.api_key is not None
        key = settings.api_key.get_secret_value()
        if (not settings.model_id or not settings.voice_id or not ELEVENLABS_IDENTIFIER.fullmatch(operation_id)
                or key in line.text):
            return ProviderResult(None, ProviderObservation("unavailable", failure=ProviderFailure("request_rejected")))

        now = monotonic()
        cacheable = self._cache_static_audio and line.cacheable
        if cacheable and (cached := self._cache.get(guidance_id)):
            if cached[0] > now:
                return ProviderResult(cached[1], ProviderObservation("available", latency_ms=0))
            del self._cache[guidance_id]

        self._submitted = {key: expiry for key, expiry in self._submitted.items() if expiry > now}
        if self._in_flight or operation_id in self._submitted or len(self._submitted) >= MAX_OPERATIONS:
            return ProviderResult(None, ProviderObservation("unavailable", failure=ProviderFailure("unavailable")))
        # Reserve before the first await. A timeout or cancellation can still consume credits.
        self._submitted[operation_id] = now + OPERATION_TTL
        self._in_flight = True

        async def request() -> httpx.Response:
            params = {"output_format": OUTPUT_FORMAT}
            if self._zero_retention:
                params["enable_logging"] = "false"
            return await bounded_response(
                settings, "POST", f"/v1/text-to-speech/{settings.voice_id}",
                headers={"xi-api-key": key}, params=params,
                payload={"text": line.text, "model_id": settings.model_id},
                media_type=AUDIO_TYPE, max_bytes=MAX_AUDIO_BYTES, transport=self._transport,
            )

        try:
            result = await self._executor.execute(settings, request, _mp3)
        finally:
            self._in_flight = False
        if context.gate() != "allowed":
            return ProviderResult(None, ProviderObservation("unavailable", failure=ProviderFailure("unavailable")))
        if cacheable and result.ok and result.value is not None:
            self._cache[guidance_id] = (monotonic() + CACHE_TTL, result.value)
            if len(self._cache) > MAX_CACHED_CLIPS:
                self._cache.popitem(last=False)
        return result
