"""Offline side-view treadmill gait proxies from synthetic 2D landmarks."""

from collections.abc import Sequence
from dataclasses import dataclass
from math import atan2, degrees
from statistics import fmean
from typing import Literal

from .evidence import (
    AbstainedEvidence, AnalysisConditions, AnalysisEvidence, CaptureBinding, MeasuredEvidence,
    Measurement, PhaseEvent, Side, TrackingEvidence,
)
from .pose_processing import NormalizedFrame, TrackingPolicy, TrackedFrame, TrackedPose, projected_joint_angle, track_side

PROTOCOL = "side_running_v1"
OVERGROUND_PROTOCOL = "side_overground_running_v1"
VERSION = "1.0.0"
SIDES: tuple[Side, Side] = ("left", "right")
ANCHORS = TrackingPolicy(("hip", "ankle", "heel", "foot_index"), 0.75, 75, 3, 0.01,
                         maximum_speed_per_second=6)
MIN_DURATION_MS = 2_400
MIN_CYCLES = 2
NEAR_DECK = 0.014
CLEARANCE = 0.045
DECK_TOLERANCE = 0.035
STATE_DWELL_MS = 40
MIN_DIRECTION = 0.022
MIN_FOOT_TRAVEL = 0.06
MIN_STANCE_MS = 100
MIN_SWING_MS = 150
MIN_CYCLE_MS = 420
MAX_CYCLE_MS = 1_100
MAX_STANCE_SHARE = 0.49
MIN_STEP_MS = 160
MAX_STEP_MS = 550
MIN_CONTACTS_FOR_CADENCE = 5

type Contact = tuple[int, Side]
type GaitState = Literal["stance", "swing"]


@dataclass(frozen=True, slots=True)
class GaitSample:
    timestamp_ms: int
    foot_clearance_image_heights: float
    foot_forward_of_hip_image_heights: float
    hip_image_y: float
    knee_flexion_degrees: float | None
    hip_included_angle_degrees: float | None
    trunk_inclination_degrees: float | None


@dataclass(frozen=True, slots=True)
class GaitCycle:
    side: Side
    number: int
    contact_ms: int
    toe_off_ms: int
    next_contact_ms: int
    trace: tuple[GaitSample, ...]

    @property
    def measurements(self) -> tuple[Measurement, ...]:
        total = self.next_contact_ms - self.contact_ms
        stance = self.toe_off_ms - self.contact_ms
        swing = total - stance
        metrics = [
            Measurement("cycle_duration", total, "milliseconds", "estimated", self.side),
            Measurement("stance_duration", stance, "milliseconds", "estimated", self.side),
            Measurement("swing_duration", swing, "milliseconds", "estimated", self.side),
            Measurement("stance_proportion", 100 * stance / total, "percent", "estimated", self.side),
            Measurement("swing_proportion", 100 * swing / total, "percent", "estimated", self.side),
            Measurement("hip_vertical_excursion", max(row.hip_image_y for row in self.trace)
                        - min(row.hip_image_y for row in self.trace), "image_heights", "estimated", self.side),
        ]
        for name in ("knee_flexion", "hip_included_angle", "trunk_inclination"):
            angles = [value for row in self.trace if (value := getattr(row, f"{name}_degrees")) is not None]
            if len(angles) >= 0.75 * len(self.trace):
                metrics.extend((
                    Measurement(f"{name}_min", min(angles), "degrees", "estimated", self.side),
                    Measurement(f"{name}_max", max(angles), "degrees", "estimated", self.side),
                ))
        return tuple(metrics)


@dataclass(frozen=True, slots=True)
class SideGait:
    side: Side
    tracking: TrackingEvidence
    cycles: tuple[GaitCycle, ...]
    reason: str | None = None


@dataclass(frozen=True, slots=True)
class GaitComparison:
    metric: str
    unit: Literal["milliseconds", "degrees"]
    left_mean: float
    right_mean: float
    signed_difference_percent: float | None
    left_cycle_numbers: tuple[int, ...] = ()
    right_cycle_numbers: tuple[int, ...] = ()


@dataclass(frozen=True, slots=True, kw_only=True)
class MeasuredRunningEvidence(MeasuredEvidence):
    protocol: Literal["side_running_v1"] = PROTOCOL
    left: SideGait
    right: SideGait
    comparisons: tuple[GaitComparison, ...]
    cadence_steps_per_minute: float | None


@dataclass(frozen=True, slots=True, kw_only=True)
class AbstainedRunningEvidence(AbstainedEvidence):
    left_tracking: TrackingEvidence
    right_tracking: TrackingEvidence


@dataclass(frozen=True, slots=True)
class _CycleRun:
    """A continuous run of accepted cycles with its observed segment and facing direction."""

    samples: tuple[GaitSample, ...]
    cycles: tuple[GaitCycle, ...]
    facing: int
    deck_y: float


@dataclass(frozen=True, slots=True)
class _SideResult:
    gait: SideGait
    runs: tuple[_CycleRun, ...]


@dataclass(frozen=True, slots=True)
class _BilateralWindow:
    duration_ms: int
    left_cycles: tuple[GaitCycle, ...]
    right_cycles: tuple[GaitCycle, ...]
    contacts: tuple[Contact, ...]


def _observations(
    segment: Sequence[TrackedFrame], frames: dict[int, NormalizedFrame], side: Side, facing: int, deck_y: float,
) -> tuple[GaitSample, ...]:
    samples = []
    for row in segment:
        hip, ankle, heel, toe = row.points
        frame = frames[row.timestamp_ms]
        knee = frame.point(side, "knee", ANCHORS.minimum_visibility)
        shoulder = frame.point(side, "shoulder", ANCHORS.minimum_visibility)
        knee_angle = projected_joint_angle(hip, knee, ankle) if knee is not None else None
        hip_angle = projected_joint_angle(shoulder, hip, knee) if shoulder is not None and knee is not None else None
        trunk = None
        if shoulder is not None and hip[1] - shoulder[1] >= 0.02:
            trunk = degrees(atan2(abs(shoulder[0] - hip[0]), hip[1] - shoulder[1]))
        samples.append(GaitSample(
            row.timestamp_ms, deck_y - max(heel[1], toe[1]), facing * ((heel[0] + toe[0]) / 2 - hip[0]),
            hip[1], 180 - knee_angle if knee_angle is not None else None, hip_angle, trunk,
        ))
    return tuple(samples)


def _transitions(samples: tuple[GaitSample, ...]) -> list[tuple[GaitState, int]]:
    """Debounce the two clearance bands, retaining each confirmed crossing index."""
    changes: list[tuple[GaitState, int]] = []
    phase: GaitState | None = None
    pending: tuple[GaitState, int] | None = None
    for index, sample in enumerate(samples):
        height = sample.foot_clearance_image_heights
        candidate: GaitState | None = None
        if height <= NEAR_DECK:
            candidate = "stance"
        elif height >= CLEARANCE:
            candidate = "swing"
        if candidate is None or candidate == phase:
            pending = None
        elif pending is None or candidate != pending[0]:
            pending = (candidate, index)
        elif sample.timestamp_ms - samples[pending[1]].timestamp_ms >= STATE_DWELL_MS:
            if phase is not None:  # Initial state has no observed transition.
                changes.append(pending)
            phase = candidate
            pending = None
    return changes


def _segment_cycles(
    samples: tuple[GaitSample, ...], side: Side, facing: int, deck_y: float, prior_count: int,
) -> tuple[list[_CycleRun], bool, bool]:
    transitions = _transitions(samples)
    runs: list[_CycleRun] = []
    current: list[GaitCycle] = []
    walking_like = stationary = False
    for first, middle, last in zip(transitions, transitions[1:], transitions[2:]):
        if (first[0], middle[0], last[0]) != ("stance", "swing", "stance"):
            continue
        start, lift, end = first[1], middle[1], last[1]
        contact, toe_off, subsequent = (samples[i] for i in (start, lift, end))
        stance_ms = toe_off.timestamp_ms - contact.timestamp_ms
        swing_ms = subsequent.timestamp_ms - toe_off.timestamp_ms
        total = stance_ms + swing_ms
        stance_travel = contact.foot_forward_of_hip_image_heights - toe_off.foot_forward_of_hip_image_heights
        swing_travel = subsequent.foot_forward_of_hip_image_heights - toe_off.foot_forward_of_hip_image_heights
        travel_ok = min(stance_travel, swing_travel) >= MIN_FOOT_TRAVEL
        walking_like |= travel_ok and total >= MIN_CYCLE_MS and stance_ms > MAX_STANCE_SHARE * total
        if (travel_ok and MIN_CYCLE_MS <= total <= MAX_CYCLE_MS and stance_ms >= MIN_STANCE_MS
                and swing_ms >= MIN_SWING_MS and stance_ms <= MAX_STANCE_SHARE * total):
            prior_count += 1
            current.append(GaitCycle(side, prior_count, contact.timestamp_ms, toe_off.timestamp_ms,
                                     subsequent.timestamp_ms, samples[start:end + 1]))
        elif current:
            runs.append(_CycleRun(samples, tuple(current), facing, deck_y))
            current = []
    if current:
        runs.append(_CycleRun(samples, tuple(current), facing, deck_y))
    if samples:
        heights = [row.foot_clearance_image_heights for row in samples]
        displacement = [row.foot_forward_of_hip_image_heights for row in samples]
        stationary = max(heights) - min(heights) < CLEARANCE and max(displacement) - min(displacement) < MIN_FOOT_TRAVEL
    return runs, walking_like, stationary


def _analyze_side(track: TrackedPose, frames: dict[int, NormalizedFrame], side: Side) -> _SideResult:
    tracking = track.tracking
    if track.reason in ("insufficient_observable_joints", "insufficient_contiguous_tracking"):
        return _SideResult(SideGait(side, tracking, (), "insufficient_observable_joints"), ())
    if tracking.coverage is None or tracking.coverage < ANCHORS.minimum_coverage:
        return _SideResult(SideGait(side, tracking, (), "excessive_tracking_loss"), ())
    deck_points = sorted(max(row.points[2][1], row.points[3][1]) for segment in track.segments for row in segment)
    deck_y = deck_points[int(0.9 * (len(deck_points) - 1))]
    runs = []
    saw_walking = saw_stationary = saw_ambiguous = False
    cycle_count = 0
    for segment in track.segments:
        if len(segment) < ANCHORS.minimum_segment_frames:
            continue
        directions = {1 if direction > 0 else -1 for row in segment
                      if abs(direction := row.points[3][0] - row.points[2][0]) >= MIN_DIRECTION}
        if len(directions) != 1:
            saw_ambiguous = True
            continue
        facing = directions.pop()
        samples = _observations(segment, frames, side, facing, deck_y)
        if any(sample.foot_clearance_image_heights < -DECK_TOLERANCE for sample in samples):
            saw_ambiguous = True
            continue
        accepted, walking, stationary = _segment_cycles(samples, side, facing, deck_y, cycle_count)
        runs.extend(accepted)
        cycle_count += sum(len(run.cycles) for run in accepted)
        saw_walking |= walking
        saw_stationary |= stationary

    qualified = tuple(run for run in runs if len(run.cycles) >= MIN_CYCLES)
    if qualified:
        return _SideResult(SideGait(side, tracking, tuple(cycle for run in qualified for cycle in run.cycles)), qualified)
    if runs:
        reason = "too_few_complete_cycles"
    elif saw_walking:
        reason = "walking_like_input"
    elif saw_ambiguous:
        reason = "ambiguous_contact_or_toe_off"
    elif saw_stationary:
        reason = "stationary_input"
    else:
        reason = "ambiguous_contact_or_toe_off"
    return _SideResult(SideGait(side, tracking, (), reason), ())


def _paired_cycles(
    left_runs: tuple[_CycleRun, ...], right_runs: tuple[_CycleRun, ...],
) -> _BilateralWindow | None:
    """Return a single comparable continuous window with observed bilateral clearance."""
    best = None
    # Runs are ordered and disjoint within each side. Only test intersecting pairs.
    left_index = right_index = 0
    while left_index < len(left_runs) and right_index < len(right_runs):
        left, right = left_runs[left_index], right_runs[right_index]
        start = max(left.cycles[0].contact_ms, right.cycles[0].contact_ms)
        end = min(left.cycles[-1].next_contact_ms, right.cycles[-1].next_contact_ms)
        if left.cycles[-1].next_contact_ms <= right.cycles[-1].next_contact_ms:
            left_index += 1
        else:
            right_index += 1
        if end <= start or left.facing != right.facing or abs(left.deck_y - right.deck_y) > DECK_TOLERANCE:
            continue
        left_cycles, right_cycles = (
            tuple(cycle for cycle in run.cycles if start <= cycle.contact_ms and cycle.next_contact_ms <= end)
            for run in (left, right)
        )
        if min(len(left_cycles), len(right_cycles)) < MIN_CYCLES:
            continue
        left_air = {row.timestamp_ms for row in left.samples
                    if start <= row.timestamp_ms <= end and row.foot_clearance_image_heights >= CLEARANCE}
        if not any(row.timestamp_ms in left_air and row.foot_clearance_image_heights >= CLEARANCE
                   for row in right.samples):
            continue
        # Keep contacts in the entire common window for cadence, including boundary contacts from partial cycles.
        contacts = tuple(sorted(
            {(stamp, cycle.side) for run in (left, right) for cycle in run.cycles
             for stamp in (cycle.contact_ms, cycle.next_contact_ms) if start <= stamp <= end}
        ))
        if not _alternating_contacts(contacts):
            continue
        if best is None or (end - start) > best.duration_ms:
            best = _BilateralWindow(end - start, left_cycles, right_cycles, contacts)
    return best


def _alternating_contacts(contacts: Sequence[Contact]) -> bool:
    return all(first[1] != second[1] and MIN_STEP_MS <= second[0] - first[0] <= MAX_STEP_MS
               for first, second in zip(contacts, contacts[1:]))


def _cadence(contacts: Sequence[Contact]) -> float | None:
    if len(contacts) < MIN_CONTACTS_FOR_CADENCE or not _alternating_contacts(contacts):
        return None
    return (len(contacts) - 1) * 60_000 / (contacts[-1][0] - contacts[0][0])


def _comparisons(left: tuple[GaitCycle, ...], right: tuple[GaitCycle, ...]) -> tuple[GaitComparison, ...]:
    left_metrics, right_metrics = (
        [{metric.name: metric.value for metric in cycle.measurements} for cycle in cycles]
        for cycles in (left, right)
    )
    result = []
    definitions: tuple[tuple[str, Literal["milliseconds", "degrees"]], ...] = (
        ("cycle_duration", "milliseconds"), ("stance_duration", "milliseconds"),
        ("swing_duration", "milliseconds"), ("knee_flexion_min", "degrees"), ("knee_flexion_max", "degrees"),
    )
    for metric, unit in definitions:
        left_values, right_values = ([row[metric] for row in metrics if metric in row]
                                     for metrics in (left_metrics, right_metrics))
        if min(len(left_values), len(right_values)) < MIN_CYCLES:
            continue
        lmean, rmean = fmean(left_values), fmean(right_values)
        denominator = abs(lmean) + abs(rmean)
        percent = 200 * (lmean - rmean) / denominator if denominator else None
        result.append(GaitComparison(
            metric, unit, lmean, rmean, percent,
            tuple(cycle.number for cycle, row in zip(left, left_metrics, strict=True) if metric in row),
            tuple(cycle.number for cycle, row in zip(right, right_metrics, strict=True) if metric in row),
        ))
    return tuple(result)


def _summary(gait: SideGait, runs: tuple[_CycleRun, ...]) -> tuple[Measurement, ...]:
    if not gait.cycles:
        return ()
    metrics = [Measurement("completed_gait_cycles", len(gait.cycles), "count", "estimated", gait.side)]
    cycle_metrics = [[{metric.name: metric.value for metric in cycle.measurements} for cycle in run.cycles]
                     for run in runs]
    definitions: tuple[tuple[str, Literal["milliseconds", "degrees"]], ...] = (
        ("cycle_duration", "milliseconds"), ("stance_duration", "milliseconds"), ("knee_flexion_max", "degrees"),
    )
    for name, unit in definitions:
        values = ([cycle[name] for cycle in run if name in cycle] for run in cycle_metrics)
        ranges = [max(run) - min(run) for run in values if len(run) >= MIN_CYCLES]
        if ranges:
            metrics.append(Measurement(f"max_within_run_{name}_range", max(ranges), unit, "estimated", gait.side))
    return tuple(metrics)


def _events(cycle: GaitCycle) -> tuple[PhaseEvent, ...]:
    return tuple(PhaseEvent(phase, time, cycle.number, cycle.side, origin="estimated") for phase, time in (
        ("initial_contact", cycle.contact_ms), ("stance", cycle.contact_ms),
        ("toe_off", cycle.toe_off_ms), ("swing", cycle.toe_off_ms),
        ("subsequent_initial_contact", cycle.next_contact_ms), ("completed_cycle", cycle.next_contact_ms),
    ))


class SyntheticRunningAnalyzer:
    def analyze(self, capture: CaptureBinding, batch: Sequence[NormalizedFrame], /) -> AnalysisEvidence:
        tracks = {side: track_side(batch, ANCHORS, side=side) for side in SIDES}
        left_track, right_track = (tracks[side].tracking for side in SIDES)
        left_times, right_times = ({row.timestamp_ms for segment in tracks[side].segments for row in segment}
                                   for side in SIDES)
        shared_times = sorted(left_times & right_times)
        start = batch[0].timestamp_ms if batch else None
        end = batch[-1].timestamp_ms if batch else None
        aspect = batch[0].aspect if batch else None
        bounded_times = [start, *shared_times, end] if start is not None and end is not None else []
        tracking = TrackingEvidence(
            len(batch), len(shared_times), len(shared_times) / len(batch) if batch else None,
            max((b - a for a, b in zip(bounded_times, bounded_times[1:])), default=None) if len(batch) > 1 else None,
        )
        conditions = AnalysisConditions(VERSION, "synthetic_landmarks_v1", None, "synthetic_fixture",
                                        start, end, tracking, aspect)

        def abstain(reason: str) -> AbstainedRunningEvidence:
            return AbstainedRunningEvidence(conditions, reason, left_tracking=left_track, right_tracking=right_track)

        if capture.movement != "running" or capture.protocol != PROTOCOL or capture.data_mode != "synthetic":
            return abstain("unsupported_protocol")
        if capture.view != "side":
            return abstain("incompatible_view")
        if start is None or end is None or end - start < MIN_DURATION_MS:
            return abstain("insufficient_capture_duration")
        if any(b.timestamp_ms - a.timestamp_ms > ANCHORS.maximum_gap_ms for a, b in zip(batch, batch[1:])):
            return abstain("timestamp_discontinuity")
        if any(track.reason == "unstable_aspect" for track in tracks.values()):
            return abstain("unstable_aspect")

        frames = {frame.timestamp_ms: frame for frame in batch}
        left, right = (_analyze_side(tracks[side], frames, side) for side in SIDES)
        if not left.gait.cycles and not right.gait.cycles:
            reasons = (left.gait.reason, right.gait.reason)
            return abstain(next((reason for reason in (
                "walking_like_input", "too_few_complete_cycles", "excessive_tracking_loss",
                "ambiguous_contact_or_toe_off", "stationary_input",
            ) if reason in reasons), "insufficient_observable_joints"))

        paired = _paired_cycles(left.runs, right.runs)
        comparisons = ()
        cadence = None
        if paired is not None:
            comparisons = _comparisons(paired.left_cycles, paired.right_cycles)
            cadence = _cadence(paired.contacts)
        metrics = _summary(left.gait, left.runs) + _summary(right.gait, right.runs)
        if cadence is not None:
            metrics += (Measurement("cadence", cadence, "steps_per_minute", "estimated"),)
        phases = sorted((event for gait in (left.gait, right.gait) for cycle in gait.cycles for event in _events(cycle)),
                        key=lambda event: event.timestamp_ms)
        return MeasuredRunningEvidence(conditions, metrics, tuple(phases), left=left.gait, right=right.gait,
                                       comparisons=comparisons, cadence_steps_per_minute=cadence)
