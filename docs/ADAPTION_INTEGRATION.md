# SafeMove Adaption integration

## Verification status

The local `backend/.env` is ignored and untracked. An Adaption key is present,
and `ADAPTION_ENABLED=0` remains in the file. A process-only override passed
offline configuration validation on December 10, 2026.

Adaption documents the read-only `GET /api/v1/models` at
`https://api.prod.adaptionlabs.ai`. It uses a Bearer key and supports an
optional `X-Organization-Id`. The response lists models visible to the caller.
The published documentation does not establish that this specific request is
non-billable. The live probe stays paused until pricing or hackathon credit
coverage is confirmed and the project owner clears the request.
[Model catalog](https://docs.adaptionlabs.ai/api/resources/models/methods/list) ·
[Adaption FAQ](https://docs.adaptionlabs.ai/resources/faq/) ·
[Adaption support](https://docs.adaptionlabs.ai/resources/support)

HTTPS reachability, authentication, HTTP status, catalog access, model IDs,
and account permissions are pending. No authenticated request was sent.

## Local setup

Run from the repository root with Python 3.13. Reuse an existing virtual
environment and `backend/.env` when present. Add the key to `backend/.env`
through a local editor. Keep provider settings out of frontend environment
files, screenshots, CI output, shell history, and support tickets.

| Backend setting | Purpose |
| --- | --- |
| `ADAPTION_ENABLED` | Leave at `0` in the file. Use a process override for validation. |
| `ADAPTION_API_KEY` | Server-only Bearer credential. Use the least-privileged key available. |
| `ADAPTION_BASE_URL` | Optional. The only supported origin is `https://api.prod.adaptionlabs.ai`. |
| `ADAPTION_ORGANIZATION_ID` | Optional organization selector. Set only for the intended account. |
| `ADAPTION_MODEL_ID` | Optional exact catalog ID. Leave empty until P1 and P2 review the choice. |
| `ADAPTION_TIMEOUT_SECONDS` | Per-attempt timeout, default 5 seconds, range 1–30. |
| `ADAPTION_MAX_RETRIES` | Default 1 for eligible replay-safe consumers. The standalone verifier makes one attempt. |

### macOS Terminal

```sh
test -x .venv/bin/python || python3.13 -m venv .venv
.venv/bin/python -m pip install -r backend/requirements.txt
test -e backend/.env || cp backend/.env.example backend/.env
git check-ignore -v backend/.env
git ls-files -- backend/.env
ADAPTION_ENABLED=1 .venv/bin/python -m backend.scripts.verify_ai_providers --provider adaption
```

### Windows PowerShell

```powershell
if (-not (Test-Path .\.venv\Scripts\python.exe)) { py -3.13 -m venv .venv }
.\.venv\Scripts\python.exe -m pip install -r backend/requirements.txt
if (-not (Test-Path backend/.env)) { Copy-Item backend/.env.example backend/.env }
git check-ignore -v backend/.env
git ls-files -- backend/.env
cmd.exe /d /c 'set ADAPTION_ENABLED=1&& .\.venv\Scripts\python.exe -m backend.scripts.verify_ai_providers --provider adaption'
```

`git check-ignore` should show a matching rule and `git ls-files` should be
empty. Offline verification should print `adaption: unknown` when the
enabled settings and credential format pass validation. `missing_credentials`
means the key is empty or absent. A configuration error reports the setting
name. `disabled` with the override set can indicate mock mode is active via
`SAFEMOVE_ENV=mock` or `SAFEMOVE_ENABLE_MOCK=1`. Keep that safeguard in place
for mock work and use a separate local development process for a cleared probe.

## One catalog request after clearance

Use the applicable command only after the project owner confirms billing or
credit coverage and clears one request. Both commands scope the override to
the verifier and target Adaption alone. The verifier sends one HTTPS GET
with no request body. It refuses redirects and skips retries.

macOS Terminal

```sh
ADAPTION_ENABLED=1 .venv/bin/python -m backend.scripts.verify_ai_providers --provider adaption --live
```

Windows PowerShell

```powershell
cmd.exe /d /c 'set ADAPTION_ENABLED=1&& .\.venv\Scripts\python.exe -m backend.scripts.verify_ai_providers --provider adaption --live'
```

| Result | Interpretation |
| --- | --- |
| HTTP 200 with a valid catalog | HTTPS reached and the authenticated catalog request succeeded. The verifier prints sorted, deduplicated model IDs. An empty list is a valid response with no visible models. |
| `not_listed` after a valid response | Catalog access worked, but the configured model was absent. Verify the exact ID and organization. The command exits nonzero. |
| HTTP 401 | HTTPS reached. Authentication was rejected. Check locally for a stale or incorrect key. |
| HTTP 403 | HTTPS reached. Catalog permission was denied. Review the key scope and organization with the account owner. |
| HTTP 429 or 5xx | HTTPS reached. Catalog access remains unverified. Record the status and review rate or service conditions before arranging another attempt. |
| `network_error`, `timeout`, or `invalid_response` | Catalog access remains unverified. Check DNS or trusted egress, or record the sanitized HTTP status if available. Avoid dumping vendor responses or request headers. |

A successful catalog check establishes catalog access only. Inference,
training, dataset permissions, retention, and spending controls require
separate account review. Keep returned IDs within the SafeMove team when
they refer to private models.

## P1 and P2 handoff

- **P1** owns the movement fixtures and expected abstention outcomes. Record
  fixture revisions, model or inference-stack identifiers proposed for later
  review, and acceptance criteria. Use synthetic IDs and derived synthetic
  movement measurements in the evaluation fixtures.
- **P2** owns safety policy and future provider adaptation. Supply the current
  authorized safety decision and movement context to the shared gate. Recheck
  both before publishing a result. Limit selection to locally reviewed option
  IDs and record the expected fallback for each fixture.
- **P5** reviews project and key scopes, supported request/response fields,
  egress, retention, billing and spend limits, and any persistence, tools,
  connectors or memory settings. Obtain explicit approval before inference,
  training or dataset generation. Keep personal and health data, raw video,
  credentials, and production records out of the evaluation and provider calls.

## Offline evaluation protocol

1. Freeze the synthetic fixtures and a P1/P2-reviewed answer sheet in the
   evaluation branch. Record revision, model/stack ID if proposed, deterministic
   fallback, and permitted option IDs. Run the deterministic baseline and a
   fake provider against the same cases.
2. Include eligible selection and caution restricted to the approved subset.
   Include urgent and consult decisions, unavailable or low-confidence
   movement, movement/session mismatch, an unknown option, malformed output,
   and simulated timeouts, permission failures, rate limits and outages.
   Use in-memory fake replies and assert that blocked cases perform zero
   provider calls. Check that eligible failures return the approved fallback
   or unavailable when there is no approved fallback.
3. Record counts by scenario for reviewed selections, correct abstentions,
   deterministic fallbacks, unavailable outcomes, and unexpected calls or
   unsafe outputs. Record local adapter latency separately from any future
   provider latency. Require every safety and privacy assertion to pass and
   zero blocked calls or unapproved options before P1 and P2 review.
4. Run the existing safety-gate and simulated catalog coverage with
   `python -m pytest -q backend/tests/test_ai_providers.py` in the Python 3.13
   virtual environment. Record the test result and fixture revision. The
   evaluation does not require credentials or run live in CI.

Remaining work includes account-specific catalog cost and access, selection
and review of an exact model or stack, retention and cost approval, and
P1/P2 signoff on the synthetic evaluation. Feature adapter wiring and any
live generation belong to a separately approved milestone.
Use the [shared resilience policy](PROVIDER_RELIABILITY.md) when wiring the
adapter. Operations with uncertain billing or side effects use one attempt.
