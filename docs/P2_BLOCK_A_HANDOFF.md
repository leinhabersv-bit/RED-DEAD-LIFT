# P2 Block A integration review

Block A adds the migration `20261214120000_assessment_consent_replay.sql`.
Existing evidence, completion and consent history remain readable. Prior grants
are not replay-safe and require a fresh explicit choice. The migration revokes
active legacy authority, makes prior grants ineligible and removes authenticated
access to the four-argument write RPC.

## P5 route registration proposal

The P2 router is tested with fixture authentication and an isolated database.
P5 owns its registration in `backend/app/main.py`. In the
personalization-enabled branch of `create_app()`, add this import and register
the factory immediately after the screening router, using the existing rule
instances:

```python
from .personalization.assessment_authority_router import create_assessment_authority_router

# After longitudinal_rules is initialized and the screening router is mounted:
app.include_router(create_assessment_authority_router(safe_gate, sport_dna, longitudinal_rules))
```

| Proposed route | Review contract |
| --- | --- |
| GET /api/assessment/consent?data_mode=synthetic | Authenticated, owner-scoped state with scope, current policy, status and consent revision. Revision 0 indicates no prior event. |
| POST /api/assessment/consent | Authenticated caller-RPC input with UUIDv4 request ID, expected consent revision, explicit choice, scope, mode and policy. Returns empty 204. |
| POST /api/assessment/issue | Accepts only synthetic unloaded squat and `bodyweight_v1`. The server evaluates SAFE-GATE and returns the full capture reference or null authority. |
| POST /api/assessment/capture/{action} | Stops, cancels or revokes the exact issued reference. Existing retry and denial behavior remains in place. |

P5 should review the private no-store response, empty 204 handling, and typed
409 codes `stale_consent`, `consent_request_conflict`, `consent_policy_changed`,
and `consent_profile_required` before generating shared bindings. Consent
reads and writes use the caller JWT. Issuance and transition calls use the
authorized server writer. The review factory can mount the router with an explicit isolated Supabase adapter and `enable_assessment_authority=True`. Existing authority tests use this factory. Production registration, deployment rewrites and shared contract edits remain pending.

A retry must reuse the identical request ID and payload. A 204 for an old
request acknowledges its original choice and says nothing about current
consent; fetch current state to recover. A changed payload or another owner
using the same request ID receives the same conflict. A new choice must use
a new ID and the current revision. A stale withdrawal also returns a conflict:
stop capture locally, discard its reference, refresh the consent state and
submit the confirmed withdrawal against the refreshed revision. A stale
policy version may be submitted for withdrawal; the server records the
current policy. A stale policy version cannot authorize a grant.

## Trusted producer proposal

P5 should provision a distinct worker login able to assume only the existing
`safemove_squat_publisher` role for publication. Verify the worker has private
schema usage and EXECUTE on `safemove_evidence.publish_synthetic_squat` only
for this operation. Keep general service-role analysis writes revoked.
The trusted producer resolves the owner from the verified server identity,
receives the server-issued attempt, and performs a server authority preflight
before processing. Publication rechecks all authority under the database lock.
No browser replay or public upload endpoint may call the publisher.

The proposed worker receives only a reviewed synthetic fixture job. Bind the P1
capture identity to the verified owner, session, decision, attempt, safety
revision, synthetic mode, squat and side-view protocol. The P1 offline
`side_unloaded_squat_v1` and P2 `bodyweight_v1` names require an approved
compatibility mapping rather than a silent rename. Require an immutable
producer record with a versioned source fixture identifier or digest, phase
and observation ancestry, definition versions, projected anatomical side
and units (degrees and capture-relative milliseconds as applicable), UTC
measurement time and analysis time, and explicit measured or abstained
outcome. Separate browser preview artifacts, forecasts and hypothetical
scenarios from the measured record.

The current port is `publish_squat(open_publisher, verified_owner, capture,
trusted_result)`. A retried job keeps the exact validated result and IDs.
The transaction publishes one immutable analysis and receipt; a changed
retry conflicts and a withdrawn or invalid authority cannot publish.
P2's current measured schema requires confidence, while the final P1 offline
output supplies no calibrated confidence and does not authorize coaching.
A P1 measured record therefore cannot be translated into a P2 measured result
by populating a confidence or inventing P2 findings. P1/P2/P5 must agree on
the measured evidence mapping, confidence treatment and where the full
versioned ancestry is stored before wiring a measured producer. Until that
review, unsupported trusted jobs can follow only an approved explicit
abstention path. The worker and its login are proposals in this checkpoint.
