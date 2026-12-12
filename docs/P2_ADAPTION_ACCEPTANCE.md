# P2 Adaption acceptance audit

Reviewed December 12, 2026 on the P2 checkout based on `284a919`. The P2 branch predates the merge of P5's resilience layer. The checkout now carries the unchanged configuration, executor, readiness probe and two CLI files from P5's merge so the adapter and offline checks run together. P5 should integrate the P2 delta on the agreed base. [P5 merge](https://github.com/leinhabersv-bit/RED-DEAD-LIFT/pull/16)

## Provider contract and runtime controls

| Area | Reconciliation |
| --- | --- |
| Flags | `ADAPTION_ENABLED` is P5's master provider flag and defaults off. Global mock mode and legacy `ADAPTION_MODE=mock` select the labelled mock. Legacy `ADAPTION_MODE=live` cannot enable egress. The app reports `unconfigured` and serves deterministic fallback when live is requested and prerequisites are missing. With credentials and model configured it reports `deployment_controls_required`. The dedicated CLI uses P5's config loader, with process settings taking precedence over `backend/.env`. |
| Request | One bearer-authenticated `POST /api/v1/chat/completions` to the fixed Adaption HTTPS origin. Direct model ID, `stream=false`, `store=false`, strict JSON schema and at most 768 completion tokens including reasoning. The payload includes task, locale, movement and the allowlisted finding/practice pairs. The adapter sends no tools or history and validates the model reported by the response. `store=false` controls completion retrieval. The account owner must confirm Adaption and any upstream processing, logging and retention for the exact account and model. [Chat Completions reference](https://docs.adaptionlabs.ai/api/resources/chat/subresources/completions/methods/create) |
| Timeout and replay | P5's `ADAPTION_TIMEOUT_SECONDS` defaults to 5 seconds with an integer range of 1–30. The executor applies the deadline to the single attempt. Every inference requires a stable operation ID, including after a timeout, network error, 429, 5xx or cancellation. Neither the adapter nor the HTTP transport retries the POST or follows redirects. The Chat reference gives no inference idempotency guarantee. If adopting the SDK later, explicitly disable its automatic retries for this operation. [SDK retry behavior](https://docs.adaptionlabs.ai/api/python/#retries) |
| Quota and circuit | P5's default per-worker budget is 12 starts per rolling 60 seconds and one concurrent Adaption operation. The route derives its operation ID from owner-checked session and analysis references, task, language and optional finding. The ID stays local. P5 retains reservations for 15 minutes, including unsuccessful or cancelled attempts. There are up to 256 reservations per worker. Three qualifying failures open the circuit, and an auth rejection opens it immediately. Cooldown is at least 30 seconds and can reflect `Retry-After` up to 15 minutes. These local limits reset on restart. |
| Logs | The shared executor emits provider, state, fixed failure code, attempts and latency. Its counters include budget and duplicate rejections, timeouts, cancellations and fallback. Leave HTTP wire traces and request/response logging off in the app, gateway and runner. Exclude bodies, prompts, replies, credentials and operation IDs from logs and evidence. |
| Safety and fallback | P2 evaluates current owner-scoped evidence and SAFE-GATE before admission. Provider calls require eligible guidance with allowlisted pairs. The adapter requires exactly one selection per pair with a known emphasis. Rejected replies fall back to server-rendered text and unchanged practice IDs. The route re-evaluates safety before returning asynchronous output and discards that output if the current evaluation changed. |

Before enabling application traffic, P5 must put a shared, atomic admission control in the outbound path for every worker and deployment that uses the provider account. Reserve a stable key within the provider account/workspace before egress, retain ambiguous operations across restarts and rollouts until reconciled, enforce shared rate and concurrency limits and a hard credit ceiling, and fail closed if admission is unavailable. Use provider-side spend controls where available. Configure a deployment-wide kill switch and restrict its credential and exact HTTPS egress to the admitted runner or service. Exclude POST replays at the client, gateway and job layers for the same logical operation. Validate these controls across replicas before wiring the application to live Adaption. ElevenLabs runtime wiring is a separate phase.

## Offline evidence

| State | Evidence |
| --- | --- |
| Mock | The labelled `mock` path runs locally. An injected HTTP transport exercised the real adapter with synthetic English and Spanish squat pairs against the bundled `synthetic-v1` library. The checked-in expected answers are **pending P1/P2 review**. The local benchmark against that draft is engineering evidence, with model suitability and reviewed evaluation still pending. |
| Fallback | Seven blocked or limited cases recorded zero Adaption attempts. These covered urgent and consult holds, a stopped session, caution, a restricted movement, a contraindicated practice and low confidence. Eight invalid response cases returned the same safety, guidance and server-rendered copy as the deterministic baseline. Tests also cover ambiguous HTTP failures, wall timeout, cancellation, duplicate suppression, quota and redacted logs. |
| Verified live | Pending. No authenticated catalog GET or inference POST was sent in this audit. A future catalog success proves only catalog access. A separate successful inference smoke verifies the selected model and account for that one synthetic request. |

Use Python 3.13 from the repository root for the benchmark and smoke preparation. Run the route suite from `backend`.

The full backend suite passed 204 tests. Starlette emitted one `TestClient` deprecation warning about its HTTPX integration.

P5's in-memory benchmark returned the following local overhead on Windows with Python 3.13.15.

| Measurement | Samples | Median | P95 |
| --- | ---: | ---: | ---: |
| Direct async callback | 2,000 | 0.20 µs | 0.30 µs |
| Executor, admission and metrics | 2,000 | 13.00 µs | 28.90 µs |
| Mock catalog and JSON validation | 2,000 | 158.80 µs | 280.40 µs |
| Cancellation propagation | 250 | 19.40 µs | 46.98 µs |

```powershell
.\.venv\Scripts\python.exe -m backend.scripts.benchmark_provider_resilience --iterations 2000 --cancellations 250
.\.venv\Scripts\python.exe -m backend.scripts.smoke_adaption_inference
Push-Location backend
..\.venv\Scripts\python.exe -m pytest -q --durations=4
Pop-Location
```

## Approval A — one catalog GET

Record the project or account owner's authorization for one metadata request, intended account and credential scope, allowance for any catalog charge, and approved runner and egress. Keep the key in the isolated backend secret store. With the provider enabled only in the runner's environment, run the existing verifier once. The CLI pins the HTTPS origin, sends one GET with zero retries, and supports the documented organization selector. Preserve only the status and catalog evidence permitted by the owner. The catalog describes IDs exposed through Responses. Chat Completions access and strict-schema support for a specific ID require their own verification. [Model catalog reference](https://docs.adaptionlabs.ai/api/python/resources/models/methods/list)

```powershell
.\.venv\Scripts\python.exe -m backend.scripts.verify_ai_providers --provider adaption --live
```

## Approval B — one synthetic inference POST

Record P1/P2's approval of the exact direct hosted model and synthetic pair. Obtain separate P5 or account-owner approval of the account and scoped key, Chat Completions entitlement, provider and upstream retention, egress to `https://api.prod.adaptionlabs.ai`, and budget for one request capped at 768 output tokens plus the fixed input. Confirm the applicable Chat Completions pricing and cap with the account owner. The published hosted model pricing describes Responses. Use one isolated runner with an account-scoped credential and a private persistent receipt directory. Keep the receipt after success, failure or cancellation and reconcile account usage before approving another attempt. [Hosted model pricing](https://docs.adaptionlabs.ai/inference-stacks/models)

```powershell
.\.venv\Scripts\python.exe -m backend.scripts.smoke_adaption_inference --live --approval <approval-id> --receipts <private-receipt-directory> --expected-model <approved-model-id>
```

The probe reserves the approval receipt before sending the request and rejects reuse in that directory. It reports verification only if the returned model matches and the sole selection passes the production adapter's validation. Record the exact code revision, model, HTTP outcome, latency, attempted call count and approved billing evidence. The one-runner receipt does not substitute for deployment-wide admission.
