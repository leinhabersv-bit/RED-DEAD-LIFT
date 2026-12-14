"""Run offline from the root with PYTHONPATH=backend:backend/tests:.audit-python."""

import argparse
import json
import platform
from math import ceil
from statistics import median
from time import perf_counter_ns

from app.movement.edge_safe import evaluate_edge
from app.movement.intervene_ai import (
    FeedbackEvent, FeedbackPolicy, FeedbackState, create_candidates, evaluate_candidate, update_feedback,
)
from test_intervene_edge import context


def _measure(operation, iterations):
    samples = []
    for _ in range(iterations):
        start = perf_counter_ns()
        operation()
        samples.append((perf_counter_ns() - start)/1000)
    return {"median_us": round(median(samples), 3), "p95_us": round(sorted(samples)[ceil(.95*iterations)-1], 3)}


def run(iterations=200):
    if iterations < 1:
        raise ValueError("iterations_must_be_positive")
    item, profile, authority, edge = context(2)
    now = edge.evaluated_at
    policy = FeedbackPolicy(max_candidates=8)
    first = update_feedback(FeedbackState(), FeedbackEvent(1, now, authority),
                            item.evidence, profile, now=now, policy=policy)
    candidates = create_candidates(profile, edge, authority=authority)
    rows = {row.evidence_id: row for group in profile.groups for row in group.evidence}
    evidence_candidates = tuple(row for row in candidates if row.evidence_ids)
    invalidated_ids = frozenset(key for row in first.state.entries for key in row.candidate.evidence_ids)
    invalidation = FeedbackEvent(2, now, authority, True, invalidated_ids)
    repeat = FeedbackEvent(2, now, authority)

    def invalidate():
        return update_feedback(first.state, invalidation, item.evidence, profile, now=now, policy=policy)

    def duplicate():
        return update_feedback(first.state, repeat, item.evidence, profile, now=now, policy=policy)

    def evaluate_batch(size):
        for index in range(size):
            candidate = evidence_candidates[index % len(evidence_candidates)]
            evaluate_candidate(candidate, edge=edge, profile=profile, authority=authority, known_evidence=rows)

    returned = duplicate()
    assert len(first.state.entries) <= policy.max_candidates
    assert len(returned.state.entries) <= policy.max_candidates
    assert all(not invalidated_ids.intersection(row.candidate.evidence_ids) for row in invalidate().state.entries)
    assert any(row.reasons == ("duplicate_source_or_notice",) for row in returned.reviews)
    return {
        "python": platform.python_version(), "platform": platform.platform(),
        "architecture": platform.machine(), "iterations_per_case": iterations,
        "fixture": "synthetic side treadmill running profile",
        "source_rows": len(rows), "candidate_count": len(candidates),
        "collection_limit": policy.max_candidates, "returned_candidates": len(returned.state.entries),
        "duplicate_notices": sum(row.reasons == ("duplicate_source_or_notice",) for row in returned.reviews),
        "quality_check": _measure(lambda: evaluate_edge(item.evidence, now=now, authority=authority, profile=profile), iterations),
        "candidate_batches": {str(size): _measure(lambda: evaluate_batch(size), iterations) for size in (1, 16, 64, 256)},
        "invalidation_update": _measure(invalidate, iterations), "duplicate_update": _measure(duplicate, iterations),
    }


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--iterations", type=int, default=200)
    args = parser.parse_args()
    print(json.dumps(run(args.iterations), indent=2))
