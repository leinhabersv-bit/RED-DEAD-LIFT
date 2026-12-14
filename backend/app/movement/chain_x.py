"""Projected joint coordination over an observed PHASE-X interval."""

from bisect import bisect_left
from dataclasses import dataclass
from math import isfinite
from statistics import StatisticsError, correlation, median
from typing import Literal
from uuid import UUID

from .bio_memory import HistoryObservation
from .deadlift_analyzer import HingeSample
from .evidence import Side
from .jump_analyzer import JumpSample
from .lunge_analyzer import LungeSample
from .running_analyzer import GaitSample
from .unified_evidence import TraceSample

type Channel = Literal["hip", "knee", "trunk", "hip_height", "shoulder_height", "foot_clearance"]
MAX_GAP_MS = {"squat": 100, "lunge": 120, "running": 75, "jump": 75, "deadlift": 100}


@dataclass(frozen=True, slots=True)
class PhaseSelection:
    start: str
    end: str
    side: Side
    first: Channel
    second: Channel


@dataclass(frozen=True, slots=True)
class AlignedSample:
    fraction: float
    timestamp_ms: float
    first: float
    second: float
    interpolated: bool


@dataclass(frozen=True, slots=True)
class Coordination:
    reason: str | None
    observation_id: UUID
    selection: PhaseSelection
    index: int
    original_samples: tuple[tuple[int, float, float], ...] = ()
    normalized: tuple[AlignedSample, ...] = ()
    first_change: float | None = None
    second_change: float | None = None
    onset_lag_ms: int | None = None
    peak_lag_ms: int | None = None
    correlation: float | None = None
    confidence: None = None
    trusted_coaching_eligible: Literal[False] = False

    @property
    def units(self) -> tuple[str, str]:
        return tuple("degrees" if key in ("hip", "knee", "trunk") else "image_heights"
                     for key in (self.selection.first, self.selection.second))


def channel_value(sample: TraceSample, channel: Channel, side: Side) -> float | None:
    if isinstance(sample, LungeSample):
        return {"hip": sample.lead_hip_degrees, "knee": sample.lead_knee_degrees,
                "trunk": sample.trunk_inclination_degrees}.get(channel)
    if isinstance(sample, GaitSample):
        return {"hip": sample.hip_included_angle_degrees, "knee": sample.knee_flexion_degrees,
                "trunk": sample.trunk_inclination_degrees, "hip_height": sample.hip_image_y,
                "foot_clearance": sample.foot_clearance_image_heights}.get(channel)
    if isinstance(sample, JumpSample):
        index = 0 if side == "left" else 1
        return {"hip": sample.hip_angle[index], "knee": sample.knee_flexion[index],
                "trunk": sample.trunk_inclination[index]}.get(channel)
    if isinstance(sample, HingeSample):
        return {"hip": sample.hip_angle, "knee": sample.knee_angle, "trunk": sample.trunk_inclination,
                "hip_height": sample.hip[1], "shoulder_height": sample.shoulder[1]}.get(channel)
    return sample.angle_degrees if channel == "knee" else None


def _events(times: list[int], values: list[float], angular: bool) -> tuple[int | None, int | None]:
    displacement = [abs(value - values[0]) for value in values]
    extent = max(displacement)
    floor = 2 if angular else .01
    if extent < floor:
        return None, None
    threshold = max(floor, .1 * extent)
    onset = next((times[i] for i in range(1, len(times) - 1)
                  if min(displacement[i:i + 2]) >= threshold
                  and (values[i] - values[0]) * (values[i + 1] - values[0]) > 0), None)
    peaks = [time for time, value in zip(times, displacement, strict=True) if abs(value - extent) <= 1e-8]
    return onset, peaks[0] if len(peaks) == 1 else None


def coordinate(item: HistoryObservation, selection: PhaseSelection, index: int) -> Coordination:
    def unavailable(reason: str) -> Coordination:
        return Coordination(reason, item.observation_id, selection, index)

    if not item.comparison_eligible:
        return unavailable("observation_not_comparable")
    if selection.side not in ("left", "right") or selection.first == selection.second:
        return unavailable("incompatible_channel_selection")
    movement = item.evidence.capture.movement
    if (item.evidence.conditions.tracking.coverage or 0) < .75:
        return unavailable("insufficient_tracking")
    observation = next((row for row in item.evidence.observations if row.index == index
                        and row.side in (None, selection.side)), None)
    if observation is None:
        return unavailable("side_or_observation_unavailable")

    anchors = {event.phase: event.timestamp_ms for event in observation.phases}
    start, end = anchors.get(selection.start), anchors.get(selection.end)
    if start is None or end is None or end <= start:
        return unavailable("incompatible_phase")
    trace = [sample for sample in observation.trace if start <= sample.timestamp_ms <= end]
    if len(trace) < 4:
        return unavailable("insufficient_samples")
    times = [sample.timestamp_ms for sample in trace]
    if times[0] != start or times[-1] != end:
        return unavailable("phase_boundary_unavailable")
    max_gap = MAX_GAP_MS[movement]
    if any(not 0 < b - a <= max_gap for a, b in zip(times, times[1:])):
        return unavailable("tracking_discontinuity")
    left, right = ([channel_value(sample, channel, selection.side) for sample in trace]
                   for channel in (selection.first, selection.second))
    if any(value is None or not isfinite(value) for value in (*left, *right)):
        return unavailable("metric_unavailable")

    usable = []
    for tenth in range(11):
        fraction = tenth / 10
        time = start + fraction * (end - start)
        position = bisect_left(times, time)
        exact = times[position] == time
        if exact:
            first, second = left[position], right[position]
        else:
            prior = position - 1
            weight = (time - times[prior]) / (times[position] - times[prior])
            first = left[prior] + weight * (left[position] - left[prior])
            second = right[prior] + weight * (right[position] - right[prior])
        usable.append(AlignedSample(fraction, time, first, second, not exact))
    first_onset, first_peak = _events(times, left, selection.first in ("hip", "knee", "trunk"))
    second_onset, second_peak = _events(times, right, selection.second in ("hip", "knee", "trunk"))
    try:
        corr = correlation([row.first for row in usable], [row.second for row in usable])
    except StatisticsError:
        corr = None
    return Coordination(
        None, item.observation_id, selection, index, tuple(zip(times, left, right, strict=True)), tuple(usable),
        left[-1] - left[0], right[-1] - right[0],
        second_onset - first_onset if first_onset is not None and second_onset is not None else None,
        second_peak - first_peak if first_peak is not None and second_peak is not None else None, corr,
    )


def onset_consistency(item: HistoryObservation, selection: PhaseSelection) -> float | None:
    """Within-clip range of onset lags for reasonably similar phase durations."""
    observations = [coordinate(item, selection, index) for index in sorted({row.index for row in item.evidence.observations})]
    valid = [row for row in observations if row.onset_lag_ms is not None]
    durations = [row.original_samples[-1][0] - row.original_samples[0][0] for row in valid]
    if len(valid) < 2 or max(durations) > 1.25 * min(durations):
        return None
    lags = [row.onset_lag_ms for row in valid]
    return max(lags) - min(lags)


def session_onset_lag(item: HistoryObservation, selection: PhaseSelection) -> float | None:
    """Per-session median for reference_difference, retaining one value per session."""
    results = [coordinate(item, selection, index) for index in sorted({row.index for row in item.evidence.observations})]
    lags = [row.onset_lag_ms for row in results if row.onset_lag_ms is not None]
    return median(lags) if lags else None
