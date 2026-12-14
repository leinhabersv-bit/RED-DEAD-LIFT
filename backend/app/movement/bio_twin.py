"""Versioned synthetic reference statistics and descriptive longitudinal comparisons."""

from collections.abc import Callable, Sequence
from dataclasses import dataclass, replace
from datetime import datetime
from statistics import median, quantiles
from typing import Literal
from uuid import UUID

from .bio_memory import BioMemory, HistoryObservation, MetricSelection, utc_instant

MIN_SESSIONS = 5


def comparison_context(item: HistoryObservation) -> tuple:
    evidence = item.evidence
    binding = evidence.capture
    conditions = evidence.conditions
    return (
        item.subject_id, binding.movement, binding.protocol, evidence.protocol_version, binding.view,
        binding.data_mode, item.capture.comparison_key, item.definition_version,
        conditions.analysis_version, conditions.model_version, conditions.scoring_version,
        conditions.source, conditions.reference_aspect,
    )


@dataclass(frozen=True, slots=True)
class ReferenceStatistics:
    count: int
    median: float
    q1: float
    q3: float
    mad: float
    minimum: float
    maximum: float

    @property
    def iqr(self) -> float:
        return self.q3 - self.q1


@dataclass(frozen=True, slots=True)
class Baseline:
    baseline_id: UUID
    revision: int
    created_at: datetime
    state: Literal["rolling", "frozen", "invalidated"]
    context: tuple
    selection: MetricSelection
    unit: str
    window_limit: int | None
    reference: tuple[HistoryObservation, ...]
    statistics: ReferenceStatistics

    @property
    def window(self) -> tuple[datetime, datetime]:
        return self.reference[0].captured_at, self.reference[-1].captured_at


@dataclass(frozen=True, slots=True)
class BaselineBuild:
    baseline: Baseline | None
    reason: str | None
    excluded: tuple[tuple[UUID, str], ...] = ()


def create_baseline(
    history: BioMemory, target: HistoryObservation, selection: MetricSelection, *,
    baseline_id: UUID, created_at: datetime, window_limit: int | None = None,
) -> BaselineBuild:
    created_at = utc_instant(created_at)
    if not isinstance(baseline_id, UUID) or not baseline_id.int:
        raise ValueError("invalid_baseline_identity")
    if window_limit is not None and (type(window_limit) is not int or window_limit < MIN_SESSIONS):
        raise ValueError("invalid_reference_window")
    if history.subject_id != target.subject_id:
        return BaselineBuild(None, "subject_mismatch")
    if not target.comparison_eligible:
        return BaselineBuild(None, "target_not_comparable")
    target_metrics = target.measurements(selection)
    if not target_metrics:
        return BaselineBuild(None, "metric_unavailable")
    unit = target_metrics[0].unit
    context = comparison_context(target)
    accepted = {}
    excluded = []
    for item in history.observations:
        metrics = item.measurements(selection)
        if (item.captured_at >= target.captured_at or item.session_id == target.session_id
                or item.observation_id == target.observation_id
                or item.evidence.capture.attempt_id == target.evidence.capture.attempt_id
                or item.analyzed_at > min(created_at, target.analyzed_at)):
            reason = "reference_leakage"
        elif not item.comparison_eligible:
            reason = "observation_not_comparable"
        elif comparison_context(item) != context:
            reason = "incompatible_capture_context"
        elif not metrics:
            reason = "metric_unavailable"
        elif any(metric.unit != unit for metric in metrics):
            reason = "incompatible_unit"
        elif item.session_id in accepted:
            reason = "duplicate_reference_session"
        else:
            accepted[item.session_id] = item, median(metric.value for metric in metrics)
            continue
        excluded.append((item.observation_id, reason))

    retained = list(accepted.values())
    if window_limit is not None:
        excluded.extend((item.observation_id, "outside_reference_window") for item, _ in retained[:-window_limit])
        retained = retained[-window_limit:]
    if len(retained) < MIN_SESSIONS:
        return BaselineBuild(None, "insufficient_observations", tuple(excluded))
    reference, values = zip(*retained, strict=True)
    center = median(values)
    q1, _, q3 = quantiles(values, n=4, method="inclusive")
    statistics = ReferenceStatistics(len(values), center, q1, q3,
                                     median(abs(v - center) for v in values), min(values), max(values))
    baseline = Baseline(baseline_id, 1, created_at, "rolling", context, selection, unit,
                        window_limit, reference, statistics)
    return BaselineBuild(baseline, None, tuple(excluded))


@dataclass(frozen=True, slots=True)
class MovementComparison:
    eligible: bool
    reason: str | None
    reference_count: int
    value: float | None = None
    absolute_difference: float | None = None
    signed_difference: float | None = None
    percent_difference: float | None = None
    robust_deviation: float | None = None
    direction: Literal["higher", "lower", "unchanged"] | None = None
    percent_unavailable_reason: str | None = None
    deviation_unavailable_reason: str | None = None
    trusted_coaching_eligible: Literal[False] = False


def compare(baseline: Baseline, target: HistoryObservation) -> MovementComparison:
    count = baseline.statistics.count
    if baseline.state == "invalidated":
        return MovementComparison(False, "invalidated_baseline", count)
    if target.subject_id != baseline.context[0]:
        return MovementComparison(False, "subject_mismatch", count)
    if not target.comparison_eligible:
        return MovementComparison(False, "observation_not_comparable", count)
    if comparison_context(target) != baseline.context:
        return MovementComparison(False, "incompatible_capture_context", count)
    if target.captured_at <= baseline.window[1] or any(
        item.observation_id == target.observation_id or item.session_id == target.session_id
        or item.evidence.capture.attempt_id == target.evidence.capture.attempt_id
        or item.analyzed_at > target.analyzed_at for item in baseline.reference
    ):
        return MovementComparison(False, "reference_leakage", count)
    metrics = target.measurements(baseline.selection)
    if not metrics:
        return MovementComparison(False, "metric_unavailable", count)
    if any(metric.unit != baseline.unit for metric in metrics):
        return MovementComparison(False, "incompatible_unit", count)

    value = median(metric.value for metric in metrics)
    center, mad = baseline.statistics.median, baseline.statistics.mad
    delta = value - center
    ratio_scale = (baseline.unit in ("count", "milliseconds", "image_heights", "steps_per_minute")
                   and not baseline.selection.name.startswith(("repeated_", "knee_minus_")))
    percent_reason = ("unsuitable_percent_metric" if not ratio_scale else
                      "zero_reference" if center == 0 else "unsuitable_percent_metric" if center < 0 else None)
    return MovementComparison(
        True, None, count, value, abs(delta), delta,
        100 * delta / center if percent_reason is None else None,
        0.6744897501960817 * delta / mad if mad else None,
        "higher" if delta > 0 else "lower" if delta < 0 else "unchanged",
        percent_reason, None if mad else "zero_variability",
    )


def _revise(baseline: Baseline, timestamp: datetime, **changes) -> Baseline:
    timestamp = utc_instant(timestamp)
    if timestamp < baseline.created_at or baseline.state == "invalidated":
        raise ValueError("invalid_baseline_transition")
    return replace(baseline, revision=baseline.revision + 1, created_at=timestamp, **changes)


def freeze(baseline: Baseline, *, at: datetime) -> Baseline:
    if baseline.state != "rolling":
        raise ValueError("baseline_not_rolling")
    return _revise(baseline, at, state="frozen")


def invalidate(baseline: Baseline, *, at: datetime) -> Baseline:
    return _revise(baseline, at, state="invalidated")


def update(baseline: Baseline, history: BioMemory, target: HistoryObservation, *, at: datetime) -> BaselineBuild:
    if baseline.state != "rolling":
        return BaselineBuild(None, "baseline_not_rolling")
    at = utc_instant(at)
    if at < baseline.created_at:
        return BaselineBuild(None, "invalid_baseline_transition")
    eligibility = compare(baseline, target)
    if not eligibility.eligible:
        return BaselineBuild(None, eligibility.reason)
    if history.subject_id != target.subject_id:
        return BaselineBuild(None, "subject_mismatch")
    combined = BioMemory(history.subject_id, (*baseline.reference, *history.observations))
    result = create_baseline(combined, target, baseline.selection, baseline_id=baseline.baseline_id,
                             created_at=at, window_limit=baseline.window_limit)
    if result.baseline is None:
        return result
    if result.baseline.window[1] <= baseline.window[1]:
        return BaselineBuild(None, "no_new_reference_observations", result.excluded)
    return replace(result, baseline=replace(result.baseline, revision=baseline.revision + 1))


def select_baseline(
    versions: Sequence[Baseline], target: HistoryObservation, selection: MetricSelection,
) -> Baseline | None:
    latest = {}
    for baseline in versions:
        previous = latest.get(baseline.baseline_id)
        if previous is None or baseline.revision > previous.revision:
            latest[baseline.baseline_id] = baseline
        elif baseline.revision == previous.revision and baseline != previous:
            raise ValueError("conflicting_baseline_revision")
    eligible = (b for b in latest.values() if b.selection == selection and compare(b, target).eligible)
    return max(eligible, key=lambda b: (b.created_at, b.baseline_id), default=None)


def compare_baseline_versions(left: Baseline, right: Baseline) -> float:
    if (left.context, left.selection, left.unit) != (right.context, right.selection, right.unit):
        raise ValueError("incompatible_baseline_versions")
    return right.statistics.median - left.statistics.median


@dataclass(frozen=True, slots=True)
class LongitudinalSummary:
    trend: Literal["stable", "increasing", "decreasing", "inconsistent", "insufficient_history"]
    repeated_deviation: bool
    comparisons: tuple[tuple[UUID, MovementComparison], ...]


def summarize(baseline: Baseline, history: BioMemory) -> LongitudinalSummary:
    if history.subject_id != baseline.context[0]:
        raise ValueError("subject_mismatch")
    comparisons = tuple((item.observation_id, compare(baseline, item))
                        for item in history.observations if item.captured_at > baseline.window[1])
    values = [row.value for _, row in comparisons if row.eligible]
    steps = [b - a for a, b in zip(values, values[1:]) if b != a]
    trend = ("insufficient_history" if len(values) < 3 else "stable" if not steps else
             "increasing" if min(steps) > 0 else "decreasing" if max(steps) < 0 else "inconsistent")
    deviations = [row.robust_deviation for _, row in comparisons]
    repeated = any(a is not None and b is not None and (min(a, b) >= 3 or max(a, b) <= -3)
                   for a, b in zip(deviations, deviations[1:]))
    return LongitudinalSummary(trend, repeated, comparisons)


@dataclass(frozen=True, slots=True)
class ReferenceDifference:
    baseline_id: UUID
    revision: int
    reason: str | None
    reference_count: int = 0
    reference_median: float | None = None
    difference: float | None = None
    reference_observation_ids: tuple[UUID, ...] = ()


def reference_difference(baseline: Baseline, target: HistoryObservation,
                         measure: Callable[[HistoryObservation], float | None]) -> ReferenceDifference:
    """Recompute a derived metric over compatible, prior BIO-TWIN reference observations."""
    eligibility = compare(baseline, target)
    if not eligibility.eligible:
        return ReferenceDifference(baseline.baseline_id, baseline.revision, eligibility.reason)
    value = measure(target)
    if value is None:
        return ReferenceDifference(baseline.baseline_id, baseline.revision, "metric_unavailable")
    reference = [(row.observation_id, measured) for row in baseline.reference if (measured := measure(row)) is not None]
    ids = tuple(id for id, _ in reference)
    if len(reference) < MIN_SESSIONS:
        return ReferenceDifference(baseline.baseline_id, baseline.revision, "insufficient_comparable_reference", len(reference),
                                   reference_observation_ids=ids)
    center = median(measured for _, measured in reference)
    return ReferenceDifference(baseline.baseline_id, baseline.revision, None, len(reference), center, value-center, ids)
