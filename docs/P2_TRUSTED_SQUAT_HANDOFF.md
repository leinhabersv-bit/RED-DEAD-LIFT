# P2 squat evidence handoff for P1, P3 and P4

The [synthetic fixture](examples/p2-squat-handoff.json) contains a matched authorization and squat result, the four reference fields used by clients, and expected outcomes. The reference request and fixture cases run against the P2 FastAPI routes in `backend/tests/test_trusted_squat.py`. Use an isolated synthetic owner or matching mock scenario. The test runner adjusts the fixed seed timestamps to the current authorization window.

## P1 producer and P2 authority

This is the proposed private handoff on `feat/personalization-safety`, aligned with the shared review draft. The live P1 producer and P2 session/consent lifecycle still need owner confirmation and integration.

| Producer | Private record and rules |
| --- | --- |
| P2 safety and screening | Issue the session and safety-decision UUIDs server-side. Store the authenticated owner, squat movement, `data_mode`, safety revision, normalized safety intake, creation and expiry times, and stop or revocation state. Issue authority only after the lifecycle has checked current consent and permission for the requested unloaded squat. Profile, injury and pain changes advance the revision in the migration. Consent withdrawal and stop integration must advance or revoke the same authority. |
| P1 session capture | After checking the verified owner and session, write an immutable result through the trusted server path. Bind the analysis and finding UUIDs to the owner, session, safety decision, movement and mode. Include the capture end time and analysis time as UTC instants, camera `view`, protocol, model and scoring versions, source, outcome, and an abstention reason when applicable. For signed-in results, the source is `p1_session_capture`. For fixture seeds, it is `synthetic_fixture`. |
| P2 consumer | Resolve the private result using the verified owner and all reference fields. Re-evaluate SAFE-GATE from the stored intake and current history, then recheck the revision. A stopped or expired session, revision change, or safety hold disables guidance and completion. PostgreSQL locks the current owner revision and authorization while it commits the receipt, observation and any screening alert. |

The summary uses P2 finding codes, optional per-finding confidence, and analysis confidence on a 0–1 scale. P1 must confirm the mapping from its draft categories to the [P2 allowlist](../backend/app/personalization/recommendation_schemas.py). Use degrees for joint angles, score points on a 0–100 scale, percent for asymmetry and repetition consistency, and counts for repetitions. Measurement conditions include protocol, view, scoring and model versions for like-for-like comparisons. A result may report `findings: null` when findings were unavailable, or `[]` when it returned none. Both withhold practice. An explicit abstention carries an abstention reason with null score and no findings or metrics. A measured result below the existing P2 `0.80` confidence floor also persists as an abstained observation, with no score or angles. An adequately confident measurement can complete when findings are absent.

The storage adapter uses the private `safemove_evidence` schema and two service-only RPCs. It adds no HTTP result-ingestion route. The public replay calculation can support preview and export. Only the owner-scoped producer path can create guidance or completion evidence. The current main branch’s shared contract and app registration remain under P5 review. [Shared API draft](https://github.com/leinhabersv-bit/RED-DEAD-LIFT/blob/main/contracts/API_CONTRACTS.md)

## P3 assessment UI

- After an owned capture, use the server-issued `session_id`, `safety_decision_id`, `analysis_id` and `data_mode` in `POST /api/assessment/complete`. The response contains `assessment.session_id`, `analysis_id`, `completed_at`, `observation_status` and the server-derived movement observation. Retrying the same reference during the same authorization returns the original receipt. Dashboard alerts and comparisons reflect reads at response time.
- Treat `404 not_found` as unavailable evidence, including unknown, mismatched and foreign IDs. On `409 stale_safety`, `session_stopped` or `safety_paused`, pause completion and follow the safety flow. A different valid analysis for an already completed session produces `409 duplicate_record`.
- Render an abstained completion without a score. Use the replay result for its existing preview path while the live producer is pending. A browser-generated UUID, screenshot, finding, confidence, or score cannot establish completion.

## P4 coaching UI

- Send the same references to `/api/recommendations`, `/api/coach/session`, `/api/plan/generate`, `/api/coach/explain` or `/api/coach/recommend`. A nullable analysis reference yields an evidence-unavailable result when otherwise eligible. An optional `finding_id` selects a finding from the owned analysis. Voice speech accepts the same context or a separate `conversation_id`. Existing response envelopes remain the P2 feature-branch shapes.
- Use `decision.status` and `decision.reason_code` to distinguish a hold, insufficient evidence and available guidance. Show the returned safety message on a hold and withhold actionable content. Missing findings and low confidence produce empty recommendations and no plan. If the provider suggests a practice outside the exact approved finding/practice pairs, the response is `deterministic_fallback` with `provider.reason: invalid_response` and the approved P2 content.

## Local verification

- From `backend`, `..\.venv\Scripts\python.exe -m pytest -q` passed 182 tests on Python 3.13.15. The squat tests consume the handoff fixture directly. `uv --no-cache pip check --python .venv/Scripts/python.exe` passed from the repository root.
- All four migrations and the `authorization.sql`, `longitudinal.sql` and `trusted_squat.sql` suites passed in disposable PGlite with simulated Supabase Auth roles. To repeat the database checks with Supabase, apply the four migrations in filename order to a disposable target, then run `psql -X -v ON_ERROR_STOP=1 -f supabase/tests/trusted_squat.sql` from the repository root. The test transaction checks owner binding, revision invalidation, browser-role grants, retries and rollback after an observation failure or alert collision.
- Live verification still requires a P1 writer, authoritative session and consent lifecycle integration, and P5’s isolated signed-in target. Per-movement authorization and normalization for lunge, running, jump and unloaded deadlift follow the squat integration.
