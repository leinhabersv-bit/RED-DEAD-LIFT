"""Descriptive movement changes across comparable repetitions in one synthetic clip."""

from dataclasses import dataclass, replace
from itertools import combinations
from statistics import median, quantiles
from typing import Literal
from uuid import UUID

from .bio_memory import HistoryObservation
from .bio_twin import Baseline, ReferenceDifference, reference_difference
from .cross_motion import FEATURES, FeatureRequest, FeatureSeries, extract

WINDOW = 3


@dataclass(frozen=True, slots=True)
class MovementTrend:
    series: FeatureSeries
    reason: str | None
    early_median: float | None = None
    late_median: float | None = None
    signed_change: float | None = None
    absolute_change: float | None = None
    percent_change: float | None = None
    early_iqr: float | None = None
    late_iqr: float | None = None
    slope_per_repetition: float | None = None
    slope_per_second: float | None = None
    direction: Literal["increasing", "decreasing", "stable", "inconsistent"] | None = None
    deviation_pattern: Literal["sustained", "isolated", "none"] | None = None
    percent_reason: str | None = None
    reference: ReferenceDifference | None = None
    confidence: None = None
    trusted_coaching_eligible: Literal[False] = False


def analyze(
    observation: HistoryObservation, request: FeatureRequest, *,
    verified_side_ids: frozenset[UUID] = frozenset(), baseline: Baseline | None = None,
) -> MovementTrend:
    series = extract(observation, request, verified_side_ids=verified_side_ids)
    trend = describe(series)
    if trend.reason or baseline is None:
        return trend

    def measure(item):
        historical = describe(extract(item, request, verified_side_ids=verified_side_ids))
        # Compare the same late-window statistic in each historical session.
        return historical.late_median if historical.reason is None else None
    return replace(trend, reference=reference_difference(baseline, observation, measure))


def describe(series: FeatureSeries) -> MovementTrend:
    if series.reason:
        return MovementTrend(series, series.reason)
    points = series.points
    if series.expected_points is not None and len(points) != series.expected_points:
        return MovementTrend(series, "missing_repetition_metrics")
    if len(points) < 2 * WINDOW:
        return MovementTrend(series, "insufficient_repetitions")
    if any(b.index != a.index + 1 or b.timestamp_ms <= a.timestamp_ms for a, b in zip(points, points[1:])):
        return MovementTrend(series, "discontinuous_repetitions")
    early = [point.value for point in points[:WINDOW]]
    late = [point.value for point in points[-WINDOW:]]
    early_center, late_center = median(early), median(late)
    delta = late_center - early_center
    early_q1, _, early_q3 = quantiles(early, n=4, method="inclusive")
    late_q1, _, late_q3 = quantiles(late, n=4, method="inclusive")
    per_rep = median((b.value-a.value)/(b.index-a.index) for a,b in combinations(points,2))
    per_second = median(1000*(b.value-a.value)/(b.timestamp_ms-a.timestamp_ms) for a,b in combinations(points,2))
    direction = ("stable" if delta == 0 and per_rep == 0 else "increasing" if delta > 0 and per_rep > 0 else
                 "decreasing" if delta < 0 and per_rep < 0 else "inconsistent")
    mad = median(abs(value-early_center) for value in early)
    # With zero MAD, describe departures from the exactly constant center
    # without reporting a standardized deviation.
    departures = [value - early_center for value in late]
    signs = [0 if x == 0 or (mad and .67448975 * abs(x) / mad < 3) else (1 if x > 0 else -1)
             for x in departures]
    sustained = any(a == b and a != 0 for a,b in zip(signs, signs[1:]))
    pattern = "sustained" if sustained else "isolated" if any(signs) else "none"
    definition = FEATURES[series.request.name]
    percent_reason = ("unsuitable_percentage_scale" if not definition.ratio_scale or early_center < 0 else
                      "zero_reference" if early_center == 0 else None)
    return MovementTrend(series, None, early_center, late_center, delta, abs(delta),
                         100 * delta / early_center if percent_reason is None else None,
                         early_q3-early_q1, late_q3-late_q1, per_rep, per_second, direction, pattern, percent_reason)
