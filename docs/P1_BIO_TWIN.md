# P1.11 BIO-TWIN

Create a reference with `create_baseline(history, target, selection, baseline_id=..., created_at=...)`.
A metric selection fixes the name, clip/repetition/gait-cycle scope and
anatomical side. Compatibility checks subject, movement, protocol and
version, view, comparison key, provenance, analyzer/model/scoring versions,
measurement-definition version, reference aspect and units. A protocol or
version change requires a separate reference ID and sufficient compatible
history. Rejected observations have machine-readable reasons.

At least five distinct prior sessions are required. Five provides a small
engineering floor for interpolated quartiles and dispersion. It carries no
clinical meaning. Use the earliest eligible observation per reference session
and the median of the selected metric's repetitions or cycles within that
observation. This gives each session equal weight. Rows must precede the target
capture time and must have been analyzed by the earlier of reference creation
and target analysis. Exclude the target session, identity and future data.
Abstention and missing values are excluded. Retain finite outliers and expose
their influence through the extrema and robust summaries.

Return count, median, inclusive interpolated Q1 and Q3, IQR (Q3 − Q1),
median absolute deviation (MAD), extrema, reference window, timestamp and
the exact contributing observations. The signed change is value − median.
Absolute change is its magnitude. Supported ratio-scale values use
100 × signed change / positive median. Projected angles, percentages,
signed timing/change fields and zero references withhold this percentage.
Robust deviation is 0.67448975 × signed change / MAD, with an explicit
`zero_variability` reason when MAD is zero.

## Lifecycle and descriptive trends

Create returns revision 1. Explicitly update a rolling baseline using the
latest eligible history before a new target. Omit the window limit for an
expanding reference or supply a session count for a trailing reference.
An update requires a newer reference observation. It returns a new revision
and preserves its predecessors. Freeze a revision to keep its reference
fixed through subsequent comparisons. Invalidate by creating a tombstone
revision. Selection considers only the latest revision of each identity and
cannot fall back within an invalidated or incompatible lineage.
Baseline version comparison returns the median change only when definitions
and capture context agree.

`summarize` compares chronological later observations against the supplied
reference. Three eligible values support stable, increasing, decreasing or
inconsistent direction. Repeated deviation means adjacent comparisons each
reach a robust magnitude of at least three in the same direction. This
threshold is an engineering choice for synthetic evaluation. Missing
or incompatible observations interrupt that sequence. Direction has no
automatic meaning about improvement, injury, readiness or fatigue.

## Synthetic checks

Fixtures cover squat knee extrema and setup-to-completion timing derived
from existing anchors, lead-leg lunge knee angle, treadmill gait cycles and
cadence, jump flight and projected landing traces, and hinge geometry and
timing. The authored jump reference `[100, 110, 120, 130, 900] ms` yields
median 120 ms, IQR 20 ms, MAD 10 ms and extrema 100–900 ms. At 150 ms the
signed change is +30 ms, +25%, and the robust deviation is about +2.023.
The high observation remains in the reference. Separate fixtures verify
zero MAD, a zero reference, other owners, missing or abstained metrics,
chronology, version/key incompatibility, fixed revisions and leakage denial.

These references are synthetic. Confidence stays unset. Trusted use requires
the provenance and safety gates in [BIO-MEMORY](P1_BIO_MEMORY.md).
