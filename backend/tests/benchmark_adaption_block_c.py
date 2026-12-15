"""Report deterministic acceptance metrics for the independently authored P2 corpus."""

from collections import Counter
import json

from app.integrations.adaption.evidence_review import evaluate_replay
from test_adaption_block_c import CORPUS, DATE, fixture_case


def benchmark() -> dict[str, object]:
    dispositions: Counter[str] = Counter()
    reasons: Counter[str] = Counter()
    movements: dict[str, Counter[str]] = {}
    accepted = offered = required = optional = false_accepts = false_rejects = correct_withholds = 0

    for case in CORPUS["cases"]:
        reader, replay = fixture_case(case)
        result = evaluate_replay(reader, replay, case["id"], clock=lambda: DATE)
        expected = case["expected"]["disposition"]
        dispositions[result.disposition] += 1
        movements.setdefault(case["movement"], Counter())[result.disposition] += 1
        if result.reason:
            reasons[result.reason] += 1
        if result.disposition == "mock_replay":
            accepted += result.coverage.accepted
            offered += result.coverage.offered
            required += len(result.coverage.missing_required)
            optional += len(result.coverage.omitted_optional)
        false_accepts += result.disposition == "mock_replay" and expected != "mock_replay"
        false_rejects += result.disposition != "mock_replay" and expected == "mock_replay"
        correct_withholds += result.disposition == expected == "withheld"
        if (result.disposition, result.reason) != (expected, case["expected"]["reason"]):
            raise AssertionError(f"Acceptance mismatch in {case['id']}")

    return {
        "mode": "synthetic fixture replay",
        "cases": len(CORPUS["cases"]),
        "dispositions": dispositions,
        "by_movement": movements,
        "reason_counts": reasons,
        "correct_withholds": correct_withholds,
        "false_replay_accepts": false_accepts,
        "false_replay_rejects": false_rejects,
        "valid_replay_factual_coverage": {
            "matched": accepted,
            "offered": offered,
            "fraction": accepted / offered if offered else None,
            "required_omissions": required,
            "optional_omissions": optional,
        },
    }


if __name__ == "__main__":
    first = benchmark()
    if first != benchmark():
        raise SystemExit("Synthetic replay results changed between runs.")
    print(json.dumps(first, indent=2, sort_keys=True))
