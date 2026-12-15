"""Bounded ElevenLabs synthesis for a reviewed, server-owned guidance catalog."""

from collections import OrderedDict
from collections.abc import Mapping
from dataclasses import dataclass, field
from time import monotonic

import httpx

from .config import ProviderConfigurationError, ProviderSettings
from .narration import narration_payload
from .controls import OPERATION_ID
from .reliability import (
    InvalidProviderResponse, ProviderExecutor, ProviderFailure, ProviderObservation, ProviderResult,
    bounded_response, configured_availability,
)
from .safety import OPTION_ID, CoachingContext, CoachingRevision

MAX_TEXT_CHARS = 280
MAX_AUDIO_BYTES = 512 * 1024
AUDIO_TYPE = "audio/mpeg"
OUTPUT_FORMAT = "mp3_22050_32"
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

    # Require complete 32 kbps MPEG-2 Layer III frames throughout the clip.
    if start >= len(body):
        raise InvalidProviderResponse
    while start < len(body):
        header = body[start:start + 4]
        if (len(header) != 4 or header[0] != 0xFF or header[1] & 0xFE != 0xF2
                or header[2] & 0xFC != 0x40):
            raise InvalidProviderResponse
        start += 72_000 * 32 // 22_050 + ((header[2] >> 1) & 1)
    if start != len(body):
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
        # A cached response would skip the runner's policy and consent checks.
        self._cache_static_audio = cache_static_audio and not executor.requires_voice_revision
        self._zero_retention = zero_retention
        self._transport = transport
        self._cache: OrderedDict[str, tuple[float, bytes]] = OrderedDict()

    async def synthesize(
        self, context: CoachingContext, guidance_id: str, *, operation_id: str, revision: CoachingRevision | None = None,
    ) -> ProviderResult[bytes]:
        """Attempt an approved cue once per opaque server-generated operation ID."""
        if (revision.gate(context) if revision else context.gate()) != "allowed" or not (line := self._approved.get(guidance_id)):
            return ProviderResult(None, ProviderObservation("unavailable", failure=ProviderFailure("unavailable")))
        if self._executor.requires_voice_revision and revision is None:
            return ProviderResult(None, ProviderObservation("unavailable", failure=ProviderFailure("request_rejected")))
        settings = self._settings
        state = configured_availability(settings)
        if not self._allow_synthesis or state == "disabled":
            return ProviderResult(None, ProviderObservation("disabled", failure=ProviderFailure("disabled")))
        if state == "missing_credentials":
            return ProviderResult(None, ProviderObservation(state, failure=ProviderFailure("missing_credentials")))
        assert settings.api_key is not None
        key = settings.api_key.get_secret_value()
        if (not settings.model_id or not settings.voice_id or not OPERATION_ID.fullmatch(operation_id)
                or key in line.text):
            return ProviderResult(None, ProviderObservation("unavailable", failure=ProviderFailure("request_rejected")))

        now = monotonic()
        cacheable = self._cache_static_audio and line.cacheable
        if cacheable and (cached := self._cache.get(guidance_id)):
            if cached[0] > now:
                return ProviderResult(cached[1], ProviderObservation("available", latency_ms=0))
            del self._cache[guidance_id]

        async def request() -> httpx.Response:
            params = {"output_format": OUTPUT_FORMAT}
            if self._zero_retention:
                params["enable_logging"] = "false"
            return await bounded_response(
                settings, "POST", f"/v1/text-to-speech/{settings.voice_id}",
                headers={"xi-api-key": key}, params=params,
                payload=narration_payload(line.text, settings.model_id),
                media_type=AUDIO_TYPE, max_bytes=MAX_AUDIO_BYTES, transport=self._transport,
            )

        result = await self._executor.execute(settings, request, _mp3, billable_operation_id=operation_id)
        if (revision.gate(context) if revision else context.gate()) != "allowed":
            return ProviderResult(None, ProviderObservation("unavailable", failure=ProviderFailure("unavailable")))
        if cacheable and result.ok and result.value is not None:
            self._cache[guidance_id] = (monotonic() + CACHE_TTL, result.value)
            if len(self._cache) > MAX_CACHED_CLIPS:
                self._cache.popitem(last=False)
        return result
