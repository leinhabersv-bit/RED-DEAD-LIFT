# P2 Block C — Grounded Adaption offline acceptance

R10 is ready for offline code review on `codex/p2-block-c`, based on published Block B commit `ff7570ff8c0d6ed0d596bec9842b2e0f23bd8f7a`. The evaluator consumes scripted responses in-process. It has no HTTP client or route registration, and the production provider and voice paths were untouched. All examples are synthetic.

## Evidence and delivery

| Context | Eligible output |
| --- | --- |
| Trusted squat | Reviewed English or Spanish text for existing P2 finding/practice pairs when verified squat evidence and current P2 guidance allow them. Caution permits deterministic text only where P2 already allows it. |
| Descriptive squat, lunge, treadmill running, jump, unloaded deadlift | English descriptions of eligible observed or derived facts checked against Block B protocols, units, anatomical side, version, source ancestry and compatible references. |
| Safety hold, missing authority or consent, stopped or expired session, unreviewed descriptive locale, unsupported required evidence | Withhold. Forecasts and hypotheticals are ineligible as observed or derived facts. |

Block B supplies evidence validation. Existing P2 guidance, assessment evidence and SAFE-GATE supply trusted-squat eligibility. The trusted path reuses the Adaption selector schemas, pair validation, deterministic selection and reviewed wording in the existing content catalog. Profile and symptom inputs stay inside P2. The selector sees only supported finding/practice IDs or opaque citation aliases with approved descriptive metadata. Local rendering sources every measurement from validated evidence. Captures, landmarks, raw medical or profile data, scores, confidence, identifiers, tokens, secrets and history are absent from the selector payload. Reference revision is metadata, and any future external use requires privacy review.

The evaluator reads authority before replay and again before releasing mock output or deterministic fallback. Changes to consent, session state, safety revision, restrictions, or the underlying prepared evidence suppress delivery. The currently eligible pair set, requested locale and local rendering govern trusted output. The fallback may render previously approved facts or pairs from the current snapshot. It cannot authorize coaching, practice or assessment. Calibrated confidence is unavailable.

An invalid, duplicate or unknown citation, unsupported field, wrong locale, or required omission rejects the entire replay batch. Optional omissions and known citations are counted separately. Coverage measures matched citations within the submitted selection, including diagnostics for rejected batches. Delivery disposition identifies whether any replay text was accepted. Responses never carry arbitrary provider prose into the rendered text. The current authority reader and subsequent UI/audio delivery boundary still require production integration review.

## Existing provider infrastructure

P5's provider configuration and transport remain the integration boundary. The existing path provides mock and disabled modes, HTTPS origin checks, bounded timeouts, single-attempt requests, admission controls, a circuit breaker and sanitized errors. Block C reuses existing selection and reliability error semantics while replaying typed failure outcomes in memory, including disabled, missing configuration, timeout, cancellation, rate limiting, upstream failure, auth rejection, malformed response, wrong model, duplicate operation, budget exhaustion and open circuit. Provider transport and resilience exercised their own existing regression tests. No request was made to Adaption or ElevenLabs.

## Reproduce

Run from the repository root using Python 3.13 and the installed project dependencies.

```sh
python -m pip check
python -m pytest -q backend/tests/test_adaption_block_c.py backend/tests/test_p2_block_b.py backend/tests/test_assessment_consent.py backend/tests/test_assessment_authority.py backend/tests/test_squat_publication.py backend/tests/test_external_ai.py backend/tests/test_provider_resilience.py
python -m pytest -q backend
python -m pytest -q contracts
python -m contracts.generate --check --typescript-fixtures
python .github/scripts/check_repository.py
git diff --check
```

Run the report on macOS/Linux with `PYTHONPATH=backend:backend/tests python backend/tests/benchmark_adaption_block_c.py`. For PowerShell set `$env:PYTHONPATH = 'backend;backend/tests'` first and run `python backend/tests/benchmark_adaption_block_c.py`.

For database acceptance, set `R2_LOCAL_PORT` and `R4_LOCAL_PORT` to a disposable loopback PostgreSQL instance bootstrapped as in Block A. Run the four SQL suites and include `backend/tests/test_assessment_consent_postgres.py` in the focused command. Run once with all migrations applied to an empty instance and once with synthetic legacy records and prior consent before applying the replay migration. Never point this lane at a hosted database.

## Observed evaluation

- The independent P2 corpus contains 60 cases, 12 per movement. Repeated reports matched. Each movement had two accepted mock responses, five safe text fallbacks and five withholds. There were zero incorrect replay acceptances or rejections against fixture expectations.
- Accepted mock responses matched 15 of 20 offered facts, with five explicit optional omissions and zero required omissions. This is fixture coverage for the accepted mock subset.
- Frozen P1 revision `06d3f4df4b2a269b43b56a24c3fb19e68fa027eb` replayed separately. It yielded 11 accepted, 26 fallback and 20 abstained across 57 cases, 43 of them squat. Its accepted-case coverage was 12/14. The corpora and coverage populations differ. These runs evaluate scripted outputs and safety behavior only.
- Local macOS results were 845 backend passes and 34 skips, 244 focused passes and 29 skips, and 159 contract passes. Pydantic and TypeScript bindings matched and 56 TypeScript fixtures type-checked.
- Fresh and upgrade PostgreSQL lanes each applied nine migrations, passed all four SQL suites and recorded 183 test passes and one prefix-only skip. Both exercised withdrawal during replay. The upgrade preserved synthetic legacy reports and revoked prior authority. The harness simulated Supabase auth claims and roles locally. Supabase Auth and PostgREST end-to-end acceptance remains open.

## Handoff and release gates

- P1 preserves evidence semantics, provenance, reference compatibility, and abstention. The frozen P1 corpus remains the compatibility reference.
- P2 owns selector policy and rendered copy. Review each locale and practice pair. Keep plan continuation and adherence under current P2 authority.
- P3 should distinguish descriptive evidence from trusted results and show withheld information without inventing confidence.
- P4 should invalidate stale text and audio on authority changes and render only the currently eligible reviewed response or fallback. Use a delivery-time authority check, including before voice delivery. Block C does not wire audio.
- P5 must review the authenticated adapter boundary, consent for provider processing distinct from assessment consent, retention and subprocessors, payload minimization, restricted egress and route registration. Verify exact workspace/model and credential entitlement, pricing, persistent reservations, deployment-wide concurrency and rate limits, spend ceiling, kill switch, no automatic POST replay and pre/post-inference safety checks. Any synthetic live catalog probe and inference require separate authorization.
- Hosted CI on the final integration revision and full disposable Supabase acceptance remain merge and release gates. R10's scripted replay supplies no evidence about live model quality or billing.

Proposed commit message: `feat(p2): complete grounded Adaption AI offline acceptance`.

## C.1 repository-backed delivery checkpoint

The original fixture evaluator called a supplied reader twice. Returning the same
pre-withdrawal snapshot allowed both valid replay text and malformed-response
fallback to escape the test boundary. That evaluator remains for offline corpus
comparison. Use `review_delivery.deliver_replay` for the private delivery boundary.
It takes authenticated server-side `UserDataAccess` and reference identifiers.
It has no parameter for an authority snapshot, authority callback, raw movement
evidence, symptoms, or a personal baseline.

Each resolution uses the existing owner-scoped Block A issuance snapshot and
squat evidence repository methods. It checks positive current synthetic consent,
matching safety revisions, bound owner/session/decision/analysis/attempt IDs,
active unexpired authority, stored evidence timestamps, and the synthetic
producer, outcome and protocol. It evaluates current P2 symptom and movement
restrictions against the authorization intake. It then rechecks the issuance
snapshot and evidence. The resolution runs before replay and again immediately
before delivery. Any material difference or unavailable authority withholds
both replay and fallback. No automatic adapter retry occurs.

The private delivery implementation currently supports persisted synthetic
squat only. Descriptive English output uses the native Block A recorded
side-view knee-flexion measurement, with the first approved fact required and
any second-side measurement optional. It makes no comparison or baseline claim.
The five-movement Block C corpus and 57-case P1 evaluation remain independent
offline suites. Block B provides validation rules but no owner-bound persistence
or lookup for its five-movement evidence or personal reference envelopes.
Supporting those at this boundary requires P5 approval for a new internal
read model and RPC with owner, session, decision, attempt, movement, protocol,
current evidence and reference revisions, consent and safety revisions.
Current repository methods and public contracts are unchanged.

Existing reads span multiple database operations. A Stop, withdrawal or
restriction can commit after the final relevant read and before serialization,
transport, rendering or playback. The existing checks cannot atomically revoke
bytes already in flight. P4 must bind visible text and audio to the current
assessment and safety context, discard late responses, and stop pending or
playing audio after Stop, withdrawal, symptoms, expiry, or navigation. P5 must
review the authenticated entry point and any future atomic read model or
revision-bound delivery protocol before registration. Nothing is mounted by
this checkpoint.
