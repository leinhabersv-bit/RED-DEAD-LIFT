# P1.2 deterministic squat kernel

`backend/app/movement/squat_kernel.py` analyzes one side-view, unloaded squat
protocol. It accepts a bounded sequence of `SquatFrame` values, a movement
identifier, a camera view, and an optional locked anatomical side. It has
no HTTP, persistence, authentication, clock, or provider dependency. The
caller is responsible for establishing that capture follows the unloaded
protocol. The kernel cannot establish this from image points.

## Input and result

- A frame contains an integer elapsed timestamp within 0–30,000 ms, width over
  height within 0.1–10, and optional left and right legs. A leg contains
  nullable hip, knee, and ankle joints. A joint carries normalized x/y in
  [0,1] and visibility in [0,1]. Native image x increases right and y
  increases down. Adapt anatomical side and orientation before entry. Preserve
  input elapsed timestamps and nulls. This kernel does not mirror, rotate,
  interpolate, or smooth points. It has no UTC or world-space coordinates.
- The kernel accepts at most 240 strictly time-ordered frames. A malformed
  batch, non-finite or out-of-range value, repeated timestamp, or unknown
  identifier raises `InvalidSquatInput`. A known unsupported movement or a
  known non-side view produces `incompatible_movement` or `incompatible_view`.
- A measured result has a selected-side nullable trace, observed extrema,
  complete repetitions and phase event timestamps. Its extrema are over the
  usable trace, including valid samples outside a complete repetition.
  A partial cycle never increments the count. The conditions carry movement,
  view, anatomical side, reference aspect, duration, protocol, analysis
  version, units and unverified input provenance. Scoring version and
  confidence are null.
- A valid batch with insufficient evidence produces an `AbstainedSquat`
  with conditions, tracking diagnostics and a machine-readable reason. It
  has no angle outputs, rep count, score, findings, or coaching authorization.
  Coverage is the fraction of submitted frames with usable selected-side
  geometry. It does not account for frames discarded before submission or
  estimate confidence. Coverage is unavailable for an empty or incompatible
  capture. Longest sample gap records elapsed time, independently of coverage.

## Geometry and quality rules

The replay endpoint and the kernel share `pose_geometry.py`. It uses the
existing per-joint visibility floor of 0.65 and requires points strictly inside
the image for geometry. Horizontal vector components are scaled by aspect
before taking the dot product. The result is a rounded unsigned 2D included
angle in degrees. Degenerate vectors leave null samples. This does not
measure anatomical 3D flexion, force, joint loading, or injury likelihood.
Replay retains its existing side selection, repetition rules and response
shape. The offline kernel uses a stricter process for qualifying cycles.

When the caller supplies a side, it stays locked. Otherwise the first usable
leg locks the trace, with left selected on ties. The kernel withholds output
for fewer than 12 samples or a clip under 1,000 ms (`capture_too_short`), no
usable leg geometry (`insufficient_observable_joints`), coverage below 65% or
an adjacent timestamp gap over 400 ms (`excessive_tracking_loss`), or aspect
drift greater than 1% from the first frame (`unstable_aspect`). A missing
angle resets any pending cycle. An adjacent change over 35° in up to 100 ms
abstains as `unreliable_phase_evidence` for this controlled protocol. Excursion
under 10° returns `no_squat_detected`. Other clips without a qualified complete
cycle return `incomplete_squat`. These are fixed engineering heuristics.
They need held-out validation and can abstain on actual movement.

## Squat phases

Phase timestamps identify sampled threshold events. They do not estimate an
unsampled instant.

| Event | Observed rule |
| --- | --- |
| Setup | Stand at ≥155° for at least 120 ms of consecutive usable standing samples. Record the initial standing timestamp. |
| Descent | After setup, the first sample below 145°. |
| Bottom | First sample at ≤105° at least 180 ms after descent, confirmed by a 120 ms dwell at or below that threshold. |
| Ascent | First sample at ≥115° below standing after the confirmed bottom. A new dip to ≤105° restarts bottom and ascent confirmation. |
| Completion | First return to ≥155° at least 220 ms after bottom and 100 ms after ascent start. Confirm that return with a further 120 ms of consecutive standing samples. Record the first return timestamp only after confirmation. |

A pause can extend a valid phase. A premature return to standing before a
cycle qualifies resets the attempt. An isolated high sample cannot count a
rep. A gap or missing point cannot supply the missing phase. Multiple complete
cycles are counted independently, with a confirmed standing return available
as the next setup. This is a descriptive image measurement, with no calibrated
confidence or clinical validation.

## P1.3 proposal and approval boundary

With P2, P3 and P5 approval, exercise this kernel through a synthetic-only
producer harness. P2 issues an active server-owned session and safety decision.
A separate producer authenticates owner and capture source, checks the
movement, view, consent, revision, expiry and stop state, and maps validated
observations to the reviewed private squat result. Recheck authority at the
atomic, idempotent write boundary, then return only the committed reference
for the P2 completion receipt. Test revoked, foreign, stale and duplicate
attempts. Keep raw frames out of logs. Confirm coordinate transforms, model
artifact versions, allowed storage and provenance with P3/P5. Browser replay
and its measurements supply no trusted capture evidence. With no calibrated
confidence, this kernel cannot meet P2's existing 0.80 confidence floor for
measured completion or authorize guidance. The first harness must preserve
that distinction through abstention or an explicitly isolated synthetic fixture.
Live activation, shared wire changes, route registration and migration or
grant changes need separate approval.

## Reproduce the tests

```sh
python -m pytest -q backend/tests/test_squat_kernel.py backend/tests/test_replay_review.py
```

Synthetic geometry and timing cases cover one and multiple reps, false starts,
partial stays and brief threshold crossings, exact threshold boundaries,
occlusion, side switching, malformed timestamps, long gaps, incompatible
view, aspect drift and noisy data. Replay golden checks cover the full
squat and front-jump payloads, no-store, timestamp and rep output, nulls, and
existing timestamp errors. The focused suite does not assess device-camera
conditions, trusted persistence or measurement accuracy.
