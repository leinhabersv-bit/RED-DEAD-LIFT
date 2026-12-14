# SAMIE offline evidence profile

`backend/app/movement/samie.py` composes a synthetic `Profile` from a BIO-MEMORY
`HistoryObservation`, an explicit UTC cutoff and a caller-provided freshness
window. The implementation reuses unified evidence and PHASE-X, BIO-TWIN,
ASYM-X, CHAIN-X, CROSS-MOTION, FATIGUE-SENSE and PRECOG. It accepts internal
Python types from the synthetic processing pipeline. A future ingestion layer
would need its own authorization and canonical provenance validation.

| Group | Evidence | Availability condition |
| --- | --- | --- |
| Current | Registry observations, PHASE-X timing and personal-reference differences | Qualified capture and separately eligible reference for each deviation |
| Forecast | PRECOG phase-point estimate and optional paired phase-offset differences | Causal, side-verified prefix and eligible historical reference for deviation |
| Exposure | Unavailable | Complete exposure records and a reviewed exposure definition are pending |
| Within-session | FATIGUE-SENSE early-to-late changes | Supported feature, comparable windows and sufficient observations |
| Bilateral | ASYM-X anatomical left-minus-right difference | Verified sides and supported matched measurements |
| Coordination | CHAIN-X projected onset lag | Supported channels and valid common phase interval |

CROSS-MOTION remains a separate descriptive summary. It compares each
protocol's feature against its own eligible reference for recurring patterns.
Sparse support remains visible in the returned feature series and missing
requests. Shared source clips contribute one root ID regardless of the number
of derived rows. Baseline contributors are recorded separately.

An evidence item records subject, session, protocol, region, side, definition,
version, scope, phase, unit, coordinate frame, comparison key, aspect, value,
capture and availability instants, support interval, source observation and
parent IDs, algorithm and model versions, tracking, and applicable reference
ID, revision, creation instant and contributor IDs. Availability and reasons
are recorded on the evidence groups. Timestamp intervals are capture-relative
milliseconds. Capture and reference instants use timezone-aware UTC.

Identical inputs deduplicate by observation ID and analysis output. Different
payloads claiming one observation ID, or multiple observation IDs claiming
one capture attempt, are quarantined. Rejected inputs include out-of-session
or cross-protocol current evidence, mismatched subjects, stale inputs, future
analysis, invalid phase sequences, low tracking coverage and incompatible
references. BIO-TWIN's historical eligibility and stats are rechecked from
contributors. PRECOG receives only causal support and uses its separate
phase-point definitions. Same-unit metrics with different names, scopes,
phases, anatomy, frames or versions remain distinct.

Numerical contradictions within a comparable slot keep both observations.
Opposite observed and forecast deviations against the same matched reference
surface a conflict. The direction of a geometric difference carries no
positive or negative safety meaning. The 80% tracking floor reuses the
existing synthetic feature rule. Tracking coverage is a data-quality measure.
Calibrated confidence is unavailable.

## Five movement profiles

| Protocol | Supported examples | Interpretation limits |
| --- | --- | --- |
| Side unloaded squat | Completed repetitions, setup-to-completion time, projected knee geometry, eligible knee reference and forecast | Side projection and estimated phase anchors |
| Side unloaded lunge | Repetition time, lead-knee geometry, trunk orientation | Compare a consistent verified lead side |
| Side treadmill running | Cycle and stance duration, knee flexion, eligible bilateral stance timing and forecasts | Valid matched sides and treadmill setup required |
| Side jump | Flight and stabilization timing, landing geometry, image-relative hip displacement | Hip displacement is image-relative and phase anchors are estimated |
| Side unloaded deadlift | Hip and knee geometry, trunk inclination, repetition timing, CHAIN-X hip-to-knee onset lag | Projected coordination with unloaded fixtures |

## Research weights

The stored weights are .20 current, .25 forecast, .15 exposure, .15
within-session, .10 bilateral and .10 coordination. They total **.95**.
The profile's scalar stays unavailable. Any future scoring revision requires
approved weight semantics, compatible normalization and directionality,
explicit missing-data treatment, and independent calibration and validation.
