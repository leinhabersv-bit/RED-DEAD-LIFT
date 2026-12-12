"""Exercise two fixed synthetic safety messages through the voice route."""

import argparse
from base64 import b64decode
import os
from pathlib import Path
from unittest.mock import patch

from fastapi.testclient import TestClient

from backend.app.ai_providers.controls import RequestBudget
from backend.app.ai_providers.reliability import ProviderExecutor
from backend.app.integrations.adaption.provider import MockCoachingProvider
from backend.app.integrations.elevenlabs.provider import ElevenLabsSpeech
from backend.app.personalization.repository import InMemoryUserIntelligenceRepository


MESSAGES = {
    "en": "Stop activity and contact your local emergency services now.",
    "es": "Detén la actividad y contacta ahora con los servicios de emergencia de tu zona.",
}
PAYLOAD = {"category": "safety_message", "safety_intake": {"red_flags": {"chest_pain": True}}}


def run(args: argparse.Namespace) -> int:
    offline = ElevenLabsSpeech()
    with patch.dict(os.environ, {"SAFEMOVE_ENV": "development", "SAFEMOVE_ENABLE_MOCK": "1"}):
        from backend.app.main import create_app

        def isolated_client(provider: ElevenLabsSpeech) -> TestClient:
            return TestClient(create_app(
                repository=InMemoryUserIntelligenceRepository(), coaching_provider=MockCoachingProvider(),
                speech_provider=provider,
            ))

        with isolated_client(offline) as client:
            for language, message in MESSAGES.items():
                result = client.post("/api/voice/speak", json={**PAYLOAD, "language": language}).json()
                if (result["status"] != "text_fallback" or result["audio_base64"] is not None
                        or result["text"] != message or result["visual_safety_message"] != message):
                    print(f"Offline {language} text verification failed. Provider attempts 0.")
                    return 1
    if not args.live:
        print("Verified English and Spanish text fallback. Provider attempts 0.")
        return 0

    provider = ElevenLabsSpeech.from_env()
    if (os.getenv("SAFEMOVE_ENV") != "development" or provider.status.state != "configured"
            or provider.settings.voice_id != args.voice or provider.settings.model_id != args.model
            or args.output is None):
        print("Live smoke requires development settings, the exact approved voice and model, and a private output directory.")
        return 2
    try:
        args.output.mkdir()
    except OSError:
        print("Use a new output directory under a private location. Provider attempts 0.")
        return 2
    provider.executor = ProviderExecutor(budgets={"elevenlabs": RequestBudget(max_requests=2)})

    with patch.dict(os.environ, {"SAFEMOVE_ENABLE_MOCK": "1"}), isolated_client(provider) as client:
        for language in MESSAGES:
            result = client.post("/api/voice/speak", json={**PAYLOAD, "language": language}).json()
            if result["status"] != "audio" or result["text"] != MESSAGES[language]:
                print(f"{language} smoke stopped. Status {result['status']}, reason {result['reason']}.")
                return 1
            (args.output / f"{language}.mp3").write_bytes(b64decode(result["audio_base64"], validate=True))
    print("Received both MP3s. Compare them with the verified English and Spanish text before sign-off.")
    return 0


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--live", action="store_true", help="Execute the approved, billable two-message smoke.")
    parser.add_argument("--voice", help="Exact approved ElevenLabs voice ID.")
    parser.add_argument("--model", help="Exact approved ElevenLabs model ID.")
    parser.add_argument("--output", type=Path, help="New directory under a private local path for the two MP3s.")
    return run(parser.parse_args())


if __name__ == "__main__":
    raise SystemExit(main())
