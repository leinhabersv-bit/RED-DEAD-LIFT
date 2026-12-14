from dataclasses import replace
from datetime import UTC, datetime, timedelta
from uuid import UUID

import pytest

from app.movement.bio_memory import BioMemory, HistoryObservation, MetricSelection
from app.movement.bio_twin import (
    compare, compare_baseline_versions, create_baseline, freeze, invalidate, select_baseline, summarize, update,
)
from app.movement.unified_evidence import VersionedObservation, evaluate_offline
from five_movement_cases import cases

CASES = cases()
ORIGIN = datetime(2026, 1, 1, tzinfo=UTC)
SELECTIONS = (
    MetricSelection("projected_knee_angle_min", "clip", "left"), MetricSelection("lead_knee_min", "repetition", "left"),
    MetricSelection("cadence", "clip"), MetricSelection("flight_duration", "repetition"),
    MetricSelection("hip_angle_min", "repetition", "left"),
)


def record(index, case=0, *, value=None, key="same-setup", owner=1):
    fixture = CASES[case]
    measured = ORIGIN + timedelta(days=index)
    binding = replace(fixture.binding, owner_id=UUID(int=owner), session_id=UUID(int=100+index),
                      attempt_id=UUID(int=200+index), measured_at=measured, capture_started_at=measured)
    evidence = evaluate_offline(binding, fixture.frames, coordinates="normalized")
    select = SELECTIONS[case]

    def replace_values(items):
        return tuple(replace(m, value=value) if value is not None and m.name == select.name and m.side == select.side
                     else m for m in items)

    evidence = replace(evidence, measurements=replace_values(evidence.measurements),
                       observations=tuple(replace(o, measurements=replace_values(o.measurements))
                                          for o in evidence.observations))
    return HistoryObservation(UUID(int=300+index), measured, VersionedObservation(evidence, key))


def build(rows, target, selection=SELECTIONS[0], **kwargs):
    return create_baseline(BioMemory(target.subject_id, tuple(rows)), target, selection,
                           baseline_id=UUID(int=900), created_at=target.analyzed_at, **kwargs)


@pytest.mark.parametrize("case", range(5))
def test_five_movement_reference(case):
    target = record(8, case)
    reference = build([record(i, case) for i in range(1, 6)], target, SELECTIONS[case]).baseline
    assert reference.statistics.count == 5
    assert reference.statistics.mad == reference.statistics.iqr == 0
    result = compare(reference, target)
    assert result.eligible and result.absolute_difference == 0
    assert result.robust_deviation is None and result.deviation_unavailable_reason == "zero_variability"
    assert not result.trusted_coaching_eligible
    if case == 0:
        derived = build(reference.reference, target, MetricSelection("repetition_duration", "repetition", "left"))
        assert derived.baseline.statistics.median == 1200


def test_authored_dispersion_outlier_and_change():
    rows = [record(i, 3, value=value) for i, value in enumerate((100,110,120,130,900), 1)]
    target = record(8, 3, value=150)
    baseline = build(rows, target, SELECTIONS[3]).baseline
    stats = baseline.statistics
    assert (stats.median, stats.q1, stats.q3, stats.iqr, stats.mad, stats.minimum, stats.maximum) == (
        120, 110, 130, 20, 10, 100, 900,
    )
    change = compare(baseline, target)
    assert (change.absolute_difference, change.signed_difference, change.percent_difference) == (30,30,25)
    assert change.robust_deviation == pytest.approx(2.02346925)
    zero = build([record(i, 3, value=0) for i in range(1,6)], target, SELECTIONS[3]).baseline
    assert compare(zero, target).percent_unavailable_reason == "zero_reference"


def test_history_insertion_idempotency_isolation_and_timestamps():
    a, b = record(1), record(2)
    memory = BioMemory(a.subject_id, (b, a, a))
    assert memory.observations == (a, b)
    assert memory.append(a) == memory
    with pytest.raises(ValueError, match="conflicting"):
        memory.append(replace(a, analyzed_at=b.analyzed_at))
    with pytest.raises(ValueError, match="subject_mismatch"):
        memory.append(record(4, owner=2))
    with pytest.raises(ValueError, match="timestamp"):
        replace(a, analyzed_at=None)
    with pytest.raises(ValueError, match="invalid_metric"):
        record(4, value=float("nan"))


def test_freeze_update_invalidate_and_prevent_leakage():
    rows = [record(i, value=100+i) for i in range(1,6)]
    target = record(6, value=110)
    first = build((*rows, target), target, window_limit=5).baseline
    assert compare(first, rows[-1]).reason == "reference_leakage"
    next_target = record(7, value=115)
    history = BioMemory(target.subject_id, (*rows, target))
    newer = update(first, history, next_target, at=next_target.analyzed_at).baseline
    assert first.revision == 1 and newer.revision == 2
    assert compare_baseline_versions(first, newer) == 1
    frozen = freeze(newer, at=next_target.analyzed_at)
    assert update(frozen, history, next_target, at=next_target.analyzed_at).reason == "baseline_not_rolling"
    assert select_baseline((first, newer, frozen), next_target, SELECTIONS[0]) == frozen
    retired = invalidate(frozen, at=next_target.analyzed_at)
    assert select_baseline((frozen, retired), next_target, SELECTIONS[0]) is None


def test_incompatible_context_abstention_and_trend():
    rows = [record(i, value=100+i) for i in range(1,6)]
    target = record(8, value=125)
    baseline = build(rows, target).baseline
    assert build(rows[:4], target).reason == "insufficient_observations"
    assert compare(baseline, record(8, key="other")).reason == "incompatible_capture_context"
    evidence = target.evidence
    changed = replace(evidence, conditions=replace(evidence.conditions, analysis_version="new"), native=None)
    assert compare(baseline, replace(target, capture=VersionedObservation(changed,"same-setup"))).reason == "incompatible_capture_context"
    abstained = replace(evidence, outcome="abstained", reason="occluded", measurements=(), observations=(),native=None)
    assert compare(baseline, replace(target,capture=VersionedObservation(abstained,"same-setup"))).reason == "observation_not_comparable"
    missing = replace(evidence, outcome="partial", measurements=(), native=None)
    assert compare(baseline, replace(target,capture=VersionedObservation(missing,"same-setup"))).reason == "metric_unavailable"
    summary = summarize(baseline, BioMemory(target.subject_id, tuple(record(i, value=110+i) for i in (8,9,10))))
    assert summary.trend == "increasing" and summary.repeated_deviation


def test_invalid_units_and_incompatible_view_are_rejected_at_ingestion():
    item = record(1)
    evidence = item.evidence
    wrong = replace(evidence.measurements[0], unit="meters")
    with pytest.raises(ValueError, match="unit"):
        replace(item, capture=VersionedObservation(replace(evidence, measurements=(wrong,))))
    with pytest.raises(ValueError, match="context"):
        replace(item, capture=VersionedObservation(replace(evidence, capture=replace(evidence.capture,view="front"))))
