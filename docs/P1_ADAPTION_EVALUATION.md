# Offline Adaption adapter evaluation

`ReplayAdapter.replay()` exposes a transport-free interface for fixture
responses. `validate_output()` requires the exact structured schema, scope and
current authority. It checks cited values within a small floating-point
serialization tolerance, ancestry, movement, anatomy, definition, units,
reference revision, classification and interpretation. Free text and unknown
fields are rejected. Diagnosis, injury-probability and prescription claim
categories have explicit rejection codes. Rejected outputs are reported by
claim index and reason without retaining provider wording.

`evaluate()` uses a replay only when every claim qualifies, then renders
its selection through trusted P1 templates. A mixed valid/invalid batch uses a
currently eligible deterministic fallback. A stale or revoked request can
preserve only a current, same-scope baseline. If current authority or evidence
is insufficient, preserve abstention. No output carries coaching or
assessment authority or calibrated confidence. The replay can change selection
and order of known facts. It cannot add a new measurement or new narrative.

## Reproduce

Activate the project's Python environment. Run from the repository root on
macOS or Linux:

```bash
PYTHONPATH=backend:backend/tests python backend/tests/benchmark_adaption_eval.py
python -m pytest -q backend/tests/test_adaption_eval.py
```

PowerShell equivalent:

```powershell
$env:PYTHONPATH = "backend;backend/tests"
python backend/tests/benchmark_adaption_eval.py
Remove-Item Env:PYTHONPATH
python -m pytest -q backend/tests/test_adaption_eval.py
```

The runner emits deterministic case-level citations, dispositions and
confusion-style counts. Precision and rejection recall are unavailable when
their denominators are zero. The comparison scores replay batch acceptance
against authored labels, and baseline delivery against independently defined
availability. The two confusion matrices answer different questions.

| Measure | Result |
| --- | --- |
| Cases | 57, comprising 43 squat, 3 lunge, 4 running, 4 jump and 3 deadlift |
| Replay batch acceptance | 11 true accepts, 46 true rejects, 0 false accepts, 0 false rejects |
| Baseline delivery | 37 true eligible, 20 true withheld, 0 false eligible, 0 false withheld |
| Final dispositions | 11 replay selections, 26 deterministic fallbacks, 20 abstentions |
| Authored citations in replay-eligible cases | Baseline 14/14, replay 12/14 |
| Repeatability | All 57 dispositions and results reproduced |

An ordered replay can rearrange two valid squat facts. A subset replay drops
one of them. The replay-only hypothetical selection omits the separate
measured source fact that the baseline retains. These account for the
coverage difference. A fabricated squat angle falls back to the validated
100-degree descriptive result. An expired-session replay abstains, even if
its citation and value otherwise match.

The adapter and its evaluator are research code. The mock coverage measures
deterministic policy behavior and says nothing about a live provider's
groundedness, output quality, latency, cost, or comparative performance.
