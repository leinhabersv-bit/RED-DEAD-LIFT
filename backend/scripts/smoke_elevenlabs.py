"""Verify bilingual text offline or synthesize one approved synthetic safety message."""

import argparse
from base64 import b64decode
import os
from pathlib import Path
import re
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
            or args.locale is None or args.receipts is None or not args.approval
            or not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9_-]{0,79}", args.approval)):
        print("Live smoke requires development settings, the approved voice, model, locale and approval ID, and a private receipt directory.")
        return 2
    stem = args.receipts / f"elevenlabs-synthesis-{args.approval}"
    try:
        with stem.with_suffix(".used").open("x", encoding="utf-8") as receipt:
            receipt.write("Reserved before send. Keep this receipt even if the outcome is unknown.\n")
            receipt.flush()
            os.fsync(receipt.fileno())
    except FileExistsError:
        print("Synthesis approval already consumed. Provider attempts: 0.")
        return 2
    except OSError:
        print("Receipt reservation failed. Provider attempts: 0.")
        return 2
    provider.executor = ProviderExecutor(budgets={"elevenlabs": RequestBudget(max_requests=1)})

    with patch.dict(os.environ, {"SAFEMOVE_ENABLE_MOCK": "1"}), isolated_client(provider) as client:
        result = client.post("/api/voice/speak", json={**PAYLOAD, "language": args.locale}).json()
    observation = provider.executor.availability(provider.settings)
    if result["status"] != "audio" or result["text"] != MESSAGES[args.locale]:
        http_status = observation.failure.http_status if observation.failure else None
        print(f"Synthesis unverified ({result['reason']}). Attempts {observation.attempts}, HTTP {http_status or 'unknown'}.")
        print("Reconcile the consumed receipt before any new approval.")
        return 1
    try:
        with stem.with_suffix(".mp3").open("xb") as output:
            output.write(b64decode(result["audio_base64"], validate=True))
    except OSError:
        print("One POST succeeded but the private audio artifact could not be saved. Reconcile the consumed receipt.")
        return 1
    print(f"Received one {args.locale} MP3. HTTP 200, one POST in {observation.latency_ms} ms. Compare it with the approved text before sign-off.")
    return 0


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--live", action="store_true", help="Execute one approved, billable synthesis.")
    parser.add_argument("--voice", help="Exact approved ElevenLabs voice ID.")
    parser.add_argument("--model", help="Exact approved ElevenLabs model ID.")
    parser.add_argument("--locale", choices=tuple(MESSAGES), help="One approved synthetic message locale.")
    parser.add_argument("--approval", help="Recorded synthesis approval ID from the account owner.")
    parser.add_argument("--receipts", type=Path, help="Pre-existing private receipt directory on the authorized runner.")
    return run(parser.parse_args())


if __name__ == "__main__":
    raise SystemExit(main())
