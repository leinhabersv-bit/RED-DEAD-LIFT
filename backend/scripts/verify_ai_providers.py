"""Inspect AI provider configuration or explicitly run read-only catalog probes."""

import argparse
import asyncio

from backend.app.ai_providers.config import ProviderConfigurationError, load_provider_configuration
from backend.app.ai_providers.readiness import check_catalog
from backend.app.ai_providers.reliability import ProviderExecutor


async def run(*, live: bool) -> int:
    try:
        configuration = load_provider_configuration()
    except ProviderConfigurationError as exc:
        print(f"Configuration error: {exc}")
        return 2
    executor = ProviderExecutor()
    failed = False
    attempted = False
    print(f"Mode: {'catalog probes' if live else 'offline configuration'}")
    for settings in (configuration.adaption, configuration.elevenlabs):
        if not live:
            print(f"{settings.provider}: {executor.availability(settings).state}")
            continue
        result = await check_catalog(settings, executor)
        observation = result.observation
        attempted |= observation.attempts > 0
        print(f"{settings.provider}: {observation.state}")
        if result.value is not None:
            print(f"  catalog validated, configured model: {result.value.configured_model}")
        if failure := observation.failure:
            print(f"  {failure.code}" + (f" (HTTP {failure.http_status})" if failure.http_status else ""))
        if settings.enabled and (result.value is None or result.value.configured_model == "not_listed"):
            failed = True
    if live and not attempted:
        print("No catalog request was made.")
        return 1
    return int(failed)


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--live", action="store_true", help="Run metadata GETs after access and cost approval.")
    return asyncio.run(run(live=parser.parse_args().live))


if __name__ == "__main__":
    raise SystemExit(main())
