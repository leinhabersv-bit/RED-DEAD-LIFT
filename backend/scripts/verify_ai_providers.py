"""Inspect AI provider configuration or explicitly run read-only catalog probes."""

import argparse
import asyncio
from dataclasses import replace
import json
from typing import Literal

from backend.app.ai_providers.config import Provider, ProviderConfigurationError, load_provider_configuration
from backend.app.ai_providers.readiness import check_catalog, check_voice_catalog
from backend.app.ai_providers.reliability import ProviderExecutor, ProviderObservation


def _report_failure(observation: ProviderObservation) -> None:
    if failure := observation.failure:
        print(f"  {failure.code}" + (f" (HTTP {failure.http_status})" if failure.http_status else ""))
        if failure.http_status:
            print("  HTTPS reached; catalog access not verified.")
            if failure.http_status == 401:
                print("  Authentication rejected.")
            elif failure.http_status == 403:
                print("  Catalog permission denied; check account and key scope.")
        elif observation.attempts:
            print("  No HTTP status available; HTTPS and authentication not verified.")


async def run(*, live: bool, provider: Provider | None = None,
              catalog: Literal["models", "voices"] = "models") -> int:
    if catalog == "voices" and (provider != "elevenlabs" or not live):
        print("Voice catalog requires --provider elevenlabs --live.")
        return 2
    try:
        configuration = load_provider_configuration(only=provider) if provider else load_provider_configuration()
    except ProviderConfigurationError as exc:
        print(f"Configuration error: {exc}")
        return 2
    executor = ProviderExecutor()
    failed = False
    attempted = False
    print(f"Mode: {'catalog probes' if live else 'offline configuration'}")
    for settings in (configuration.adaption, configuration.elevenlabs):
        if provider and settings.provider != provider:
            continue
        if not live:
            state = executor.availability(settings).state
            print(f"{settings.provider}: {state}")
            failed |= provider is not None and state == "missing_credentials"
            continue
        # Manual readiness checks are never replayed, regardless of the service retry setting.
        settings = replace(settings, max_retries=0)
        if catalog == "voices":
            voice_result = await check_voice_catalog(settings, executor)
            observation = voice_result.observation
            attempted = observation.attempts > 0
            print(f"elevenlabs voices: {observation.state}")
            if voice := voice_result.value:
                print(f"  HTTPS reached (HTTP {voice.http_status}); voice catalog accessible.")
                print(f"  returned voices: {voice.voice_count}; more pages: {voice.has_more}")
                print(f"  configured voice: {voice.configured_voice}")
            _report_failure(observation)
            failed = not voice_result.ok or (voice is not None and voice.configured_voice in {"not_seen", "not_listed"})
            continue
        result = await check_catalog(settings, executor)
        observation = result.observation
        attempted |= observation.attempts > 0
        print(f"{settings.provider}: {observation.state}")
        if result.value is not None:
            print(f"  catalog validated, configured model: {result.value.configured_model}")
            if settings.provider == "adaption":
                print(f"  HTTPS reached (HTTP {result.value.http_status}); authenticated catalog accessible.")
                print("  model IDs: " + json.dumps(result.value.model_ids))
                print("  Permissions verified for catalog access only.")
            else:
                print(f"  HTTPS reached (HTTP {result.value.http_status}); model catalog accessible.")
                print(f"  returned models: {result.value.model_count}; this endpoint can respond without a key.")
                if settings.model_id:
                    support = result.value.configured_model_supports_tts
                    print(f"  configured model supports text to speech: {support if support is not None else 'unknown'}")
                    failed |= support is False
        _report_failure(observation)
        if settings.enabled and (result.value is None or result.value.configured_model == "not_listed"):
            failed = True
    if live and not attempted:
        print("No catalog request was made.")
        return 1
    return int(failed)


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--provider", choices=("adaption", "elevenlabs"), help="Check only the selected provider.")
    parser.add_argument("--catalog", choices=("models", "voices"), default="models", help="Select the metadata request.")
    parser.add_argument("--live", action="store_true", help="Run one metadata GET per selected enabled provider after approval.")
    args = parser.parse_args()
    return asyncio.run(run(live=args.live, provider=args.provider, catalog=args.catalog))


if __name__ == "__main__":
    raise SystemExit(main())
