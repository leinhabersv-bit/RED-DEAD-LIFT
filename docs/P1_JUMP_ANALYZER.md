# P1.8 offline jump and landing intelligence

`side_jump_v1` accepts synthetic landmarks for an unloaded two-foot vertical
countermovement jump. Use a level, fixed side camera with the full body, both
feet, the entire flight and the landing zone in view. Start with quiet standing
and end after the participant settles. The caller attests the declared variant
and camera view. Single-leg, broad and drop jumps require separate protocols.
Keypoints alone cannot independently establish camera stability, ground
contact, or protocol identity.

## State machine and quality gates

The engine uses both hips, ankles, heels and forefeet with at least 0.65
visibility. Each foot's lower heel/toe point establishes a deck reference from
standing, with the ankle supplying horizontal position. Coordinates use
aspect-corrected image heights, down-positive vertical y and elapsed
milliseconds. Image mirroring preserves anatomical labels.

| Phase | Criteria |
| --- | --- |
| Standing setup | Both foot positions and the hip center stay within 0.018 image heights of the starting observation for 120 ms. |
| Countermovement preparation | Hip center drops at least 0.045 image heights while the feet stay near setup. |
| Upward propulsion | After at least 80 ms of preparation, the hip rises 0.025 image heights from its observed low point while both feet are within 0.018 of the deck. |
| Takeoff and flight | At least 40 ms after propulsion starts, both feet clear the deck by 0.045 image heights and the hip rises 0.025 above standing. Confirm with a 40 ms dwell and retain the first qualifying sample. |
| Landing and absorption | Both feet return within 0.018 of their setup deck positions for 40 ms after at least 100 ms of flight. Retain the first qualifying sample. |
| Stabilization | At least 80 ms after estimated landing, the hip rebounds 0.02 image heights from its absorption low. Both feet remain near the deck. |
| Completion | Hold the hip within 0.018 image heights of a stable reference and 0.05 vertically of standing for 140 ms. |

Horizontal excursion above 0.08 image heights rejects stepping or travel.
Sustained single-foot clearance for 60 ms rejects ambiguous takeoff or landing.
Preparation, propulsion, flight, absorption and stabilization have bounded
timeouts. The thresholds are synthetic engineering heuristics. All anchors are
estimates based on sampled image observations; no sample implies force or
physical foot contact.

The clip needs at least 1,000 ms, 80% bilateral anchor coverage, at most a
75 ms gap, and aspect drift of at most 1%. Shared tracking rejects abrupt
anchor motion above five image heights per second. Any missing anchor splits
the cycle. Boundary foot landmarks, unsupported variants or views, interrupted
tracking, missing landing, or incomplete settling prevent the affected jump
from counting. Severe deck inconsistency and aspect changes are rejected.
Slow camera translation or zoom can still imitate motion. Keep the landing
zone visible throughout. Malformed and non-increasing timestamps raise
`InvalidPoseInput`. Unobservable angles remain absent.

## Measurements and synthetic checks

The timestamped trace carries bilateral projected knee flexion
(180° minus the included hip–knee–ankle angle), hip included angle, trunk
inclination from vertical, hip center and feet. A completed jump yields
estimated takeoff and landing timestamps, flight and phase durations,
standing-to-highest-flight hip displacement, horizontal hip excursion after
landing, preparation and landing knee flexion, and landing knee change.
Angle extrema require at least 80% observable samples in their phase. Hip and
knee coordination can be inspected on the common timestamps. The analyzer
keeps observable side-specific angles separate and withholds an asymmetry
score because a side-view clip cannot verify comparable projection on both
sides. Multiple completed jumps report the within-clip range of flight duration
and projected hip displacement.

The 50 Hz fixture has authored anchors at 420 ms and 740 ms. It returns
320 ms estimated flight, 0.16 image heights of upward hip displacement,
and 0° projected knee flexion at the landing anchor. The deeper absorption
fixture exercises the expected change in flexion. Tests include mirroring,
variable sampling, short threshold spikes, unilateral lift, missing or clipped
feet, and degenerate geometry.

PHASE-X receives phase anchors. BIO-TWIN and BIO-MEMORY can use the
versioned protocol and provenance. PRECOG and CHAIN-X receive motion traces.
FATIGUE-SENSE gets descriptive repeat ranges, and CROSS-MOTION uses the
shared evidence envelope. These are input signals, with confidence unset.
Real-camera validation needs licensed footage and independent phase references
covering occlusion, camera motion, mixed jump variants and sampling rates.
P2 must agree on approved findings, confidence, units and provenance before
trusted consumption. Physical jump height, impact force, joint torque, power,
frontal-plane valgus, injury probability and clinical safety classification
are outside this protocol.
