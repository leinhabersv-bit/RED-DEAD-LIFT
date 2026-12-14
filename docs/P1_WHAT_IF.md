# WHAT-IF synthetic sensitivity analysis

Use `what_if.simulate(history_observation, scenario, as_of=..., max_age=...)`
with an explicitly synthetic BIO-MEMORY observation. The input selects
one eligible SAMIE evidence ID, its anatomical side, units, source owner,
session and protocol. The scenario has a nonzero UUID and timezone-aware
creation instant. Source analysis must be available by that instant, and the
scenario must be available by the caller's cutoff.

The engine rebuilds the SAMIE profile. Each successful result carries the
original typed evidence, analysis and model versions, geometry frame,
capture interval, source IDs and reference provenance. The detached
`SimulatedValue` carries the hypothetical value and difference. The engine
labels its assumptions and availability and provides an explanation separate
from the source explanation. BIO-MEMORY rejects hypothetical types.

| Movement | Supported perturbations | Synthetic example |
| --- | --- | --- |
| Side unloaded squat | Projected knee minimum/maximum, setup-to-completion timing | Minimum knee angle 100° → 105° |
| Side unloaded lunge | Lead knee, lead hip and trunk bounds, repetition timing | Repetition duration 1,260 → 1,290 ms |
| Side treadmill running | Cycle and stance timing, verified bilateral stance difference | Stance duration 220 → 230 ms |
| Side jump | Flight and stabilization durations, registered projected landing angles | Stabilization duration 280 → 260 ms |
| Side unloaded deadlift | Hip, knee and trunk bounds, repetition timing, hip-to-knee onset lag | Onset lag 20 → 10 ms |

Angle deltas are limited to 10° with projection bounds and opposite extrema
checks where available. Duration deltas are limited to the lesser of 100 ms
and 10% of the source. Partial-phase durations stay inside the observed
enclosing interval, with at least 1 ms reserved for other intervals. Cycle
duration stays above the corresponding observed stance duration when present.
Bilateral timing requires anatomically verified matched cycles. Its difference
is varied as a scalar. The limit is the lesser of 20 ms and 1% of the support
span. Deadlift onset lag stays inside the signed common phase interval, with
a delta capped at the lesser of 40 ms and 10% of the interval. These limits
define a reproducible synthetic sensitivity experiment.

Each timing result keeps the source anchors intact and varies a descriptive
duration only. The result demonstrates local scalar sensitivity. Coupled
kinematics, landmark imputation, changes in movement phase identity,
repetition-to-repetition trajectories and counterfactual PRECOG sequences are
outside the supported experiment. The engine preserves the source SAMIE
availability and returns a distinct simulated-overlay availability. For
compatible BIO-TWIN references, it recomputes the target median after replacing
one supported scalar. Historical reference values remain fixed. Scenario
freshness also withholds comparisons when creation or the newest reference
contributor falls outside the caller's age window.

Keep the scenario label visible on every hypothetical result. The output
carries no calibrated confidence or authorization and supports no conclusion
about clinical outcomes, recovery, or physical feasibility.
