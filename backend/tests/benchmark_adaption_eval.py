"""Run with PYTHONPATH=backend:backend/tests and the project Python environment."""

import json
from collections import Counter
from dataclasses import asdict

from app.movement.adaption_eval import ReplayAdapter, count_decisions, evaluate
from adaption_eval_cases import CORPUS, expected_claim, prepare_case


def run():
    rows = []
    prepared = {}
    for case in CORPUS["cases"]:
        source, response, authored_claims = prepare_case(case)
        prepared[case["id"]] = (case, source, response, authored_claims)
    adapter = ReplayAdapter({case_id: item[2] for case_id, item in prepared.items()})
    for case_id, (case, source, _, authored_claims) in prepared.items():
        response = adapter.replay(source.envelope)
        now = source.envelope.evaluated_at
        result = evaluate(source, response, current=source, now=now)
        expected = case["expected"]
        expected_facts = {row["citation"] for row in authored_claims} if expected["grounded_baseline"] else set()
        if case["setup"] == "hypothetical":
            expected_facts.add(expected_claim(case_id, CORPUS["sources"]["squat"])["citation"])
        accepted_facts = {fact.citation for fact in result.provider.accepted}
        baseline_facts = {row.citation for row in result.baseline}
        rows.append({
            "case": case_id, "movement": source.envelope.movement,
            "expected_replay_acceptance": expected["accept_replay"],
            "actual_replay_acceptance": result.disposition == "provider_replay",
            "expected_baseline_delivery": expected["grounded_baseline"],
            "actual_baseline_delivery": bool(result.baseline),
            "disposition": result.disposition,
            "fallback_reason": result.fallback_reason,
            "provider_rejections": [asdict(row) for row in result.provider.rejected],
            "authority_eligible": source.envelope.authority.review_eligible,
            "expected_citations": sorted(expected_facts),
            "baseline_citations": sorted(baseline_facts),
            "accepted_replay_citations": sorted(accepted_facts),
            "selected_citations": [row.citation for row in result.selected],
            "repeatable": result == evaluate(source, response, current=source, now=now),
        })

    def ratio(numerator, denominator):
        return numerator / denominator if denominator else None

    def check_metrics(expected, actual):
        counts = count_decisions(tuple((row[expected], row[actual]) for row in rows))
        return asdict(counts) | {"acceptance_precision": counts.acceptance_precision,
                                 "rejection_recall": counts.rejection_recall}

    eligible = [row for row in rows if row["expected_replay_acceptance"]]
    expected_total = sum(len(row["expected_citations"]) for row in eligible)

    def coverage(key):
        return ratio(sum(len(set(row[key]) & set(row["expected_citations"])) for row in eligible), expected_total)

    return {
        "corpus_version": CORPUS["version"], "case_count": len(rows), "data": "synthetic_fixture_replay",
        "movement_counts": dict(Counter(row["movement"] for row in rows)),
        "outcomes": dict(Counter(row["disposition"] for row in rows)),
        "baseline_delivery": check_metrics("expected_baseline_delivery", "actual_baseline_delivery"),
        "replay_batch_acceptance": check_metrics("expected_replay_acceptance", "actual_replay_acceptance"),
        "eligible_case_baseline_coverage": coverage("baseline_citations"),
        "eligible_case_replay_coverage": coverage("accepted_replay_citations"),
        "all_outcomes_repeatable": all(row["repeatable"] for row in rows),
        "rows": rows,
    }


if __name__ == "__main__":
    print(json.dumps(run(), indent=2))
