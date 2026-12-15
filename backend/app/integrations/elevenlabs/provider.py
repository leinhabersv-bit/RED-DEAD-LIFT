from dataclasses import dataclass, field
from math import ceil
import os

import httpx

from ...ai_providers.narration import narration_payload
from ...ai_providers.config import ProviderConfiguration, ProviderConfigurationError, ProviderSettings
from ...ai_providers.reliability import InvalidProviderResponse, ProviderExecutor, bounded_response
from ..transport import ProviderFailure, ProviderStatus


def validate_mp3(response: httpx.Response) -> bytes:
    audio = response.content
    offset = 0
    if audio.startswith(b"ID3"):
        if len(audio) < 10 or any(byte >= 128 for byte in audio[6:10]):
            raise InvalidProviderResponse
        size = sum(byte << shift for byte, shift in zip(audio[6:10], (21, 14, 7, 0)))
        offset = 10 + size
        if audio[3] == 4 and audio[5] & 0x10:
            offset += 10  # ID3v2.4 footer
    header = audio[offset:offset + 4]
    # mp3_44100_128 starts with an MPEG-1 Layer III frame at 44.1 kHz.
    if len(header) != 4 or header[0] != 0xff or header[1] & 0xfe != 0xfa or header[2] & 0xfc != 0x90:
        raise InvalidProviderResponse
    if len(audio) - offset < 417 + ((header[2] >> 1) & 1):
        raise InvalidProviderResponse
    return audio


@dataclass
class ElevenLabsSpeech:
    settings: ProviderSettings = field(default_factory=lambda: ProviderSettings("elevenlabs", enabled=False))
    executor: ProviderExecutor = field(default_factory=ProviderExecutor)
    transport: httpx.AsyncBaseTransport | None = None
    zero_retention: bool = False
    status: ProviderStatus = field(init=False)

    def __post_init__(self) -> None:
        reason = None
        if self.settings.provider != "elevenlabs":
            raise ProviderConfigurationError("ElevenLabs speech requires ElevenLabs settings.")
        if not self.settings.enabled:
            reason = "disabled"
        elif not self.settings.api_key:
            reason = "missing_api_key"
        elif not self.settings.voice_id or not self.settings.model_id:
            reason = "missing_or_invalid_voice_or_model"
        self.status = ProviderStatus(
            provider="elevenlabs", state="unconfigured" if reason else "configured", reason=reason,
        )

    @classmethod
    def from_env(cls) -> "ElevenLabsSpeech":
        try:
            config = ProviderConfiguration.from_mapping(os.environ, only="elevenlabs")
            retention = os.getenv("ELEVENLABS_ZERO_RETENTION", "false").strip().lower()
            if config.elevenlabs.enabled and retention not in {"1", "0", "true", "false"}:
                raise ProviderConfigurationError("Invalid ELEVENLABS_ZERO_RETENTION.")
            return cls(config.elevenlabs, zero_retention=retention in {"1", "true"})
        except ProviderConfigurationError:
            provider = cls()
            provider.status = ProviderStatus(provider="elevenlabs", state="unconfigured", reason="invalid_configuration")
            return provider

    async def synthesize(self, text: str, *, operation_id: str) -> bytes:
        if self.status.state == "unconfigured":
            raise ProviderFailure("request_rejected")

        async def request() -> httpx.Response:
            assert self.settings.api_key and self.settings.model_id and self.settings.voice_id
            params = {"output_format": "mp3_44100_128"}
            if self.zero_retention:
                params["enable_logging"] = "false"
            return await bounded_response(
                self.settings, "POST", f"/v1/text-to-speech/{self.settings.voice_id}",
                headers={"xi-api-key": self.settings.api_key.get_secret_value()},
                params=params, payload=narration_payload(text, self.settings.model_id),
                media_type="audio/mpeg", max_bytes=2_000_000, transport=self.transport,
            )

        result = await self.executor.execute(self.settings, request, validate_mp3, billable_operation_id=operation_id)
        if result.value is None:
            failure = result.observation.failure
            assert failure is not None
            delay = failure.retry_after_seconds
            raise ProviderFailure(failure.code, retry_after_seconds=ceil(delay) if delay is not None else None)
        return result.value
