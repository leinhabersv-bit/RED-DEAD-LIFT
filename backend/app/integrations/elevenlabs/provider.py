import asyncio
import os
import re
from dataclasses import dataclass, field

import httpx

from ..transport import ProviderFailure, ProviderStatus, post_bytes, timeout_from_env


ELEVENLABS_TTS_URL = "https://api.elevenlabs.io/v1/text-to-speech/"
MODEL_DEFAULT = "eleven_multilingual_v2"


@dataclass
class ElevenLabsSpeech:
    api_key: str = field(default="", repr=False)
    voice_id: str = ""
    model_id: str = MODEL_DEFAULT
    timeout: float = 5.0
    zero_retention: bool = False
    transport: httpx.AsyncBaseTransport | None = None
    status: ProviderStatus = field(init=False)

    def __post_init__(self):
        if not self.api_key:
            self.status = ProviderStatus(provider="elevenlabs", state="unconfigured", reason="missing_api_key")
        elif not re.fullmatch(r"[A-Za-z0-9_-]{1,128}", self.voice_id) or not self.model_id:
            self.status = ProviderStatus(provider="elevenlabs", state="unconfigured", reason="missing_or_invalid_voice_or_model")
        else:
            self.status = ProviderStatus(provider="elevenlabs", state="configured")

    @classmethod
    def from_env(cls) -> "ElevenLabsSpeech":
        return cls(
            api_key=os.getenv("ELEVENLABS_API_KEY", "").strip(),
            voice_id=os.getenv("ELEVENLABS_VOICE_ID", "").strip(),
            model_id=os.getenv("ELEVENLABS_MODEL_ID", MODEL_DEFAULT).strip(),
            timeout=timeout_from_env("ELEVENLABS_TIMEOUT_SECONDS", 5),
            zero_retention=os.getenv("ELEVENLABS_ZERO_RETENTION", "").lower() == "true",
        )

    async def synthesize(self, text: str) -> bytes:
        try:
            async with asyncio.timeout(self.timeout), httpx.AsyncClient(
                timeout=self.timeout, transport=self.transport, trust_env=False,
            ) as client:
                params = {"output_format": "mp3_44100_128"}
                if self.zero_retention:
                    params["enable_logging"] = "false"
                return await post_bytes(
                    client, ELEVENLABS_TTS_URL + self.voice_id,
                    headers={"xi-api-key": self.api_key, "Accept": "audio/mpeg"},
                    params=params, payload={"text": text, "model_id": self.model_id},
                    media_type="audio/mpeg", max_bytes=2_000_000,
                )
        except TimeoutError:
            raise ProviderFailure("timeout") from None
