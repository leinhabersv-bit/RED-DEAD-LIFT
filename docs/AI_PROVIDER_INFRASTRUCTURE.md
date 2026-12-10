# SafeMove external AI provider infrastructure

Milestone 8A supplies shared, server-only configuration, request reliability,
safety gates, and read-only readiness probes. Milestone 8C adds offline-tested
voice infrastructure. Live generation and feature routing await approval and
coordinated integration.

Milestone 8D adds per-provider circuit breakers, local request budgets and
offline failure verification. See [provider resilience](PROVIDER_RELIABILITY.md)
for policy and [the staging runbook](PROVIDER_FAILURE_RUNBOOK.md) for incident steps.

## Architecture and ownership

P5 owns `backend/app/ai_providers/`, the verifier, and browser build
protections. P1 owns movement intelligence, Adaption model development, and
evaluation. P2 owns coaching, safety decisions, and provider adapters under
`backend/app/integrations/`. Both integration directories and
`ml/adaption/` are placeholders on the audited infrastructure tip. The
published P2 branch had zero unique commits relative to infrastructure. The
published branch list contained no `feat/movement-engine`. Published UI
branches had no overlapping provider infrastructure files in their
comparisons. Coordinate with P1 and P2 about unpublished work before wiring
their modules. [P2 branch comparison](https://github.com/leinhabersv-bit/RED-DEAD-LIFT/compare/feat/infrastructure...feat/personalization-safety)

Load configuration only when a future consumer needs it. Use one
`ProviderExecutor` per application process for bounded execution and
recent availability. The manual verifier makes catalog requests only.
Feature adapters can use `execute(settings, request, validate)` with a
trusted async transport callback and a strict response validator. Translate
expected SDK failures to the shared transport or validation failures. Validate
provider output again against the relevant approved application schema before
publication.

## Verified documentation and access

| Provider | Verified in official documentation | SafeMove account decisions still open |
| --- | --- | --- |
| Adaption | API keys use Bearer authentication at `https://api.prod.adaptionlabs.ai`. `GET /api/v1/models` describes models available to the caller and documents an optional `X-Organization-Id`. The Responses endpoint is `POST /api/v1/responses`. The provider also documents Adaptive Data and AutoScientist workflows. [Model catalog](https://docs.adaptionlabs.ai/api/resources/models/methods/list) · [Responses](https://docs.adaptionlabs.ai/api/resources/responses/methods/create) · [Overview](https://docs.adaptionlabs.ai/) | SafeMove's organization access, exact model or inference-stack ID and entitlements, training dataset approvals, cost limits, and data handling terms. |
| ElevenLabs | Server API keys use `xi-api-key` at `https://api.elevenlabs.io`. `GET /v1/models` lists models, `GET /v2/voices` lists voices, and `POST /v1/text-to-speech/{voice_id}` generates audio. Its docs describe restricted keys and endpoint-specific retention options. [Authentication](https://elevenlabs.io/docs/api-reference/authentication) · [Models](https://elevenlabs.io/docs/api-reference/models/list) · [Voices](https://elevenlabs.io/docs/api-reference/voices/search) · [Text to speech](https://elevenlabs.io/docs/api-reference/text-to-speech/convert) | SafeMove's workspace scopes, approved voice and TTS model IDs, rights to use the voice, spending and quota limits, and eligibility for required retention controls. |

The account details, live connectivity, model access, and any project-specific
policy are unverified. A successful catalog GET shows reachability and a
valid response shape. Some catalogs can respond without establishing
credential or synthesis privileges. A model listing also gives no assurance
of SafeMove's entitlement to a paid inference or synthesis operation.
An existing ElevenLabs pin remains in the repository. M8A uses the existing
`httpx` dependency and adds no SDK.

## Setup and configuration

Run from the repository root with Python 3.13. Keep any existing env file.

Windows PowerShell

```powershell
py -3.13 -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r backend/requirements.txt
if (-not (Test-Path backend/.env)) { Copy-Item backend/.env.example backend/.env }
.\.venv\Scripts\python.exe -m backend.scripts.verify_ai_providers
```

macOS Terminal

```sh
python3.13 -m venv .venv
./.venv/bin/python -m pip install -r backend/requirements.txt
test -e backend/.env || cp backend/.env.example backend/.env
./.venv/bin/python -m backend.scripts.verify_ai_providers
```

The default verifier parses configuration offline. It reports `disabled`,
`missing_credentials`, or `unknown` for a configured provider before any
observation. Process variables override `backend/.env`. Both providers
default off. Mock mode ignores both providers and their credentials.

| Backend variable | Default or purpose |
| --- | --- |
| `SAFEMOVE_ENV` | `development`, `mock`, or `production`. The existing development flag `SAFEMOVE_ENABLE_MOCK=1` also selects offline mock mode and is rejected in production. |
| `ADAPTION_ENABLED`, `ELEVENLABS_ENABLED` | Opt-in flags. Defaults are `0`. |
| `ADAPTION_API_KEY`, `ELEVENLABS_API_KEY` | Server-only credentials. Missing credentials leave an enabled provider unavailable without aborting app startup. |
| `ADAPTION_BASE_URL`, `ELEVENLABS_BASE_URL` | Optional explicit confirmation of the corresponding documented HTTPS origin. Custom hosts, paths, and redirects are excluded. |
| `*_TIMEOUT_SECONDS` | Five seconds per attempt by default. Accepted range is 1–30 seconds. |
| `*_MAX_RETRIES` | One retry by default, only for replay-safe operations selected by the adapter. Accepted range is 0–2. |
| `ADAPTION_MODEL_ID`, `ELEVENLABS_MODEL_ID` | Optional account-scoped IDs. No model is chosen by default. |
| `ADAPTION_ORGANIZATION_ID`, `ELEVENLABS_VOICE_ID` | Optional organization selector and approved voice ID. A voice catalog result can establish visibility. Synthesis entitlement requires separate verification. |

There are no new browser-public variables. Provider keys stay in the
ignored backend env file or an approved server secret store. Vite's public
allowlist remains narrow. The build rejects provider-named public settings,
recognized Adaption key markers, and configured provider key values copied
into public settings. Keep opaque keys out of all frontend files even if a
particular value cannot be recognized by a build-time scanner.

Once provider access and the cost of catalog checks have been explicitly
approved, append `--provider adaption --live` to check just Adaption. For
ElevenLabs, select it explicitly and choose `--catalog models` or
`--catalog voices`. The verifier issues one metadata GET per enabled provider
it checks, uses verified origins and documented headers, and prints sanitized
states. It sends no prompts, user records, or identifiers in a request body.
A live attempt fails if no request was made, a configured provider failed,
or a configured model was missing from its catalog. No live probe, model
inference, or synthesis was run for this milestone.

## Reliability and safety

- The executor applies an async deadline per attempt and preserves caller
  cancellation, including during retry delay. Total time is bounded by at
  most three attempts plus two bounded delays. Cancellation does not make
  a submitted remote operation safe to replay.
- Retries are opt-in for reviewed read-only operations. Network failures,
  timeouts, and selected temporary server errors are eligible. A 429 is
  replayed only with a valid `Retry-After` within the two-second delay budget.
  A longer hint is surfaced for scheduling outside the executor. Operations
  that can generate a charge or side effect, including inference, training,
  uploads, and synthesis, use one attempt by default.
- Probes cap catalog responses, reject unexpected encoding or content type,
  and validate response shape. HTTP failures, timeouts, and invalid data
  become structured internal failures. Logs contain provider names, safe
  result codes, attempts, and latency. Keep raw bodies, URLs with
  credentials, vendor errors, and prompts out of application responses and
  telemetry. Availability is the latest completed observation in a process.
  Its timestamp lets callers reason about staleness.
- The gate takes trusted deterministic safety and movement results.
  Consult and urgent, restricted movement, a mismatched or unavailable
  assessment, and abstention prevent actionable guidance and audio. P2
  must supply the current authorized decision and recheck it before
  publishing any asynchronous result.
- Provider selection can choose only a reviewed local catalog ID. Model
  text cannot become a diagnosis, injury probability, clearance, or
  unreviewed exercise instruction through this interface. On outage or
  invalid selection, return a marked local fallback when one has been
  approved. Otherwise signal unavailable and leave the core assessment
  available where implemented.
- Deliver visual safety and coaching independently of optional audio.
  If synthesis is disabled or unavailable, continue with visual guidance.
  Urgent messages never wait on synthesis. The shared ElevenLabs boundary
  validates the response before passing it to P2. P2 must cancel in-flight
  enhancement and recheck authorized context before delivery when safety changes.
- Keep raw camera recordings, frames, identifiable health data, access
  tokens, and unnecessary user data out of vendor requests. Use synthetic,
  minimized development inputs and approved static text. For future
  Adaption inference, require review of disablement of tools, connectors,
  memory, training and persistent conversation state. For ElevenLabs,
  confirm the workspace's approved retention and permitted voice use.

## M8B and M8C handoff

- **M8B, Adaption:** P1 confirms workspace access and the reviewed
  training/evaluation plan with permitted synthetic data. P2 confirms a
  server key, organization if needed, exact model or stack ID, documented
  response shape, minimum data policy, and evaluation criteria for selecting
  local options. P5 reviews outbound egress, access scope, cost approval,
  and fallback before any live generation. See the [Adaption integration
  guide](ADAPTION_INTEGRATION.md) for the current probe status and synthetic
  evaluation protocol.
- **M8C, ElevenLabs:** P2 confirms a restricted workspace API key, exact
  accessible voice and TTS model IDs, voice license, required language and
  audio formats, retention, and explicit cost authorization. P5 reviews
  spending limits, timeout and no-replay policies, and safe media delivery.
  P4 consumes the existing visual output independently of audio. See the
  [ElevenLabs integration guide](ELEVENLABS_INTEGRATION.md) for probe status,
  provider capabilities, and the concrete voice handoff.

Continue to use the [mock environment](MOCK_DEVELOPMENT.md). No provider
credentials are required for routine development or CI. Account verification
and production route registration await their respective milestones.
