# P1, P2 and P5 integration gates

The synthetic harness is test-only. No public ingestion path, production
enable flag, migration, shared schema, or real provider configuration is
introduced. Sign-off is required for each proposed change below.

| Gate | Proposed change and evidence required | Approval |
| --- | --- | --- |
| Session and consent lifecycle | Define who issues, expires and revokes a capture attempt and how withdrawal and stop invalidate current and pending receipts. Bind owner, session, decision, movement and data mode to the authenticated authority. Prove these conditions at capture, analysis commit and consumption. | P2 and P5; P3/P4 coordinate UI and stale receipt handling. |
| Capture-source policy | Decide whether the approved source is protected server-side inference or an explicitly bounded, documented alternative. Browser pose and public replay alone cannot attest capture provenance. Specify timebase, rotation, aspect, anatomical side and protocol metadata. Review retention and access before processing real media. | P1/P2/P3/P5. |
| Private writer and atomicity | Review the exact repository interface or service-only write RPC, constraints, RLS/grants and immutable/idempotent attempt key. Recheck the revision and consent transactionally with the write, with no partial rows or returned references on failure. Verify fresh and upgraded disposable Supabase paths plus concurrent, revoked and cross-user denial. Existing read and completion RPCs stay in place. | P2 owns repository and migration proposals; P5 reviews environment and access. |
| Confidence and comparability | Freeze angle convention, movement-specific protocol and model versions. Agree on independent confidence calibration, coverage and abstention using synthetic and approved held-out evidence. Test predicates without copying fixture confidence into runtime results. | P1 measures; P2 approves acceptance policy; P5 reviews release gate. |
| Contracts and product wiring | Specify the exact reference and error policy, private writer boundary, and approved route change if any. Reconcile P2's squat-only models and constraints before enabling another movement. Preserve public replay behavior and handle stale or absent evidence in P3/P4. | P5 and affected owners before edits. |
| Deployment and optional providers | Demonstrate isolated authenticated acceptance, staged permissions, sanitized telemetry, rollback and provider-disabled visual fallback. Real writes, data, Adaption AI and ElevenLabs require separate approval. | P2 and P5 with release owners. |

The synthetic tests demonstrate repository-local publication and P2 consumer
behavior. Durable atomicity, real consent issuance, verified camera provenance
and calibrated measurement confidence remain unresolved. The next milestone
should validate the proposed writer and authorization lifecycle in a disposable,
reviewed synthetic stack while P1 builds offline evidence for all five movements.
