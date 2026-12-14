# P1.12 ASYM-X

`compare_bilateral` consumes a BIO-MEMORY observation and an explicit set of
observation IDs whose anatomical sides have been verified by the offline
reviewer. A mirrored image does not change anatomical identity. The
synthetic review input is not a production attestation.

| Movement | Bilateral support |
| --- | --- |
| Squat | Unavailable. The protocol measures one selected side. |
| Lunge | Opposite-lead projected knee minimum from native matched repetitions. |
| Treadmill running | Cycle, stance and swing durations and projected knee extrema within the native comparable window. |
| Jump | Unavailable. The current protocol does not establish comparable side projections from one side view. |
| Deadlift | Unavailable. The protocol locks one side. |

The engine uses registered units and the validated synthetic observation's
subject, protocol, view, versions and capture conditions. It requires at
least 75% tracking coverage and a native aligned window or repetition match.
Each lunge repetition is used once in deterministic native order. Running
matches eligible cycles once by temporal overlap in the native bilateral
window and requires at least two pairs. Counts may differ by side; unmatched
cycles contribute no numeric comparison. A single pair gives a difference
and withholds consistency. Two or more pairs provide population standard
deviation of paired signed differences.

The compared side means give signed left-minus-right and absolute differences.
For nonnegative supported durations, signed asymmetry is
200 × (left − right) / (left + right). Zero denominators and projected angles
withhold percentage output. The authored 220/260 ms stance fixture yields
−40 ms and −16.67%. Symmetric 220/220 ms yields zero. Comparisons describe
synthetic projected behavior and carry no clinical interpretation.

Use `reference_difference` with a compatible BIO-TWIN baseline as the
reference cohort and a callback that repeats the same bilateral query on each
reference observation. Independently verify side labels for every queried
observation. Fewer than five usable prior results withhold the reference.
The output retains baseline identity/revision and contributing observation
IDs. BIO-TWIN enforces subject, context and reference leakage checks.
Confidence stays unset; trusted coaching eligibility is false.
