"""Inspect AI provider configuration or explicitly run read-only catalog probes."""

import argparse
import asyncio
from dataclasses import replace
import json

from backend.app.ai_providers.config import Provider, ProviderConfigurationError, load_provider_configuration
from backend.app.ai_providers.readiness import check_catalog
from backend.app.ai_providers.reliability import ProviderExecutor


async def run(*, live: bool, provider: Provider | None = None) -> int:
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
        result = await check_catalog(replace(settings, max_retries=0), executor)
        observation = result.observation
        attempted |= observation.attempts > 0
        print(f"{settings.provider}: {observation.state}")
        if result.value is not None:
            print(f"  catalog validated, configured model: {result.value.configured_model}")
            if settings.provider == "adaption":
                print(f"  HTTPS reached (HTTP {result.value.http_status}); authenticated catalog accessible.")
                print("  model IDs: " + json.dumps(result.value.model_ids))
                print("  Permissions verified for catalog access only.")
        if failure := observation.failure:
            print(f"  {failure.code}" + (f" (HTTP {failure.http_status})" if failure.http_status else ""))
            if settings.provider == "adaption":
                if failure.http_status:
                    print("  HTTPS reached; catalog access not verified.")
                    if failure.http_status == 401:
                        print("  Authentication rejected.")
                    elif failure.http_status == 403:
                        print("  Catalog permission denied; check organization and key scope.")
                elif observation.attempts:
                    print("  No HTTP status available; HTTPS and authentication not verified.")
        if settings.enabled and (result.value is None or result.value.configured_model == "not_listed"):
            failed = True
    if live and not attempted:
        print("No catalog request was made.")
        return 1
    return int(failed)


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--provider", choices=("adaption", "elevenlabs"), help="Check only the selected provider.")
    parser.add_argument("--live", action="store_true", help="Run one metadata GET per selected enabled provider after approval.")
    args = parser.parse_args()
    return asyncio.run(run(live=args.live, provider=args.provider))


if __name__ == "__main__":
    raise SystemExit(main())
