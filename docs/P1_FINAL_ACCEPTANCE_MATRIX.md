# P1 final movement acceptance matrix

This matrix distinguishes offline fixture acceptance from authenticated,
database-backed, real-camera and release acceptance. Revisions below are
unambiguous P1 branch commit prefixes. P1.18 remains in the review worktree
based on `39124b3910e4560c9877ae3fc3e5794cf3b40574`.

| Milestone and revision | Implemented functionality and test evidence | Status and limitations | Owner dependency and remaining acceptance |
| --- | --- | --- | --- |
| P1.1, source revision unavailable in current branch history | Movement audit and architectural planning milestone. Current history does not contain the original audit deliverables. | Planning. Current regression coverage applies to later implementations. | P1/P5 recover the original reviewed revision if needed for traceability. |
| P1.2, `674ecb8` | Deterministic side-view squat phase and projected knee kernel. Squat fixtures cover completed, incomplete and abstained clips. | Offline synthetic. Camera calibration and confidence remain unavailable. | P3/P5 capture protocol acceptance and versioned ingestion. |
| P1.3, `fe8162f` | Trusted synthetic P1/P2 handoff and integration harness. Tests cover evidence eligibility and safety precedence. | Synthetic integration. Production writes remain outside this checkpoint. | P2/P5 verify owner-bound publication and completion in disposable databases. |
| P1.4, local review artifacts following P1.3 | Session authority, atomic publication proposals and database acceptance matrix. Seven local artifacts retain recorded hashes. | Review only. Fresh and upgraded database acceptance remains open. | P2/P5 approve and execute isolated migrations, RLS, ownership, idempotency, transaction and safety-revision tests. |
| P1.5, `9136657` | Shared offline pose normalization, geometry and protocol registry. Tests cover coordinates, timestamp and tracking restrictions. | Offline synthetic. Capture-device variation remains unverified. | P3/P5 coordinate camera inputs and protocol-version rules. |
| P1.6, `e9ffa11` | Lead-side lunge phases and projected measurements. Landmark fixtures cover tracking and lead ambiguity. | Offline synthetic side view. | P3 confirm setup and lead-side semantics with capture fixtures. |
| P1.7, `b6e0ebe` | Side-view treadmill cycles and stance timing. Tests cover valid cycles, occlusion and unavailable phases. | Offline treadmill protocol. Overground acceptance remains open. | P3/P5 verify supported setup and paired-side availability. |
| P1.8, `baed671` | Jump flight, landing and stabilization evidence. Tests exercise phases and partial tracking. | Offline synthetic projected geometry. | P3/P5 camera acceptance and display wording for image-relative values. |
| P1.9, `5d017bb` | Unloaded hip hinge, projected hip/knee/trunk and timing. Tests cover incomplete lockout and insufficient data. | Offline unloaded protocol. Loaded variant remains outside scope. | P3/P5 verify unloaded capture protocol. |
| P1.10, `2de732f` | Unified evidence, PHASE-X anchors and TRUST-GATE availability. Five-movement regression and benchmark fixtures. | Offline registry and projected evidence. | P2/P3/P5 approve versioned provenance mapping and integration fixtures. |
| P1.11, `8ca111d` | BIO-MEMORY history and BIO-TWIN personal baselines. Tests cover history identity, eligibility and revisions. | Offline synthetic history. Reference statistics are engineering descriptors. | P2/P5 define owner-scoped storage, consent, version and invalidation policy. |
| P1.12, `ef05037` | ASYM-X bilateral pairing and CHAIN-X projected coordination. Tests cover anatomical side, interpolation and unsuitable comparisons. | Offline and protocol-specific. Clinical interpretation unavailable. | P2/P3/P4 verify matching rules and display supported comparisons only. |
| P1.13, `c859f24` | CROSS-MOTION patterns and FATIGUE-SENSE within-session change. Tests cover independent reference compatibility and sparse repeats. | Offline descriptive change. Physiological fatigue remains unmeasured. | P2/P4 approve interpretation and review matched capture conditions. |
| P1.14, `baeef2b` | PRECOG causal projected forecasts. Regression reproduced 60 deterministic benchmark rows. | Offline synthetic, experimental and uncalibrated. | P2/P4 enforce forecast separation and abstention; validate independently before broader use. |
| P1.15, `ad625bb` | SAMIE profile, RISK-MAP and EXPLAIN-X. Tests cover source ancestry, conflicts, reference compatibility and synthetic safety cases. | Offline descriptive. Research weights total 0.95; no scalar or calibrated confidence. | P2/P4/P5 approve evidence and display contract boundaries. |
| P1.16, `b64aac8` | WHAT-IF scalar perturbation and REPAIR diagnostics. Tests cover scenario isolation and suppression by P2 authority. | Offline synthetic. Physical coupling and clinical effects remain unknown. | P2/P3/P4 validate capture-quality wording and separate hypothetical display. |
| P1.17, `39124b3` | INTERVENE-AI feedback review and EDGE-SAFE suppression. Tests cover bounded lifecycle, expiry, invalidation and ordered authority. | Offline synthetic. Production timers, audio, and authority transport excluded. | P2/P3/P4/P5 verify current authority and stale-output removal at integration boundaries. |
| P1.18, local changes on `39124b3` | ADAPT-DATA, structured replay validator and deterministic fallback with 57 labeled cases. | Offline synthetic replay only. Provider behavior remains unmeasured. | P2/P5 review authorization, consent, data minimization and adapter contract. P3/P4 verify display and fallback in integrated acceptance. |

Real-camera acceptance still requires independent capture fixtures, coverage
and failure characterization, privacy approval where applicable, and P2
review of user-facing interpretation. No milestone in this matrix establishes
clinical validation, injury probabilities or return-to-sport clearance.
