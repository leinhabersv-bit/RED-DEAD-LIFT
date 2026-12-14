# P1.5 offline movement foundation

`pose_processing.py` normalizes already upright image landmarks in pixels or
normalized coordinates to a top-left origin. The caller supplies the actual
frame dimensions and anatomical labels. Any mirroring or sensor rotation must
be resolved upstream. The processor does not infer anatomy from x position.
Horizontal coordinates are scaled by width/height for geometry in image-height
units. Angles describe an unsigned 2D projection in degrees. Time is integer
elapsed milliseconds, in increasing order, with no implied wall-clock time.
Invalid inputs fail before measurement. Missing, out-of-frame boundary, or low
visibility points are unusable rather than filled with zeroes.

A protocol supplies its own joints, visibility, quality bounds and optional
speed threshold. Tracking can lock one anatomical side, or callers can track
each side separately for protocols that require both. There is no substitution
when a side disappears. A provider's label swap is not independently detectable
in this foundation. Missing samples, large timestamp gaps and rejected
discontinuities split contiguous segments. Coverage describes usable sample
fraction and includes leading and trailing loss in the gap check. It does not
supply calibrated confidence. Speed limits are per protocol in image heights
per second and require review for camera motion, zoom and viewpoint.

`offline_protocols.py` registers movement, versioned protocol, supported view
and the analyzer interface. The squat adapter reuses P1.2's kernel and its
specific thresholds, phases and quality rules through the P1.3 evidence types.
It produces only offline synthetic evidence. The other four entries return
`unavailable`; there are no default scores or phases. Replay keeps its
original rounded geometry. The shared geometry provides the same included
angle calculation for other protocols without imposing squat's requirements.

## Candidate movement specifications

The [versioned fixture](../backend/tests/fixtures/p1_movement_keyframes.json)
contains sparse, authored 2D keyframes and labeled expected events. These are
design oracles, not ground truth or end-to-end analyzer coverage. Extend each
into a dense deterministic pose sequence with explicit no-event and abstention
cases before implementing phase logic. Synthetic fixture provenance and analysis
version must travel with every result. Use `PhaseEvent` and movement-specific
phase names, and keep missing measurements absent. Changes to units in a
shared API require contract review.

| Protocol | Implementation target | Fixture extension and gating |
| --- | --- | --- |
| Lunge | Track both feet in a stable side view and lock the lead leg once its foot steps and plants. Detect step, descent, bottom and recovery; count only a completed return. Measure projected knee/hip extrema and observable within-side timing or stability. Compare opposite leads only under the same protocol. | Add left-lead and right-lead full cycles, lead ambiguity, crossed/hidden feet and interrupted return. Abstain when step path is truncated or lead cannot be identified. Frontal alignment requires a separate reviewed view and protocol. |
| Running | Track left and right heel and foot index plus hip, knee and ankle. Label initial contact, stance, toe-off, and swing per side. Estimate cadence from multiple alternating contacts, and knee flexion and timing asymmetry from comparable cycles. | Extend the current partial stride to repeated cycles with known event spacing and asymmetric timing variants. Reject uncertain contact, low frame cadence, missing feet and moving camera. A side view supports sagittal estimates, and flight/contact inference requires uncertainty bounds. |
| Jump | Require both feet and landing zone in frame, stable image axes and a fixed camera. Label preparation, takeoff, flight, landing and stabilization. Estimate flight duration from bounded event timing, 2D displacement in image-height units, and sagittal landing knee flexion and stabilization. | Add early exit, cropped landing, ambiguous contacts and staggered landing. Side view does not establish frontal knee alignment, real height, ground reaction force or impact load. |
| Unloaded deadlift | Use a side-view shoulder, hip, knee and ankle chain. Require an explicitly unloaded protocol. Detect setup, lift, lockout and lowering. Estimate projected hip angle, trunk inclination relative to image vertical, knee/hip timing and repeatability only over complete cycles. | Add multiple return cycles, partial lockout, torso occlusion and conflicting knee/hip timing. Withhold load and force. Treat camera tilt and unknown loading as incompatible conditions. |

## Product dependencies retained

| Capability | Dependency and release boundary |
| --- | --- |
| PHASE-X | Per-movement phase states with timed labeled examples and boundary error or abstention, beginning with squat. |
| BIO-TWIN and BIO-MEMORY | Consented, versioned and comparable observations, stable longitudinal identity, coverage of missing evidence, and access/retention review. |
| PRECOG and FATIGUE-SENSE | Validated time-series features, repeated observations under comparable protocols and held-out outcome evaluation. Keep forecast and observable evidence distinct. |
| ASYM-X and CHAIN-X | Independently identifiable anatomical sides, synchronized observations, explicit coordinate frames and validated segment geometry. |
| CROSS-MOTION AI and SAMIE | Validated per-movement protocols, comparability and approved taxonomy. Align SAMIE's scope with owners before implementation. |
| TRUST-GATE and EDGE-SAFE | Authenticated provenance, consent, revision and freshness plus fail-closed offline behavior and strict separation of replay or browser estimates from trusted evidence. |
| WHAT-IF and RISK-MAP | Testable biomechanical assumptions and clearly labeled exploratory output, with qualified review of safety implications. |
| INTERVENE-AI and REPAIR | P2 safety authority, externally reviewed intervention rules, and consented reassessment linked to practice and symptoms. |
| Adaption AI | Existing provider controls and explicit authorization, privacy review, evidence provenance, and deterministic safety-preserving fallback. Offline P1 requires no provider. |

Keep personalization, safety screening, coaching, wearable ingestion and
reassessment on their existing owner roadmaps. Wearable signals require
independent timestamp, ownership and quality checks. A better movement metric
cannot override current symptoms or establish recovery.
