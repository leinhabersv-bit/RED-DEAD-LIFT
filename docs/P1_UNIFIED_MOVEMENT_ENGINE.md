# P1.10 unified offline movement evidence

Call `evaluate_offline(capture, frames, coordinates=...)` in
`backend/app/movement/unified_evidence.py`. It delegates to the existing
offline protocol registry. The existing analyzer entry point, replay, and P1.3
synthetic squat consumer remain available. The unified result holds the capture
binding, protocol version, elapsed duration, analyzer/model metadata, source,
tracking quality, clip metrics and observations. Each observation has a side
when known, a repetition or gait-cycle identity, an estimated phase sequence,
a typed timestamped trace, and its own metrics. The native result remains
available for analyzer-specific fields such as bilateral comparisons and
per-side gait coverage.

| Movement | Protocol | Observations |
| --- | --- | --- |
| Squat | `side_unloaded_squat_v1` | Knee-angle trace, completed squat and five anchors |
| Lunge | `side_unloaded_lunge_v1` | Lead/rear projected geometry and seven anchors |
| Running | `side_running_v1` | Independent side-specific treadmill cycles and six anchors |
| Jump | `side_jump_v1` | Two-foot vertical countermovement and nine anchors |
| Deadlift | `side_unloaded_deadlift_v1` | Bottom-start unloaded hinge and six anchors |

All supported inputs are synthetic and side-view. Overground running and
other variants remain unavailable. PHASE-X uses `PhaseEvent` and checks
the per-protocol order and observed time bounds. Gait cycles retain their
side and may share contact timestamps at a cycle boundary. The projection
never fabricates anchors. Invalid input, unavailable protocol/view, abstention,
partial metrics, and measured evidence are distinct outcomes. A missing
optional metric remains missing. The result enumerates available and unavailable
registered names. For a mixed clip, examine per-observation values and nulls
in the trace. Confidence is always unset, and trusted coaching eligibility
is false.

`MEASUREMENTS` defines period, count, percentage, projected angle and image-height
metrics by protocol, with view, landmark prerequisites, conditions, and limits.
The projection rejects unknown metrics and unit mismatches. Comparability
requires matching actor, measurement scope, side, units, movement, protocol,
view, mode, source, versions and reference aspect, plus an independently
reviewed capture-conditions key. A compatible result is eligible for offline
comparison only. Neither the key nor coverage establishes confidence.

For BIO-TWIN, `VersionedObservation` binds a versioned result to its
capture-comparability key. BIO-MEMORY can consume `MovementHistory` using
capture timestamps and validated owner scope. ASYM-X can consume native
compatible bilateral comparisons, and CHAIN-X can inspect synchronized projected
hip, knee and trunk traces. CROSS-MOTION has a common envelope and metric
definitions; compatibility across different movement protocols is withheld.
PRECOG can consume ordered traces and estimated phase anchors without forecasting
here. FATIGUE-SENSE can consume native consistency metrics and repeat history
without physiological interpretation. SAMIE can consume the same available
and missing metric observations with provenance for a future reviewed aggregator.
No advanced model or storage service is enabled.
