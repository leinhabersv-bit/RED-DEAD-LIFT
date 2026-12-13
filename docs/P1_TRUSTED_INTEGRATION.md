# P1.3 synthetic trusted movement integration

P1.3 connects deterministic squat analysis to the existing P2 completion
consumer in a disposable in-memory test harness. The base is
`feat/movement-engine` at `674ecb816776c5165e17407fff1ae5f74352dd8f`.
The fetched `origin/main` at `219f1f8bacec6926d37e13b5ceb2e20d139b8168`
contains frontend hero and browser smoke changes since `8e416aac`, with no
changes to the evidence boundary. The branches were inspected independently.

## Evidence flow

1. The fixture provisions a synthetic P2 squat authorization and separately
   records consent. The adapter runs existing P2 screening and fixes the
   capture attempt, owner, safety revision, session, decision, known protocol,
   and input timestamps. It retrieves only a server-selected pose fixture.
2. P1's `SyntheticSquatAnalyzer` runs the P1.2 kernel on those synthetic
   landmarks. It derives estimates, phases, tracking diagnostics and explicit
   abstention from the input. There is no upload, supplied clinical result,
   public replay promotion, score, finding generation or calibrated confidence.
3. The test adapter rechecks P2 screening, owner/scope, consent, timestamps,
   revision, expiry and state before publication. It generates an analysis
   UUID and stores it with the synthetic evidence via the existing in-memory
   seeding method. The same test-process lock covers the final check, seed and
   idempotency lookup. Duplicate attempts reuse the immutable committed result
   while authority remains current. Failed attempts yield no reference.
4. Exercise the existing P2 completion and recommendation handlers through
   the in-process client. P2 resolves the private reference and runs its
   current authorization and safety checks. A late revision conflict leaves
   no assessment, report receipt or alert from that completion attempt.

The harness is under `backend/tests/`. Its consent bookkeeping and lock are
test mechanisms. They do not implement hosted authorization or database
transactions. `safemove_squat_evidence` and `safemove_complete_trusted_squat`
remain the reviewed read and completion boundaries. They are neither called
against a real database here nor treated as an analysis writer.

## Kernel quality and fixture acceptance

The normal projection mode, `require_confidence`, maps otherwise measurable
kernel evidence to P2 abstention `uncalibrated_confidence`. A kernel
abstention retains its own reason. A separate opt-in test mode,
`fixture_confidence`, uses the existing P2 handoff fixture confidence solely
to exercise downstream **measured** completion. The projection is labeled
`fixture_confidence_only`, remains `synthetic_fixture`, and has no score or
findings. The internal P1 evidence still has null confidence. Tracking
coverage never becomes confidence. Guidance stays unavailable in both modes,
even when the test sends client-supplied confidence or findings.

The worsening-pain scenario uses the existing longitudinal fixtures for
historical movement improvement and worsening symptoms. The test verifies
DUAL-VERIFY keeps the consult alert visible and P2 screening blocks new squat
authority even at the current safety revision.

## Reproduction

Run from the checkout root with the test dependencies installed:

```sh
python -m pytest -q backend/tests/test_synthetic_movement_integration.py \
  backend/tests/test_squat_kernel.py backend/tests/test_replay_review.py \
  backend/tests/test_trusted_squat.py backend/tests/test_longitudinal.py
python -m pytest -q backend/tests contracts/tests
python -m contracts.generate --check --typescript-fixtures
```

See the [architecture](P1_MULTI_MOVEMENT_ARCHITECTURE.md) and
[approval gates](P1_P2_P5_INTEGRATION_GATES.md) before proposing production work.
