"""Synthetic bilateral comparisons using analyzer-qualified alignment."""

from dataclasses import dataclass
from statistics import fmean, pstdev
from typing import Literal
from uuid import UUID

from .bio_memory import HistoryObservation
from .lunge_analyzer import MeasuredLungeEvidence
from .measurement_registry import MEASUREMENTS
from .running_analyzer import MeasuredRunningEvidence


@dataclass(frozen=True, slots=True)
class BilateralPair:
    left_index: int
    right_index: int
    timestamp_ms: int
    left: float
    right: float


@dataclass(frozen=True, slots=True)
class BilateralResult:
    reason: str | None
    observation_id: UUID
    metric: str
    unit: str | None = None
    left: float | None = None
    right: float | None = None
    signed_difference: float | None = None
    absolute_difference: float | None = None
    signed_percent: float | None = None
    absolute_percent: float | None = None
    percent_reason: str | None = None
    pairs: int = 0
    difference_sd: float | None = None
    confidence: None = None
    trusted_coaching_eligible: Literal[False] = False
    aligned_pairs: tuple[BilateralPair, ...] = ()

    @property
    def eligible(self) -> bool:
        return self.reason is None


def compare_bilateral(item: HistoryObservation, metric: str, *, verified_side_ids: frozenset[UUID]) -> BilateralResult:
    def reject(reason: str) -> BilateralResult:
        return BilateralResult(reason, item.observation_id, metric)

    if item.observation_id not in verified_side_ids:
        return reject("ambiguous_side_identity")
    if not item.comparison_eligible:
        return reject("observation_not_comparable")
    evidence = item.evidence
    native = evidence.native
    if evidence.capture.movement not in ("lunge", "running"):
        return reject("bilateral_protocol_unavailable")
    definition = MEASUREMENTS.get((evidence.capture.protocol, metric))
    if definition is None:
        return reject("metric_unavailable")
    if not evidence.conditions or (evidence.conditions.tracking.coverage or 0) < .75:
        return reject("insufficient_tracking")

    def values(side, indices):
        rows = {}
        for observation in evidence.observations:
            if observation.side == side and observation.index in indices:
                reading = next((m for m in observation.measurements if m.name == metric and m.side == side), None)
                if reading is not None and reading.unit == definition.unit:
                    rows[observation.index] = (reading.value, observation.phases[0].timestamp_ms,
                                               observation.phases[-1].timestamp_ms)
        return rows

    pairs = []
    if isinstance(native, MeasuredLungeEvidence) and metric == "lead_knee_min":
        left = values("left", {p.left_repetition for p in native.comparisons})
        right = values("right", {p.right_repetition for p in native.comparisons})
        used_left, used_right = set(), set()
        for pair in native.comparisons:
            a, b = pair.left_repetition, pair.right_repetition
            if a in left and b in right and a not in used_left and b not in used_right:
                pairs.append(BilateralPair(a, b, max(left[a][1], right[b][1]), left[a][0], right[b][0]))
                used_left.add(a)
                used_right.add(b)
    elif isinstance(native, MeasuredRunningEvidence):
        if min(native.left.tracking.coverage or 0, native.right.tracking.coverage or 0) < .75:
            return reject("insufficient_tracking")
        window = next((row for row in native.comparisons if row.metric == metric), None)
        if window is not None and window.unit == definition.unit:
            left = values("left", window.left_cycle_numbers)
            right = values("right", window.right_cycle_numbers)
            available = list(right.items())
            for left_index, (value, start, end) in left.items():
                match = next((i for i, (_, (_, a, b)) in enumerate(available) if max(a, start) < min(b, end)), None)
                if match is not None:
                    right_index, (other_value, other_start, _) = available.pop(match)
                    pairs.append(BilateralPair(left_index, right_index, max(start, other_start), value, other_value))
    else:
        return reject("metric_unavailable")
    minimum = 2 if evidence.capture.movement == "running" else 1
    if len(pairs) < minimum:
        return reject("insufficient_aligned_pairs")
    left_mean, right_mean = map(fmean, zip(*((pair.left, pair.right) for pair in pairs), strict=True))
    delta = left_mean - right_mean
    ratio_scale = definition.unit == "milliseconds" and min(left_mean, right_mean) >= 0
    reason = "unsuitable_percentage_scale" if not ratio_scale else "zero_denominator" if left_mean + right_mean == 0 else None
    percent = 200 * delta / (left_mean + right_mean) if reason is None else None
    return BilateralResult(None, item.observation_id, metric, definition.unit, left_mean, right_mean, delta,
                           abs(delta), percent, abs(percent) if percent is not None else None, reason, len(pairs),
                           pstdev(pair.left - pair.right for pair in pairs) if len(pairs) > 1 else None,
                           aligned_pairs=tuple(pairs))
