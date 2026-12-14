# P1.11 BIO-MEMORY

`HistoryObservation` wraps P1.10 `VersionedObservation` with an observation
UUID, analysis time and measurement-definition version. The synthetic subject,
session, attempt and capture times come from the binding. The unified evidence
retains movement, versioned protocol, view, analyzer/model, source, tracking
quality, units, timestamps, phase traces, missing measurements and reasons.
Capture conditions use the reviewed comparison key. All accepted timestamps
are timezone-aware and ordered from capture start through analysis. History
orders by capture time, analysis time and observation UUID.

`BioMemory` is immutable and single-subject. An exact replay is idempotent.
A conflicting payload for an observation UUID or another UUID for the same
attempt is rejected. Histories retain valid abstained or unavailable sessions
and reject malformed, real-mode or confidence-bearing input. Finite registered
measurements retain scope and side. Partial evidence contributes only the
available selected metric. No production persistence is provided.

BIO-TWIN consumes immutable histories. ASYM-X can read native bilateral evidence
with anatomical labels. CHAIN-X and PRECOG can inspect timestamped traces.
CROSS-MOTION can share the evidence envelope while retaining protocol limits.
FATIGUE-SENSE, SAMIE, RISK-MAP and EXPLAIN-X may use descriptive comparisons,
missingness and provenance in future reviewed work. None of those models
or clinical interpretations are implemented here.

P2 owns persisted progress, symptoms, alerts and SAFE-GATE. Future consumption
requires current consent, session/attempt authority, provenance, safety revision,
and a reviewed mapping with calibrated confidence. A favorable descriptive
comparison cannot override a hold, symptoms, a stopped session or withdrawal.
