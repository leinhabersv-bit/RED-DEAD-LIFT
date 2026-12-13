# P1.9 offline deadlift-pattern analysis

`side_unloaded_deadlift_v1` is a synthetic, unloaded, **bottom-start** hip
hinge. Start quietly in a bent-hip, inclined-trunk setup with the feet planted.
Lift to upright, lower in place, and finish at the same setup. Other variants
require separate protocols. Pose landmarks cannot establish whether a person
is holding a load. Set a fixed, upright side-view camera perpendicular to the
movement plane. Frame the whole body and keep shoulder, hip, knee and ankle
visible on one anatomical side throughout. Either image-facing direction
works. Mirroring must preserve anatomical labels.

| Phase | Synthetic acceptance rule |
| --- | --- |
| Setup | Hip angle ≤125°, trunk inclination ≥35°, and knee angle ≥125°. Hold hip position within 0.018 image heights and hip angle within 5° for 100 ms. |
| Upward lift | From setup, hip angle increases by 12° and trunk inclination decreases by 8°. |
| Upright lockout | At least 120 ms after lift onset, hip is ≥158°, knee ≥150°, and trunk ≤18°. Confirm with 100 ms dwell, retaining the onset anchor. |
| Lowering | After confirmed upright, hip closes to ≤145° and trunk inclines to ≥24°. |
| Return and completion | After at least 120 ms of lowering, meet the bottom criteria, return the hip within 0.035 image heights of setup, and return hip/knee angles within 12° and trunk within 10° of setup. Hold for 100 ms. First qualifying sample marks return and the confirming sample marks completion. |

The elapsed time budget from lift onset is 6 s. Ankle displacement over 0.045
image heights discards the attempt. The phase angles and dwell thresholds are
engineering rules for the synthetic protocol. They do not describe medical
clearance or prescribe movement.

## Measurements and quality

Samples retain projected included hip and knee angles, unsigned trunk
inclination from upright vertical, and shoulder/hip image positions.
Geometry uses top-left, down-positive normalized coordinates with horizontal
aspect correction, so displacement and excursions use image heights.
Extrema and horizontal/vertical excursions cover the setup reference and
qualified lift/return samples. Durations and timestamps are elapsed
milliseconds. The knee-minus-hip half-extension time subtracts the first hip
halfway crossing from the first knee halfway crossing during the lift.
Require at least 10° of excursion in both joints for that timing. A ≥15°
difference between hip and knee excursions labels the larger contribution as
dominant in projection; smaller differences are mixed. The longest lift pause
proxy measures elapsed time staying within 3° of a reference and 0.012 image
heights of its hip position. Repeated completed reps expose ranges of minimum
hip angle and cycle duration.

Use at least 1,000 ms of capture, ≥80% anchor coverage at visibility ≥0.65,
at most 100 ms adjacent-frame and selected-side tracking gaps, and ≤1%
aspect drift. Lock the better-covered anatomical side for the whole clip
(left on a tie) and split attempts at gaps or invalid joint geometry.
Anatomically complementary tracks are never stitched together. Distinguish
missing landmarks, side discontinuity, tracking/timebase loss, degenerate
geometry, aspect or ankle instability, squat-like or static movement, and
incomplete lift, lockout, lowering or return. The registry marks unsupported
views and protocols unavailable. Malformed timestamps raise `InvalidPoseInput`.
Slow camera movement, apparent zoom without aspect change, and tracker
mislabeling can evade image-space checks.

## Synthetic verification and limits

The dense fixture's bottom geometry yields approximately 96.91° hip angle,
153.22° knee angle and 63.43° trunk inclination. Its upright pose yields 180°
at hip and knee. Mirroring preserves these projections. Different setup depths
produce different minimum hip angles, and interrupted attempts contribute no
completed repetition measurements.

PHASE-X gains estimated anchors; BIO-TWIN and BIO-MEMORY gain versioned
measurement context; CHAIN-X and PRECOG gain timestamped projected motion;
FATIGUE-SENSE gains descriptive repeat ranges. CROSS-MOTION uses shared
evidence types. ASYM-X comparisons are withheld because this protocol
measures one locked side. TRUST-GATE still requires authenticated provenance,
independent calibration and qualified validation. Confidence stays unset.

Use licensed, held-out side-view fixtures with independently labeled phases
and reference angles to assess timing, errors, false counts and abstention.
Include depth and camera variation, occlusion, stance changes and unsupported
variants. P2 approval is required for finding codes, uncertainty handling and
trusted provenance mapping. The analyzer estimates no spinal loading,
lumbar curvature, disc compression, muscle activation, joint torque, external
load or injury probability. It adds no persistence or coaching authority.
