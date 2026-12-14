# P1.14 PRECOG

PRECOG forecasts one projected channel at 200, 300 or 500 ms from synthetic,
side-view observations. `forecast` accepts typed timestamped projected
samples. `from_landmarks` reuses normalized, aspect-corrected geometry from
the same offline registry. It projects the available prefix without running
a completed-repetition analyzer over future video. The caller supplies
verified anatomical identity and PHASE-X anchors with explicit confirmation
times. Retrospective anchor timestamps alone do not establish when a phase
became known.

| Movement | Forecastable channels |
| --- | --- |
| Squat | Projected included knee angle |
| Lunge | Lead-side included knee and hip angles, trunk inclination |
| Treadmill running | Knee flexion, included hip angle, trunk inclination within observed stance or swing |
| Jump | Projected knee flexion, hip angle, trunk inclination and selected hip image-relative y trajectory |
| Unloaded deadlift | Included hip and knee angles, trunk inclination |

The lunge caller binds the verified lead side. Jump y uses a down-positive
normalized image coordinate. Its forecast describes projected displacement
relative to the current image position and cannot establish physical height.
Unsupported views, real mode and unregistered variants remain unavailable.
The forecast result carries subject/session binding, observation timestamps,
phase confirmation, units, source, model/version, origin/target, quality and a
structured deterministic explanation.

## Models and abstention

- Persistence holds the latest value.
- Velocity fits an ordinary least-squares slope to four recent samples on
  actual elapsed seconds and extrapolates from the latest observation.
- Regularized acceleration compares slopes over two overlapping four-sample
  windows, divides by their elapsed center separation, and shrinks the
  finite-difference acceleration by 25%. It adjusts velocity from the
  recent window center to the latest sample and uses quadratic extrapolation.
- The selector starts with persistence. With at least ten samples and a
  nonflat trace, it compares rolling one-step absolute residuals strictly
  inside the prefix. A candidate must improve mean loss by 15% over the
  current choice. This selection criterion does not use the held-out target.
  Numerical failures and out-of-range selected predictions abstain. The
  benchmark can request each candidate explicitly.

Only the last 600 ms in the current confirmed phase are used. Require at
least five usable samples spanning 160 ms, with no gap over 100 ms and
forecast horizon at most twice the observed span. A missing observation
withholds forecasting, and below 80% coverage is separately identified.
The input requires one verified anatomical side. Contradictory motion steps
of at least 1° or 0.005 image heights indicate a direction reversal.
Angle outputs must remain within geometric bounds, and image y within the
frame. These are synthetic engineering gates. A future phase transition may
still be invisible at the origin, and no future phase or event is emitted.
Traces with a last observation over 100 ms behind the origin abstain.

Historical residuals describe one-step prefix errors only. The benchmark
describes errors against separate authored future samples. Both are
uncalibrated; prediction intervals and confidence remain unavailable.
Personal comparisons retain BIO-TWIN baseline identity/revision and source
observation IDs. The origin evidence and baseline must already be available
at the origin. The comparison evaluates the same phase offset in compatible
prior sessions and withholds comparisons crossing historical phase
boundaries. Jump bilateral hip-center history cannot stand in for a
single-side hip trajectory. P2 retains SAFE-GATE, including pain,
consent, stop and safety revisions.

## Synthetic benchmark

Run from the checkout root with the Python test environment:

```sh
PYTHONPATH=backend:backend/tests python backend/tests/benchmark_precog.py
```

The [machine-readable benchmark](P1_PRECOG_BENCHMARK.json) records MAE,
RMSE, signed bias, availability, abstentions, runtime and equality across
repeat calls by model, horizon, movement and metric. It also records
persistence MAE on the same forecastable cases. Runtime includes abstentions
and varies by machine. The same authored angular equations are used across
four movement channels, so their matching synthetic error values do not
imply matching real-world performance.

| Channel group | 200 ms selected / persistence MAE | 300 ms | 500 ms |
| --- | ---: | ---: | ---: |
| Squat knee, lunge hip, treadmill knee, deadlift trunk, each in degrees | 1.277 / 4.678 | 1.976 / 7.095 | 3.527 / 12.048 |
| Jump hip y, image heights | 0.00697 / 0.02228 | 0.01092 / 0.03378 | 0.01974 / 0.05750 |

The selected model forecast 6/13 cases per angular channel and 5/13 for
jump hip y at each horizon. Persistence beat it on the unseen future
plateau at every horizon. Longer horizons increase exposure to undetected
changes. Median runtime for the selected model was about 7–8 microseconds
per case on the recorded Mac. All repeated calls produced equal results.

Real-camera validation remains pending. Use consented, protocol-matched
reference clips and independent timestamped labels, split by participant
and recording session, with calibration separate from locked evaluation.
Report error and abstention jointly by horizon, occlusion and transition.
SAMIE, RISK-MAP, WHAT-IF, REPAIR, INTERVENE-AI, EDGE-SAFE and Adaption
evaluation may consume the typed forecast and explanation in future
reviewed work.
