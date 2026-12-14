# P1.12 CHAIN-X

`coordinate` selects a completed repetition or gait cycle, anatomical side,
two named channels and an ordered PHASE-X start/end pair. It accepts a
synthetic BIO-MEMORY observation with reviewed capture conditions and at
least 75% tracking coverage. It reuses native traces and preserves their
protocol, view and provenance through the observation ID. Projected angles
use degrees. Image heights use the original downward-positive y axis.
A common projection does not imply shared anatomy across movements.

Lunge supports lead hip, knee and trunk. Running adds hip y and projected
foot clearance. Jump supports available same-side hip, knee and trunk.
Deadlift adds hip and shoulder y. Squat currently has only one joint channel
and therefore cannot supply two-channel coordination. Unavailable channels
return an explicit result. Signed angle changes retain the analyzer's own
convention, including included angles versus knee flexion.

Both observed boundary samples and at least four synchronized samples are
required. Missing channel values or cadence gaps over the protocol limit
withhold the interval. Limits are 100 ms for squat and deadlift, 120 ms for
lunge, and 75 ms for running and jump. Linear interpolation creates eleven
phase points between observed samples. It never extrapolates or bridges
missing samples or rejected gaps. Original timestamps and interpolation
flags are returned. The engine applies no smoothing.

Onset is the first of two consecutive samples in the same direction beyond
10% of maximum displacement from the phase start, with a floor of 2° or
0.01 image heights. Maximum absolute displacement timing is supplied only for
a unique extremum. Lags are second-channel minus first-channel elapsed
milliseconds. Flat or repeated extrema withhold ambiguous timing. Pearson
correlation describes the phase-normalized signals and is unavailable for
flat traces. The authored traces yielded +20 ms, −20 ms, and 0 ms onset
lags, with correlation 1 for synchronized linear signals. Repetition
consistency uses the range of observed lags when phase durations differ by
no more than 25%.

For personal context, pass a fixed phase/side/channel selection through
`session_onset_lag` and `reference_difference`. It recomputes the same
statistic over compatible BIO-TWIN references and retains their IDs and
revision. These typed observations can serve CROSS-MOTION, FATIGUE-SENSE,
PRECOG, SAMIE, RISK-MAP, EXPLAIN-X and WHAT-IF after separate validation.
P2 retains SAFE-GATE and any trusted mapping requires consent, verified
provenance and safety revision checks. Correlation supplies no causal,
force, activation, loading or injury inference.
