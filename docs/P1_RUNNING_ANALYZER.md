# P1.7 offline running and gait intelligence

The offline registry uses `side_running_v1` for fixed-camera, side-view,
**treadmill** running with synthetic pose landmarks. Position the upright camera
perpendicular to the belt with the belt deck approximately horizontal in the
image. Keep both feet, hips and torso in frame across the whole clip. Supply
upright coordinates and anatomical side labels. Mirroring the image preserves
those labels; the analyzer obtains the positive forward direction separately
from each side's heel-to-toe projection. Capture should keep camera, crop,
aspect and subject scale steady. The analyzer cannot verify device conditions
or recover reliable anatomical labels from swapped tracker output.

`side_overground_running_v1` is recognized as unavailable. The treadmill
heuristic uses a stationary image deck and foot travel **relative to the hip**
during stance and swing. A moving camera or an overground runner traversing the
image would require a different ground and motion model. This protocol estimates
no running speed.

## Gait-event proxies

Each anatomical side has an independent state machine over contiguous tracks
from `pose_processing.py`. Required anchors are hip, ankle, heel and toe at
visibility ≥0.65. An anchor displacement over six image heights per second
rejects the sample and starts a new track segment. The knee and shoulder are
optional for timing. The batch needs ≥2,400 ms, no adjacent sample gap above
75 ms, and ≤1% aspect change. A side needs ≥75% anchor coverage and at least
two adjacent complete cycles within one continuous valid run. Missing anchors
split side tracks. Long loss on one side may remove that side's evidence
while the other remains usable.

| Stage | Proxy and guard |
| --- | --- |
| Deck and facing | Use the 90th percentile of the side's lower heel/toe image y as its deck reference. Height increases upward relative to this reference. Heel-to-toe x components of magnitude ≥0.022 image heights establish facing. A segment with contradictory facing signals or feet more than 0.035 image heights below the reference is unsuitable. |
| Initial contact and stance | After a confirmed swing, the lower heel/toe reaches within 0.014 image heights of the deck and stays in that band for ≥40 ms. Retain the first sampled crossing as the estimated initial contact and stance onset. An already planted opening sample does not count as an event. |
| Toe-off and swing | After confirmed stance, both foot markers clear the deck by ≥0.045 image heights for ≥40 ms. Retain the first sampled crossing as the estimated toe-off and swing onset. A sample between bands does not switch state or continue a pending dwell. |
| Subsequent contact and completed cycle | Require another confirmed contact on the same anatomical side. Require stance ≥100 ms, swing ≥150 ms, cycle duration 420–1,100 ms, and stance ≤49% of cycle duration. The foot must travel ≥0.06 image heights rearward relative to the hip during stance and forward during swing. Reject failed cycles and close the sequence used for comparison. |

All phase anchors are labeled estimated and retain observed sample timestamps.
Stance and initial contact share an anchor, as do toe-off and swing.
Consecutive cycles can share boundary contacts. Cadence counts each contact
once. No phase is joined across a tracking gap; the final incomplete cycle
does not count. The thresholds suppress short noise, static poses, and
walking-like duty patterns for controlled synthetic inputs. They are
engineering thresholds, not gait classification or clinical cutoffs.

## Measurements, cadence and bilateral comparison

- Per-side outputs include complete cycles, coverage and longest anchor gap.
  The aggregate coverage is the fraction of jointly tracked frames. It can
  be zero with valid unilateral output. Coverage is distinct from confidence,
  which remains unset.
- Per-cycle outputs include duration in milliseconds, stance/swing proportions
  in percent, and timestamped foot clearance, foot position relative to the
  hip, and hip height in image-height units. Hip vertical excursion is maximum
  minus minimum image y over the cycle, separate from physical displacement.
- Joint estimates are projected 2D angles in degrees. Knee flexion is 180°
  minus the included hip–knee–ankle angle. The hip is the included
  shoulder–hip–knee angle. Trunk inclination measures absolute deviation
  from image vertical. Missing or degenerate geometry yields null trace values.
  Extrema require at least 75% observable samples in the cycle for that metric.
  Within-run consistency describes the observed range of cycle durations,
  stance durations and peak knee flexion, using at least two observations.
- Bilateral outputs require an overlapping continuous window with at least
  two complete cycles per side, the same facing direction, inferred deck
  reference separation ≤0.035 image heights, observed bilateral clearance,
  and independently observed alternating contacts separated by 160–550 ms.
  These checks can exclude a comparison while preserving either side's valid
  cycles. For each eligible metric, compare the means of the two sides'
  cycle measurements in that window. Supported metrics are cycle, stance and
  swing duration and the minimum and maximum projected knee flexion. The signed
  difference is `200 × (left_mean − right_mean) / (|left_mean| + |right_mean|)`.
  A zero denominator withholds the percentage. Positive values mean the left
  mean is larger and carry no clinical interpretation.
- Cadence requires the bilateral window and at least five unique observed
  contacts, with no inserted events. It is
  `60,000 × (contact_count − 1) / (last_ms − first_ms)` steps/min. Missing
  contacts, ambiguous alternation, or one-sided occlusion may leave cadence null
  while some side-level metrics remain usable.

Malformed timestamps and landmarks raise `InvalidPoseInput`. Valid data may
abstain with a machine-readable reason for insufficient duration or landmarks,
coverage loss, a time discontinuity, changed aspect, walking-like motion,
stationary input, ambiguous contact/toe-off, or too few cycles. The offline
registry returns an explicit unavailable result for unsupported protocols/data
modes and incompatible views.

## Synthetic verification and future work

The [authored fixture](../backend/tests/running_landmark_fixture.py) sets a
600 ms stride period with contacts offset by 300 ms. The 20 ms sampling case
returns five left and four right cycles, with 220 ms stance and 380 ms swing
on each side and 200 steps/min. Adding 40 ms of right stance preserves cadence
and yields 220/260 ms left/right stance (−16.67%) and 380/340 ms swing
(+11.11%). Tests check each side's event timestamps against the fixture oracle.
Additional cases cover irregular sampling, mirroring, walking, stationary
poses, incomplete cycles, unilateral and brief landmark loss, degenerate
geometry, noisy transitions, and zero comparison denominators.

PHASE-X receives estimated anchors. ASYM-X receives compatible comparisons.
BIO-TWIN and BIO-MEMORY can use versioned protocol and provenance. PRECOG
has timestamped inputs, CHAIN-X has projected angles, and FATIGUE-SENSE has
descriptive within-session ranges. CROSS-MOTION uses the common evidence
interface. TRUST-GATE still needs authenticated capture and independent
confidence calibration. None of these integrations activates trusted
publication or coaching authorization from this analyzer.

Validate on appropriately licensed, held-out treadmill footage with reference
event timing, anatomical labels, controlled views and out-of-protocol clips.
Quantify false/missed events, time error, cadence bias, repeatability and abstention
by sampling rate, orientation, occlusion, clothing and camera placement. Add
calibrated measurement sources and separately approved methods before making any
inference about speed, stride length in metres, ground-reaction force, loading,
torque, efficiency or injury probability. Jump and unloaded deadlift remain
unavailable in the offline registry.
