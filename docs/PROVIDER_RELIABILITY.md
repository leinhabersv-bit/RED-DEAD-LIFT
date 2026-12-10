# External provider reliability

Milestone 8D covers the shared Adaption and ElevenLabs infrastructure on
`feat/infrastructure`. The tests use synthetic fixtures and in-memory transport.
No application routes are registered here. Live provider verification, product
fallback integration, and production controls require separate validation.

## Failure handling and circuit breakers

Share one `ProviderExecutor` per application worker across feature adapters.
It maintains separate state for Adaption and ElevenLabs. The executor checks
credentials, admits the operation, applies an async deadline to each attempt,
and validates the response before returning it. HTTP error bodies and raw
transport exception messages stay outside the result and operational logs.
DNS, connection, and TLS failures share `network_error`. HTTP 401 and 403 share
`authentication_failed` while retaining the status. A 401 alone cannot identify
whether a key is invalid, expired, or revoked.

| State | Behavior |
| --- | --- |
| `closed` | Admit calls. Open after three consecutive completed operations with timeout, transport failure, 429, server error, or invalid response. A 401 or 403 opens immediately. A clean success or definitive request rejection clears the transient streak. |
| `open` | Reject new calls locally. Wait at least 30 seconds. On the triggering 429 or 5xx, honor a longer `Retry-After` up to 15 minutes for the local circuit cooldown. |
| `half_open` | Admit one operation after cooldown. Run one attempt. Success closes the circuit. Failure or cancellation reopens it. Parallel arrivals are rejected locally, and calls admitted before a newer circuit transition cannot close it. |

An injectable monotonic clock makes cooldowns and admission windows testable.
Circuit state and counters reset when the worker restarts. The latest completed
observation is distinct from the current circuit state. Inspect
`executor.metrics(provider).circuit` for current admission behavior.

Only reviewed replay-safe calls can retry. They retain the M8A limit of two
retries after the first attempt and bounded backoff. A 429 needs a usable
`Retry-After` within the existing two-second retry-delay limit. The standalone
catalog verifier uses one attempt. Synthesis and future inference with uncertain
side effects must supply a stable `billable_operation_id` and use one attempt.
Cancellation propagates to the caller. Results returned by a transport that
catches cancellation are discarded. Adapters must propagate cancellation and
must never clear the task's cancellation state.

## Local spending controls

`ProviderExecutor(budgets={...})` accepts `RequestBudget` values independently
for each provider. The defaults apply to operations explicitly marked billable:
12 admissions per rolling 60 seconds and one in-flight call per provider. The
supported bounds are 1–256 admissions, 1–3600 seconds and 1–4 concurrent calls.
ElevenLabs also requires an enabled provider with valid settings and explicit
`allow_synthesis=True` before attempting generation. The default is off.

Reserve an opaque operation ID before the first remote attempt. Reuse it for
the same logical operation across retries and duplicate caller actions. Each
provider in one executor retains up to 256 reservations for 15 minutes.
Failure, deadline, and cancellation retain the reservation and consume the
admission. In-flight slots are released and no waiting queue is created. Cache
hits for approved static cues do not consume admission. Saturated budgets or
duplicate operations return no new audio. Credential and circuit rejections
do not consume a reservation. A local admission counts requests, while the
vendor meters according to its own pricing rules.

Before enabling several workers or allowing replays outside the retention
window, use a shared durable store for atomic deduplication, quota and lease
reservation. Namespace operation keys by provider account/workspace and scope.
Keep indeterminate outcomes reserved until reconciled. Enforce a workspace
credit ceiling independently, audit its fail-closed behavior, and require
vendor-side quota controls where available. This milestone provisions no
distributed service or datastore changes.

## Safety and correlation

Use `CoachingRevision` to check a server-authoritative revision covering the
current assessment, safety decision, and cue authorization. Change or invalidate
the revision whenever new input can change eligibility, the assessment expires,
or a cue is withdrawn. P2 owns deciding when reported pain requires a refreshed
safety decision. While that decision is pending, invalidate the old revision.
P1 publishes the trusted abstention result when evidence is insufficient.

The shared helpers check the gate and revision before sending or using cached
audio and before returning asynchronously obtained content. With a revision,
Adaption selection must carry a `ProviderSelection` correlated to that exact
request. P2 attaches the validated correlation at its server adapter boundary.
A response for a different revision cannot select a cue. A reviewed local
fallback may still be used if the current context and cue authorization are
valid. Changed context suppresses the old fallback as well. P4 must recheck
the current revision before playback and stop active playback when it changes.
Visual warnings and the core assessment remain independent of providers.

## Observability

`executor.metrics(provider)` returns a worker-local snapshot with circuit
state, operations admitted, attempts submitted, completed successes and
failures, timeout and rate-limit attempts, cancellations, circuit rejections,
local budget rejections, duplicate suppressions, and fallback outcomes.
Latency is the admitted operation's elapsed time including any backoff. The
snapshot retains sample count, total and maximum. Pass the same executor to
the shared fallback helpers or call `record_fallback` at the adapter's fallback
boundary to count that outcome once. Safety blocks are separate from provider
fallback. The metric dimensions are the two provider names and fixed counter
keys. No per-user, request ID, cue text, credential, media, or raw payload
dimensions are retained. Export and aggregate these snapshots only through
approved telemetry. Leave HTTP wire tracing off.

## Offline suite and benchmark

From the repository root in the Python 3.13 environment:

```sh
python -m pytest -q backend/tests/test_provider_resilience.py backend/tests/test_ai_providers.py backend/tests/test_elevenlabs_readiness.py
python -m backend.scripts.benchmark_provider_resilience --iterations 2000 --cancellations 250
```

The suite exercises absent, invalid, expired and revoked credentials, permissions,
DNS and connection failures, TLS verification failures, timeout, 429, 500/502/503/504,
invalid JSON and schemas, malformed and oversized audio, cancellation, overlapping
outages, half-open recovery, admission limits, and stale or invalid guidance.
Credential causes are simulated. The test that drops movement confidence supplies
P1's resulting abstention. Pain tests invalidate a stale P2 authorization.
These are infrastructure and mock tests. They do not exercise deployed product
routes, browser playback, or real provider network and billing behavior.

The benchmark uses a single asyncio loop and synthetic callbacks. It reports
median and 95th-percentile time for a direct callback, executor operation,
in-memory catalog validation, and cancellation propagation. Results measure
local software overhead only.

Measured on macOS arm64 with Python 3.13.15:

| Measurement | Samples | Median | P95 |
| --- | ---: | ---: | ---: |
| Direct async callback | 2,000 | 0.04 µs | 0.08 µs |
| Executor, admission and metrics | 2,000 | 2.79 µs | 3.50 µs |
| MockTransport catalog and JSON validation | 2,000 | 23.62 µs | 26.92 µs |
| In-flight cancellation propagation | 250 | 30.67 µs | 31.59 µs |

## Integration handoff and live prerequisites

- **P1** supplies trustworthy movement revisions and low-confidence abstention.
  Define when an assessment expires and how revisions propagate to P2.
- **P2** integrates one shared executor for both providers, removes any
  independent automatic replay of paid or uncertain POSTs, validates request
  correlation, and invalidates old cue authorization before reassessment.
  The reviewed P2 Adaption adapter currently retries a transient POST inside
  its own transport. Resolve that before wiring the adapter. Agree on the
  reviewed ElevenLabs format and size profile, including differences between
  the P2 and shared voice implementations.
- **P4** preserves visual safety guidance as the primary channel. Gate playback
  by the current revision, cancel stale media, and handle missing audio quietly.
- **P5** reviews branch and contract boundaries, provider billing clearance,
  request shape and entitlements, egress, key scopes, voice licensing and
  retention, durable budgets and dedupe, staging telemetry, and kill-switch
  behavior before approved live verification. Review the [staging runbook](PROVIDER_FAILURE_RUNBOOK.md).
