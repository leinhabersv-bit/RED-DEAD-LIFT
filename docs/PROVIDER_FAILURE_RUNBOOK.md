# Staging provider failure runbook

Use this runbook for SafeMove staging once the shared provider infrastructure
is wired into approved adapters. Until then, reproduce failures in the
credential-free suite. See [provider reliability](PROVIDER_RELIABILITY.md) for
thresholds and [CI reproduction](../README.md#continuous-integration) for the
full verification steps.

## Contain

1. Preserve deterministic screening, assessment, and visual warnings. Confirm
   optional audio and provider-selected guidance can be suppressed. Cancel
   pending enhancement and stop previously queued audio when safety changes.
2. For a sustained outage, unsafe output, unknown spend, or suspected exposure,
   set the affected provider's approved staging configuration flag to `0`
   using the deployment owner's process. Keep the other provider independent.
   During a credential incident, revoke the affected key via the workspace
   owner and record the incident through the approved channel.
3. Record deployment revision, time window, provider, circuit state, status
   code, sanitized counters, and whether local fallback remained available.
   Keep keys, health details, prompts, recordings, media, raw vendor errors,
   and payloads out of incident material.

## Triage

| Signal | Action |
| --- | --- |
| 401 or 403 | Check credential rotation, permissions, workspace and egress allowlist with the account owner. Pause live investigation pending clearance. |
| DNS, connection, TLS or timeout | Review staging resolver, egress and trust-store configuration from approved telemetry. Maintain TLS verification. A timeout can leave the remote charge indeterminate. |
| 429, circuit open, or local budget rejection | Inspect attempt counts and current workspace quota. Respect the cooldown. Preserve operation IDs and keep the fallback active. |
| 500/502/503/504 or invalid payload | Review sanitized status, deployment changes and provider status information. Reproduce with synthetic fixtures. Maintain response size, schema and media validation. |
| Duplicate or stale response | Keep the operation reserved. Verify revision propagation and playback cancellation. A stale result must not alter current visual guidance. |
| Both providers affected | Keep both optional paths suppressed. Inspect shared staging egress and app configuration, then confirm core assessment independently. |

## Reproduce and recover

1. In a review checkout with no provider credentials, run the provider tests
   and the in-memory benchmark from the [reproduction section](PROVIDER_RELIABILITY.md#offline-suite-and-benchmark).
   Run contract and mock verification and exercise the no-audio visual path.
2. Review the actual deployed adapter for independent retries, cross-worker
   budget state, and discarded late responses. Restarting a worker resets local
   circuit, budget, and dedupe state. Reconcile ambiguous charges before reuse
   of the affected operation IDs.
3. Keep providers disabled until the deployment owner and P5 clear recovery.
   A live catalog probe requires billing clearance for its exact endpoint.
   Synthesis or inference requires separate approval. Restore one provider at
   a time with its approved scope and budget, then observe circuit state and
   fallback from sanitized metrics. If checks regress, disable that provider
   and keep the core flow on its deterministic path.
