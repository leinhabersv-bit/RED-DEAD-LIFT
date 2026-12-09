"""Perform read-only gateway probes for the configured Supabase project."""

from dataclasses import dataclass
from typing import Literal

import httpx

from backend.app.supabase_config import (
    TIMEOUT_SECONDS,
    SupabaseConfigurationError,
    SupabaseSettings,
    load_supabase_settings,
)

Outcome = Literal["reachable", "accepted", "rejected", "inconclusive", "timeout", "network_error", "skipped"]


@dataclass(frozen=True)
class Probe:
    outcome: Outcome
    status_code: int | None = None


@dataclass(frozen=True)
class Verification:
    network: Probe
    publishable: Probe
    secret: Probe

    @property
    def succeeded(self) -> bool:
        return self.network.outcome == "reachable" and all(
            check.outcome == "accepted" for check in (self.publishable, self.secret)
        )


def _get(client: httpx.Client, path: str, key: str | None = None) -> Probe:
    try:
        with client.stream("GET", path, headers={"apikey": key} if key else {}) as response:
            return Probe("reachable", response.status_code)
    except httpx.TimeoutException:
        return Probe("timeout")
    except httpx.RequestError:
        return Probe("network_error")


def _credential(probe: Probe, *, gateway_requires_key: bool = True) -> Probe:
    status = probe.status_code
    if status is None:
        return probe
    if status in (401, 403):
        return Probe("rejected", status)
    if 200 <= status < 300 and gateway_requires_key:
        return Probe("accepted", status)
    return Probe("inconclusive", status)


def verify(
    settings: SupabaseSettings, *, transport: httpx.BaseTransport | None = None,
) -> Verification:
    skipped = Probe("skipped")
    with httpx.Client(
        base_url=settings.url, transport=transport, timeout=TIMEOUT_SECONDS,
        trust_env=False, follow_redirects=False,
    ) as client:
        network = _get(client, "/auth/v1/health")
        if network.status_code not in (200, 401, 403):
            return Verification(network, skipped, skipped)
        publishable = _credential(
            _get(client, "/auth/v1/health", settings.publishable_key.get_secret_value()),
            gateway_requires_key=network.status_code in (401, 403),
        )
        secret = skipped
        if settings.secret_key is not None:
            # This reads the Data API OpenAPI status only. No tables are queried.
            secret = _credential(_get(client, "/rest/v1/", settings.secret_key.get_secret_value()))
        return Verification(network, publishable, secret)


def main() -> int:
    try:
        result = verify(load_supabase_settings())
    except SupabaseConfigurationError as exc:
        print(f"Configuration error: {exc}")
        return 2
    for label, probe in (
        ("Network", result.network), ("Publishable key", result.publishable), ("Secret key", result.secret),
    ):
        status = f" (HTTP {probe.status_code})" if probe.status_code is not None else ""
        print(f"{label}: {probe.outcome}{status}")
    return 0 if result.succeeded else 1


if __name__ == "__main__":
    raise SystemExit(main())
