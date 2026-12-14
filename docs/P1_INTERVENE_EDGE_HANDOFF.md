# P1.17 integration handoff

| Consumer | Private handoff | Required display or integration behavior |
| --- | --- | --- |
| P2 | Supply a current, owner-bound `Authority` snapshot, consent and safety revisions, expiry and invalidation events | Preserve authoritative safety messages independently of feedback ordering or limits. Recheck at the action boundary. |
| P3 | Read `EdgeReport.state`, capabilities and REPAIR gaps | Show tracking and unsupported capture states. Render camera suggestions only with current P2 authority and supplied suggestion text. |
| P4 | Read current eligible reviews, candidate IDs, expiry and evidence kind | Remove expired, invalidated or superseded content. Label experimental forecasts and hypothetical values. Keep missing evidence and conflicts visible. |
| P5 | Review future owner-scoped, versioned adapters | Establish event ordering and authenticated provenance, apply output field allowlists, and keep source UUIDs out of display text. |

A review result is descriptive. Eligibility means an internal consumer can
inspect it. Use neutral text fallback for missing or unsupported outputs.
Voice playback needs its own approved integration and delivery authorization.
Clear any existing queued text or audio when the current capability, owner,
consent, assessment, session or P2 safety context changes. This offline
implementation supplies no production timers, audio, provider or persistence
path.

For P1.18, evaluate any potential Adaption AI use first with offline adapters
and an authored synthetic corpus. Keep deterministic results as the reference
baseline and test groundedness, provenance, abstention and P2 authority
explicitly. A live provider, external data or cost-bearing evaluation requires
separate approval and an agreed data and billing gate.
