# P2 synthetic squat authority handoff

The [P3 request and response fixture](examples/p2-assessment-authority.json) shows an authenticated grant, an eligible unloaded squat issuance, a capture reference copied from the issued authority, and withdrawal. The IDs and expiry illustrate a server response for offline UI use. In an integrated flow, use the entire reference returned for the current signed-in owner and discard it when the owner changes or capture stops.

## P5 review

The P2 router factory proposes these HTTP operations for registration and shared contract review.

| Proposed operation | Behavior |
| --- | --- |
| `POST /api/assessment/consent` | Records the R2 choice under the caller JWT. Returns 204. |
| `POST /api/assessment/issue` | Evaluates SAFE-GATE against scoped history and rechecks the owner revision and consent event when issuing. Returns the safety decision and nullable `authority`. An eligible request without current consent returns `409 consent_required`. |
| `POST /api/assessment/capture/{action}` | Accepts `stop`, `cancel`, or `revoke` with the complete capture reference. Returns 204, including retries of a terminal reference. A foreign or unmatched reference returns `404 not_found`. |

Register `create_assessment_authority_router` with the same SAFE-GATE, SPORT-DNA and longitudinal-rule instances used by the existing P2 screening router. The factory uses the existing verified user dependency and request-scoped repository. The consent write uses the caller client. The authority RPCs use the server writer. Review the interim P2 response and error shapes before updating canonical OpenAPI and generated bindings.

The 15-minute window starts at the database issuance time. An identical eligible request reuses the current unused attempt within its window. Changed eligible intake supersedes the previous authority. An urgent or consult decision, or a caution decision that excludes squat, returns `authority: null` and invalidates the previous owner revision. An urgent hold takes the current owner lock even when the issue snapshot is stale. If storage is unavailable, the API still returns urgent guidance and disables capture in the response. A new grant replaces earlier synthetic consent. Withdrawal uses R2’s owner lock to revoke active authority. Stop ends authority with `session_stopped`. Cancel, revocation, expiry and supersession produce `stale_safety` on subsequent capture checks.

Review `20261214100000_assessment_authority.sql` immediately after `20261214090000_assessment_consent.sql`. The migration adds an R3 attempt record tied to the existing authorization and to the exact consent event. Every new synthetic analysis must reference an R3 attempt. Historical evidence and completion receipts still resolve through the original owner-scoped references. The P2 router is available for local testing and awaits P5 registration.

P5 approved the route split, caller-JWT consent and server-only authority boundary, and R2 → R3 migration order for the synthetic candidate. Registration still depends on the canonical error and empty-response mapping and the R2 follow-up for safe grant retries and stale-policy errors. A repeated R2 grant is currently a new choice and can restore consent after withdrawal. Issued references from before withdrawal remain invalid after any new grant.

## P1, P3 and P4 review

- P1 should call the server-only capture check before processing, then attach the issued `attempt_id` and `bodyweight_v1` protocol to the trusted analysis write. PostgreSQL rechecks the full reference, consent, owner revision, expiry, and stop state at insert. A successful write consumes the attempt. A capture that passes preflight can still be rejected at commit after withdrawal. The existing public replay endpoint retains its preview role.
- P3 should enable capture only when `authority` exists and enforce the immediate local stop. For terminal updates, copy `session_id`, `safety_decision_id`, `attempt_id`, `movement`, `protocol`, and `data_mode` from `authority` into the request. On denied capture, discard the reference and use the current safety and consent flow. Wait for the P1 writer’s `analysis_id` before using the existing completion contract.
- P4 should continue using the existing guidance and completion safety responses. Stop, withdrawal, and safety revision changes invalidate the same authorization those consumers load.
