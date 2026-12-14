# P1.6 deterministic offline forward lunge

The private offline registry dispatches `side_unloaded_lunge_v1` to the
synthetic lunge analyzer. The protocol expects a fixed, upright side view of an
unloaded forward lunge with the whole step and return visible. The caller
supplies the view and unloaded protocol. Keypoints alone cannot establish
either. Input may be pixels or normalized image coordinates. Preserve
anatomical left and right when mirroring the image. The analyzer determines
image facing from both heel-to-toe vectors in setup, so either screen direction
works. Switch leads between complete repetitions, never mid-cycle.

## Temporal state machine

`pose_processing.py` supplies normalized coordinates, aspect correction,
bounded timestamps and bilateral anchor tracks. Both hip and ankle anchors,
both heels and both toe landmarks require visibility of at least 0.65. A
side's foot direction must project at least 0.025 image heights in the setup
direction to establish facing. The lead shoulder and knee are required for lead
geometry. The rear knee is optional. A discontinuity splits the track and an
interrupted cycle cannot complete across segments. Anchor speeds over four
image heights per second reject the sample. At least 1,000 ms of capture,
75% bilateral anchor coverage, no adjacent timestamp gap over 120 ms,
no anchor loss gap over 120 ms, and aspect drift at most 1% are required.

| Phase anchor | Observed transition |
| --- | --- |
| Setup | One or both observed knees reach at least 155°. Projected ankles are within 0.08 image heights horizontally and 0.035 vertically. Hold a stable stance within 0.025 horizontal drift for 120 ms. |
| Forward step | Exactly one ankle travels at least 0.06 image heights in the setup facing direction while the rear ankle stays within 0.05 of setup horizontally and 0.035 vertically. Lock the anatomical lead. |
| Descent | The lead ankle is at least 0.14 image heights forward and within 0.035 of its setup image height. Hold the projected plant within 0.025 horizontal drift for 80 ms, then hold the projected lead knee at or below 145° for 40 ms. |
| Bottom | The lead knee reaches at most 115° at least 120 ms after descent. Continue only after an 80 ms dwell at or below 120° while the stance stays planted. |
| Ascent | After bottom confirmation, the knee reaches at least 127° for 60 ms. A second dip to at most 115° before recovery invalidates the attempt. |
| Recovery | The lead knee reaches at least 145° while the lead ankle retreats at least 0.06 image heights from its farthest excursion. |
| Completed | Both ankles return within 0.05 horizontally and 0.035 vertically of setup. The lead hip returns within 0.06 vertically and the lead knee reaches at least 155°. Hold these conditions for 100 ms. The attempt has a 6,000 ms budget from step onset. |

Anchors are observed frame timestamps. Setup retains the initial standing frame,
and bottom retains the threshold frame only for qualifying repetitions. Other
dwell-triggered anchors record the frame that confirms the transition.
Thresholds are engineering heuristics for controlled synthetic clips. Separate
enter/exit thresholds and dwells make the detector less sensitive to a single
noisy angle or position. The heel-to-toe direction and ankle positions are
projected geometry. They do not verify contact or weight distribution.

## Measurements and trust

- Each complete repetition carries time-linked samples for lead knee, optional
  rear knee, lead hip, trunk inclination, and forward ankle displacement.
  Knee and hip angles are unsigned projected included angles in degrees.
  Trunk inclination is the unsigned projected angle of the lead hip-to-shoulder
  vector from image vertical. Missing rear-knee samples remain null.
- Per-repetition summaries carry observed extrema, peak step displacement in
  image heights, phase durations and total repetition duration in elapsed
  milliseconds. Extrema cover the observed step-to-completion samples.
  Coverage is usable bilateral anchor frames divided by submitted frames.
  It is separate from confidence. A partly visible rear knee contributes
  extrema only from its observable subset.
- Same-lead comparisons report change in knee minimum and duration. Opposite
  leads can compare knee minimum within a clip if they face the same image
  direction and setup hip-to-ankle span and step size differ by at most 15%,
  with durations within 25%. Comparisons reference completed repetitions.
  These bounds are synthetic engineering gates and carry no clinical label.
- Invalid shapes, joint coordinates and non-increasing timestamps raise the
  existing `InvalidPoseInput`. Valid clips can abstain for insufficient
  duration or landmarks, instability of aspect, timestamp discontinuity,
  excessive tracking loss, ambiguous lead, no detected lunge, incomplete
  descent or recovery, or unreliable transitions. Unsupported view and
  protocol return the registry's explicit `unavailable` reason. Successfully
  completed repetitions may survive another partial attempt in the same
  valid batch, but the partial attempt never contributes measurements.
- The result reuses the private P1.3 envelope with versioned synthetic
  provenance, null confidence and null scoring version. It emits no P2
  findings or coaching authorization.

The phase anchors support PHASE-X and future replay/GHOST-FIT. The comparable
sides and synchronized projected joint traces prepare ASYM-X and CHAIN-X.
Versioned measurements can support BIO-TWIN and BIO-MEMORY after capture and
longitudinal review. Time-indexed observations are inputs for future PRECOG;
this milestone makes no forecasts. TRUST-GATE still requires trusted capture,
persistence and calibrated acceptance.

## Synthetic evidence and integration gates

The dense 50 Hz fixtures in
[`lunge_landmark_fixture.py`](../backend/tests/lunge_landmark_fixture.py) give
left- and right-lead cases with a known 90° lead-knee minimum, 180° maximum,
0.21 image-height step and 1,260 ms cycle. Mirroring preserves those projections.
Tests also cover alternating leads, a partial second attempt, label changes,
missing rear knee, interrupted anchor tracking, timestamp errors and incomplete
recovery.

Real capture requires held-out, appropriately licensed side-view data with
independent labeled phases, both leads, camera distances, mirror transforms,
out-of-plane motion, occlusion and timestamps. Measure timing and angle error,
false counts, abstention and usable coverage before confidence calibration.
Physical step length, internal joint loading, ground-reaction forces, clinical
instability and injury probability are outside the measurement model. P2 must
approve the mapping from versioned observations to supported finding codes,
confidence and abstention policy, units, and the lunge storage/consumer schema.
There is no change to the shared contracts or authenticated evidence writer.
Running, jump and unloaded deadlift remain unavailable in the offline registry.

```sh
python -m pytest -q backend/tests/test_lunge_analyzer.py backend/tests/test_offline_pose_processing.py \
  backend/tests/test_squat_kernel.py backend/tests/test_replay_review.py \
  backend/tests/test_synthetic_movement_integration.py
```
