# P2 Block B offline handoff

This change starts at Block A `251d257aa0beb9e12dc33d2c3a6d89c7d469bab1`.
The private review vocabulary is pinned to the read-only P1 publication
`06d3f4df4b2a269b43b56a24c3fb19e68fa027eb` and definition version `1.0.0`.

| Movement | P1 protocol | Selected descriptive metrics |
| --- | --- | --- |
| Squat | `side_unloaded_squat_v1` | Projected knee minimum in degrees and setup-to-completion duration in milliseconds |
| Forward lunge | `side_unloaded_lunge_v1` | Lead knee minimum in degrees and repetition duration in milliseconds |
| Fixed-side treadmill running | `side_running_v1` | Stance and cycle durations in milliseconds |
| Jump | `side_jump_v1` | Whole-movement flight duration in milliseconds and side-specific landing knee flexion in degrees |
| Unloaded deadlift | `side_unloaded_deadlift_v1` | Projected hip minimum in degrees and repetition duration in milliseconds |

These are selected existing definitions, not a producer mapping for all P1
measurements. The private `FrozenEvidence` and `ReviewAuthority` types require
matching owner, session, safety-decision and attempt references, exact protocol
and versions, current consent and safety revisions, a valid capture interval,
and verified source classification and observation roots. Compatible
personal-reference comparisons require the current reference receipt and
historical contributor set. A comparison requiring an unavailable reference
is withheld. No public endpoint accepts these types.

All five descriptive-only examples preserve unavailable confidence. Forecast,
hypothetical, abstained, expired, incompatible and restricted evidence stays
withheld from this descriptive adapter. The P1 squat scope is distinct from
Block A's `bodyweight_v1` pipe. No finding-to-practice mapping has been approved
for these uncalibrated P1 envelopes. The existing P2 trusted-squat guidance
continues to enforce its existing confidence threshold and practice library.
No new recommendation or prescription is enabled.

## Practice and recovery review

The private `review_practice_plan()` first loads historical comparisons from
the scoped repository, then asks the existing trusted path for fresh guidance.
A missing, stale or ambiguous completed reassessment, a comparison with
incompatible conditions, or measured deterioration requires reassessment.
Current urgent, consult, stale-authority or movement restrictions withhold the
plan even if movement improved. An eligible, comparable reassessment can
continue an existing reviewed practice. This review does not increase
intensity, persist a plan, or assert medical recovery.

Plan-independent activity logging and duplicate-ID protection remain in the
existing progress API. The historical adherence view counts only owner-scoped
plan-linked records backed by an intact plan → permitted recommendation →
measured assessment chain, consistent movement and ordered timestamps. A
recorded 100% completion is a log of recorded participation. It is not
permission to repeat the practice. The application still rejects browser
attempts to write arbitrary plan IDs. A future durable plan writer needs
its own approved authority and idempotency design.

## Team interfaces

- **P1** — review the exact projection, side semantics, ancestry and reference
  compatibility in `p1_evidence_review.py`. Preserve unavailable confidence.
- **P3** — keep the full Block A capture reference bound to the owner, stop
  immediately on a hold, and use the current authority at every request.
  Await the writer's trusted receipt for completion and show explicit
  abstention separately from capture failure.
- **P4** — distinguish historical adherence, private descriptive evidence and
  currently permitted practice. Remove stale coaching or audio when consent,
  safety revision or session changes. Preserve symptom holds even if movement
  improves and show unavailable recovery context rather than invent it.
- **P5** — retain the Block A route registration and isolated writer proposals.
  Review measurement and reference schemas before any shared contract. Verify
  the read-only embedded PostgREST plan joins with deployed owner-scoped JWTs
  and grant settings. Complete fresh and upgrade full Supabase acceptance and
  owner isolation before an integrated release.

Wearable load, daily sensor guidance and native integrations remain reserved
for R12. No new route, migration, provider call or database grant is introduced
in Block B.
