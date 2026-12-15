# P2 Block E offline handoff

Branch `feat/personalization-safety-block-e` was created at
`661599515917666058e5874009ed1ac2f98c6412`. The [joint decision record](https://github.com/leinhabersv-bit/RED-DEAD-LIFT/issues/63)
accepts [run 49440933523](https://github.com/leinhabersv-bit/RED-DEAD-LIFT/actions/runs/49440933523)
for this development baseline. The original Block D run was cancelled.
Main reconciliation and release acceptance remain separate.

| Capability | Offline behavior |
| --- | --- |
| DEVICE-ADAPT | Normalized synthetic device and manual samples preserve a source, device label, metric definition, unit, window, observation time and consent revision. Invalid, stale, foreign and contradictory values are unavailable. No wearable object is required for camera-only operation. |
| CARDIO-FUSION | Current eligible heart rate, resting heart rate, HRV RMSSD, sleep and steps are descriptive context. No confidence, clinical inference or practice authority is inferred. An owner-bound compatible personal reference is unavailable. |
| LOAD-X | Recent and prior seven-day windows report counts, recorded duration, movement exposure and gaps between verified fixture sessions. Exact replays count once. Conflicting IDs, overlapping windows, unverified manual recordings and incomplete sessions do not contribute verified duration. No exertion or clinical workload threshold is inferred. |
| RECOVERY-SENSE | Owner-scoped historical comparisons, symptom trends, reported participation and verified adherence remain distinct. Incompatible or missing baselines withhold deltas. Wearable context is optional. |
| DAILY-GUARD | Existing SAFE-GATE applies current symptoms and injury history. The daily view conservatively preserves restrictions from the selected historical assessment. Persistent or worsening symptoms remain authoritative even when a historical movement score improved. |
| DOC-CONNECT | Private offline composition reuses the bounded PDF renderer and the report repository. It keeps historical observations separate from optional currently eligible practice and synthetic wearable context. Practice follows Block B review under current Block C repository authority. |

Metric bounds, freshness limits and workload window sizes are engineering
rules for these fixtures. They do not indicate safe exertion or medical
readiness. The wearable grant harness is in-memory, fixture-only and separate
from assessment consent. Unverified or missing wearable data stays absent.
Only synthetic accounts and fixture history are in the acceptance scope.

The offline report entry point verifies the owned report before composition,
checks it again after rendering, and compares current wearable and practice
authorization after rendering. If optional authority or evidence changes, it
discards the first render and allows one historical-only regeneration. Fresh
repository snapshots before and after regeneration compare consent and safety
revisions, capture state, expiry, current restrictions and report access. A
recorded absence of consent remains distinguishable from an unreadable
snapshot. Repeated change, unreadable authority, or unverifiable report access
withholds all PDF bytes. The existing issuance and evidence RPCs both read
the same owner-scoped current safety revision and must agree within each
observation. An agreed newer revision can preserve historical access while
withholding current practice authorized under the original revision. The RPCs
use separate transaction snapshots. A disagreement fails closed without
reconciliation or retry. Rendering limits and sanitized errors are reused. The existing
HTTP report routes keep their current historical behavior.

A final read cannot revoke bytes once a caller starts delivery. No retention
or deletion policy is introduced. A consumer must drop late results on Stop,
withdrawal, sign-out or account switch and keep report bytes out of persistent
browser storage.

## Team dependencies

- **P3:** Separate, explicit wearable opt-in with a camera-only path and daily
  symptom intake. Show measurement sources and missing values.
- **P4:** Separate reported participation, verified fixture exposure, current
  authority, historical comparison and optional wearable context. Use the
  existing private export policy. Discard responses tied to stale authority.
- **P5:** Review a separate durable wearable-consent scope with revision and
  withdrawal handling, owner-bound typed sample/reference retrieval, versioned
  definitions and deduplication/overlap policy. Approve retention, RLS, grants
  and migrations before persistence, and approve any shared DTO, route
  registration or report transport change. Review whether a single owner-bound
  read can cover report access, optional consent and current eligibility.
  Complete full Supabase Auth and PostgREST acceptance on the integration
  revision. Device connectors and workspace permissions require separate review.

## Reproduce

From the repository root using the project Python environment:

```sh
python -m pytest -q backend/tests/test_block_e.py
python -m pytest -q backend
python -m pytest -q contracts
python -m contracts.generate --check --typescript-fixtures
python -m pip check
python .github/scripts/check_repository.py
git diff --check
```

Use the existing Block A/C disposable PostgreSQL bootstrap for fresh and
seeded upgrade acceptance, with no hosted URL. Run the four SQL suites, then
include `backend/tests/test_block_e.py` in the P2 regression invocation with
`R2_LOCAL_PORT` and `R4_LOCAL_PORT` set to the disposable loopback port.

Proposed commit message: `feat(p2): complete offline recovery workload wearable and report acceptance`.
