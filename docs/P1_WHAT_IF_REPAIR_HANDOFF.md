# P1.16 integration handoff

| Consumer | Private typed input or result | Handling |
| --- | --- | --- |
| SAMIE | Source `HistoryObservation` and source profile availability | Keep observed evidence in its original group. Hypothetical values belong to the separate `ScenarioResult` overlay. |
| RISK-MAP and EXPLAIN-X | Source explanation ID and separately labeled scenario text | Use the original region and side where present. Keep scenario text and values visually distinct from measurements and forecasts. |
| P2 | `SafetySnapshot` and explicit restrictions | Keep SAFE-GATE authoritative. Recheck current consent, session, revision and restrictions at the action boundary. |
| P3 | `RepairReport` and `EvidenceGap` | Show withheld diagnostics. Display suggestions only if current P2 authority permits capture and the report includes suggestion text. |
| P4 | `ScenarioResult`, source and `SimulatedValue` | Label the overlay synthetic and hypothetical. Keep it out of clinical risk, progress, clearance and recovery displays. |
| P5 | Future owner-scoped transport proposal | Review exact consent and revision semantics, allowlist display fields, and keep raw identifiers private. Current interfaces remain offline Python. |

These modules have no persistence or provider wiring. The measured history
type rejects simulated values and scenarios. A future INTERVENE-AI consumer
can evaluate descriptive suggestions offline using the typed reasons,
always subject to current P2 authority. Scope EDGE-SAFE to local
quality/permission suppression and deterministic regression fixtures before
reviewing real capture integration. Keep provider audio and live model calls
outside either acceptance path.
