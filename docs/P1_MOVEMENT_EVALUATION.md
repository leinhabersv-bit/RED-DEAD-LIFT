# P1.10 movement evaluation

## Reproduction

From the repository root with the project Python environment:

```sh
python -m pytest -q backend/tests/test_five_movement_registry.py
PYTHONPATH=backend:backend/tests python backend/tests/benchmark_five_movements.py --iterations 30
```

The runner uses the same registry entry point as the suite. The
[machine-readable report](P1_MOVEMENT_BENCHMARK.json) records authored angle
and event expectations, observed counts, missing-landmark outcomes, protocol
rejection, metric availability, median runtime per clip and per input frame at
1×, 2× and 4× input size, and equality across repeat calls. Timing includes
normalization, analysis, and projection, and excludes fixture construction.
The test suites exercise the dense fixtures, variant and cross-protocol
rejection, mirroring, multiple repetitions, discontinuities, missing data and
abstention. These deterministic synthetic checks establish engineering behavior
for the fixtures. Runtime is machine- and workload-dependent.

## Recorded synthetic run

On macOS arm64 with Python 3.13, the 30-iteration run matched all five authored
angles, sampled anchor times, and expected counts at 1×. Every repeated call
at each input size produced equal evidence.

| Movement | Count | 1× frames | Median ms/clip at 1× / 2× / 4× |
| --- | ---: | ---: | ---: |
| Squat | 1 | 15 | 0.110 / 0.203 / 0.398 |
| Lunge | 1 | 87 | 1.149 / 2.432 / 4.875 |
| Running | 9 | 168 | 2.593 / 5.198 / 10.312 |
| Jump | 1 | 65 | 0.983 / 2.013 / 4.067 |
| Deadlift | 1 | 64 | 0.625 / 1.292 / 2.568 |

## Reference clips and calibration

Use fixed side views under the exact registered protocols. Record framing,
camera placement, image aspect, capture frame timestamps, mirroring and
anatomical labels. Show full body and foot-support surfaces. Keep the treadmill
camera fixed relative to the deck, keep the jump landing zone visible, and
record the declared unloaded setup for the two standing exercises and hinge.
Collect separately approved nuisance examples for occlusion, camera motion,
short clips, frame loss, wrong view and unsupported variants.

Two independent annotators label anatomical sides, usable intervals and
ambiguous frames before seeing model output. For squat label descent, bottom,
ascent and completion. For lunge also label lead side, step and recovery. For
treadmill running label each side's visible contact and toe-off with uncertainty
intervals. For jump label both-feet lift/return and stabilization. For hinge
label bottom setup, lift, upright, lowering and return. Annotate projected joint
angles using reviewed reference landmarks and the same angle convention.
Contact times are reference estimates unless synchronized with a separately
approved contact source. Retain each disagreement and adjudication separately.

Report event absolute error and median/P95, the fraction within uncertainty
intervals, angle MAE and signed bias, missed/extra cycles, detection precision
and recall, usable coverage and abstention by protocol and condition. Report
annotator event difference distributions and count agreement; report absolute
agreement and interval estimates for paired angle labels. Split by participant
and recording session before selecting heuristics. Use separate development,
calibration and locked held-out cohorts, with coverage and error reported
together. Freeze protocol and estimator versions for the held-out evaluation.

Use reviewed licenses, consent for the planned analyses, access and retention
controls, and an approved deletion process before collecting or processing
reference footage. Use de-identified annotations where feasible and keep
footage out of Git. No approved real-camera material was used for this
milestone. Real-camera validation and confidence calibration are pending.
