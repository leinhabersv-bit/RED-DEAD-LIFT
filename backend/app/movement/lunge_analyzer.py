"""Deterministic projected evidence for a synthetic, unloaded forward lunge."""

from collections.abc import Sequence
from dataclasses import dataclass, field
from math import atan2, degrees, hypot
from typing import Literal

from .evidence import (
    AbstainedEvidence, AnalysisConditions, AnalysisEvidence, CaptureBinding,
    MeasuredEvidence, Measurement, PhaseEvent, Side, TrackingEvidence,
)
from .pose_processing import NormalizedFrame, Point, TrackingPolicy, projected_joint_angle, track_side

PROTOCOL = "side_unloaded_lunge_v1"
ANALYSIS_VERSION = "1.0.0"
SIDES: tuple[Side, Side] = ("left", "right")
ANCHORS = TrackingPolicy(("hip", "ankle", "heel", "foot_index"), 0.75, 120, 3, 0.01,
                         maximum_speed_per_second=4)
HALF_STANCE_WIDTH = 0.04
SETUP_DRIFT = 0.025
STEP_START = 0.06
STEP_PLANTED = 0.14
REAR_DRIFT = 0.05
FLOOR_BAND = 0.035
RETURN_BAND = 0.05
STANDING_KNEE = 155
DESCENT_KNEE = 145
BOTTOM_KNEE = 115
ASCENT_KNEE = 127
SETUP_DWELL_MS = 120
STEP_DWELL_MS = 80
DESCENT_MIN_MS = 120
BOTTOM_DWELL_MS = 80
ASCENT_DWELL_MS = 60
RETURN_DWELL_MS = 100
MIN_CAPTURE_MS = 1_000
MAX_REPETITION_MS = 6_000

Phase = Literal["setup", "forward_step", "descent", "bottom", "ascent", "recovery", "completed"]


@dataclass(frozen=True, slots=True)
class LungeSample:
    timestamp_ms: int
    lead_knee_degrees: float
    rear_knee_degrees: float | None
    lead_hip_degrees: float
    trunk_inclination_degrees: float
    forward_displacement: float  # Image-height units, with the observed facing direction as positive.


@dataclass(frozen=True, slots=True)
class LungeRepetition:
    lead: Side
    facing: Literal[-1, 1]
    anchors: tuple[PhaseEvent, ...]
    trace: tuple[LungeSample, ...]
    measurements: tuple[Measurement, ...]
    setup_leg_span: float


@dataclass(frozen=True, slots=True)
class LungeComparison:
    left_repetition: int
    right_repetition: int
    left_minus_right_knee_min_degrees: float


@dataclass(frozen=True, slots=True)
class MeasuredLungeEvidence(MeasuredEvidence):
    protocol: Literal["side_unloaded_lunge_v1"] = PROTOCOL
    repetitions: tuple[LungeRepetition, ...] = ()
    comparisons: tuple[LungeComparison, ...] = ()


@dataclass(frozen=True, slots=True)
class _Leg:
    hip: Point
    ankle: Point
    knee: Point | None
    shoulder: Point | None
    foot_direction: float


@dataclass(frozen=True, slots=True)
class _Frame:
    time: int
    left: _Leg
    right: _Leg

    def leg(self, side: Side) -> _Leg:
        return self.left if side == "left" else self.right

    @property
    def facing(self) -> Literal[-1, 1] | None:
        directions = (self.left.foot_direction, self.right.foot_direction)
        if min(directions) >= 0.025:
            return 1
        if max(directions) <= -0.025:
            return -1
        return None


def _other(side: Side) -> Side:
    return "right" if side == "left" else "left"


def _knee(leg: _Leg) -> float | None:
    return projected_joint_angle(leg.hip, leg.knee, leg.ankle) if leg.knee else None


def _sample(frame: _Frame, lead: Side, displacement: float) -> LungeSample | None:
    leg = frame.leg(lead)
    knee = _knee(leg)
    if knee is None or leg.knee is None or leg.shoulder is None:
        return None
    hip_angle = projected_joint_angle(leg.shoulder, leg.hip, leg.knee)
    dx = leg.shoulder[0] - leg.hip[0]
    dy = leg.hip[1] - leg.shoulder[1]
    if hip_angle is None or dy <= 0 or hypot(dx, dy) < 0.025:
        return None
    return LungeSample(frame.time, knee, _knee(frame.leg(_other(lead))), hip_angle,
                       degrees(atan2(abs(dx), dy)), displacement)


def _near_start(current: _Leg, original: _Leg, horizontal: float) -> bool:
    return (abs(current.ankle[0] - original.ankle[0]) <= horizontal
            and abs(current.ankle[1] - original.ankle[1]) <= FLOOR_BAND)


def _displacement(frame: _Frame, setup: _Frame, lead: Side, facing: int) -> float:
    return facing * (frame.leg(lead).ankle[0] - setup.leg(lead).ankle[0])


@dataclass(slots=True)
class _Cycle:
    setup: _Frame
    lead: Side
    facing: Literal[-1, 1]
    phases: list[tuple[Phase, int]]
    trace: list[LungeSample] = field(default_factory=list)
    dwell_start: int | None = None
    plant_origin: float | None = None
    planted: bool = False
    bottom_held: bool = False
    peak_step: float = 0

    def holds(self, active: bool, time: int, minimum_ms: int) -> bool:
        if not active:
            self.dwell_start = None
            return False
        if self.dwell_start is None:
            self.dwell_start = time
        return time - self.dwell_start >= minimum_ms

    def advance(self, phase: Phase, time: int) -> None:
        self.phases.append((phase, time))
        self.dwell_start = None

    def update(self, frame: _Frame) -> str | None:
        leg = frame.leg(self.lead)
        rear = _other(self.lead)
        distance = _displacement(frame, self.setup, self.lead, self.facing)
        sample = _sample(frame, self.lead, distance)
        if sample is None:
            return "insufficient_observable_joints"
        if frame.facing not in (None, self.facing) or self.facing * leg.foot_direction < 0.025:
            return "ambiguous_lead_leg"
        if not _near_start(frame.leg(rear), self.setup.leg(rear), REAR_DRIFT):
            return "ambiguous_lead_leg"
        self.trace.append(sample)
        self.peak_step = max(self.peak_step, distance)
        time = frame.time
        if time - self.phases[1][1] > MAX_REPETITION_MS:
            return "unreliable_phase_transitions"
        angle = sample.lead_knee_degrees
        phase, started = self.phases[-1]
        on_floor = abs(leg.ankle[1] - self.setup.leg(self.lead).ankle[1]) <= FLOOR_BAND
        in_split_stance = (on_floor and self.plant_origin is not None
                           and abs(distance - self.plant_origin) <= SETUP_DRIFT)
        if phase == "forward_step":
            if self.planted and not in_split_stance:
                return "unreliable_phase_transitions"
            if not self.planted:
                if distance < STEP_PLANTED or not on_floor:
                    self.plant_origin = None
                    self.dwell_start = None
                elif self.plant_origin is None or not in_split_stance:
                    self.plant_origin = distance
                    self.dwell_start = time
                else:
                    self.planted = self.holds(True, time, STEP_DWELL_MS)
                if self.planted:
                    self.dwell_start = None
                elif distance <= SETUP_DRIFT and time - started >= STEP_DWELL_MS:
                    return "unreliable_phase_transitions"
            if self.planted and self.holds(angle <= DESCENT_KNEE, time, 40):
                self.advance("descent", time)
        elif phase == "descent":
            if not in_split_stance or angle >= STANDING_KNEE:
                return "unreliable_phase_transitions"
            if angle <= BOTTOM_KNEE and time - started >= DESCENT_MIN_MS:
                self.advance("bottom", time)
        elif phase == "bottom":
            if not in_split_stance:
                return "unreliable_phase_transitions"
            if not self.bottom_held:
                self.bottom_held = self.holds(angle <= BOTTOM_KNEE + 5, time, BOTTOM_DWELL_MS)
                if self.bottom_held:
                    self.dwell_start = None
                elif angle >= ASCENT_KNEE:
                    return "unreliable_phase_transitions"
            elif self.holds(angle >= ASCENT_KNEE, time, ASCENT_DWELL_MS):
                self.advance("ascent", time)
        elif phase == "ascent":
            if angle <= BOTTOM_KNEE:
                return "unreliable_phase_transitions"
            if angle >= DESCENT_KNEE and distance <= self.peak_step - STEP_START:
                self.advance("recovery", time)
        elif phase == "recovery":
            if angle <= BOTTOM_KNEE or distance > self.peak_step - SETUP_DRIFT:
                return "unreliable_phase_transitions"
            returned = (
                angle >= STANDING_KNEE
                and all(_near_start(frame.leg(side), self.setup.leg(side), RETURN_BAND) for side in SIDES)
                and abs(leg.hip[1] - self.setup.leg(self.lead).hip[1]) <= 0.06
            )
            if self.holds(returned, time, RETURN_DWELL_MS):
                self.advance("completed", time)
        return None

    def repetition(self, index: int) -> LungeRepetition:
        events = tuple(PhaseEvent(phase, time, index, self.lead) for phase, time in self.phases)
        trace = tuple(self.trace)
        measures = []
        rear = _other(self.lead)
        for name, side, values in (
            ("lead_knee", self.lead, [point.lead_knee_degrees for point in trace]),
            ("rear_knee", rear, [point.rear_knee_degrees for point in trace if point.rear_knee_degrees is not None]),
            ("lead_hip", self.lead, [point.lead_hip_degrees for point in trace]),
            ("trunk_inclination", self.lead, [point.trunk_inclination_degrees for point in trace]),
        ):
            if values:
                measures.extend((
                    Measurement(f"{name}_min", min(values), "degrees", "estimated", side),
                    Measurement(f"{name}_max", max(values), "degrees", "estimated", side),
                ))
        measures.append(Measurement("step_displacement", self.peak_step, "image_heights", "estimated", self.lead))
        for first, second in zip(events[1:], events[2:]):
            measures.append(Measurement(f"{first.phase}_duration", second.timestamp_ms - first.timestamp_ms,
                                        "milliseconds", "estimated", self.lead))
        measures.append(Measurement("repetition_duration", events[-1].timestamp_ms - events[1].timestamp_ms,
                                    "milliseconds", "estimated", self.lead))
        leg = self.setup.leg(self.lead)
        span = hypot(leg.ankle[0] - leg.hip[0], leg.ankle[1] - leg.hip[1])
        return LungeRepetition(self.lead, self.facing, events, trace, tuple(measures), span)


def _cycles(segment: Sequence[_Frame], repetitions: list[LungeRepetition]) -> str:
    setup = None
    ready = False
    cycle = None
    reason = "no_lunge_detected"
    for frame in segment:
        if cycle is not None:
            failure = cycle.update(frame)
            if failure or cycle.phases[-1][0] == "completed":
                if failure:
                    reason = failure
                else:
                    repetitions.append(cycle.repetition(len(repetitions) + 1))
                cycle = setup = None
                ready = False
            continue

        if ready and setup is not None and setup.facing is not None:
            if frame.facing not in (None, setup.facing):
                reason = "ambiguous_lead_leg"
                setup = None
                ready = False
                continue
            moves = {side: _displacement(frame, setup, side, setup.facing) for side in SIDES}
            leads = [side for side in SIDES if moves[side] >= STEP_START]
            if leads:
                lead = leads[0]
                if len(leads) != 1 or not _near_start(frame.leg(_other(lead)), setup.leg(_other(lead)), REAR_DRIFT):
                    reason = "ambiguous_lead_leg"
                    setup = None
                    ready = False
                    continue
                cycle = _Cycle(setup, lead, setup.facing, [("setup", setup.time), ("forward_step", frame.time)])
                failure = cycle.update(frame)
                if failure:
                    reason = failure
                    cycle = setup = None
                    ready = False
            elif any(displacement <= -STEP_START for displacement in moves.values()):
                reason = "ambiguous_lead_leg"
                setup = None
                ready = False
            continue

        knees = [angle for side in SIDES if (angle := _knee(frame.leg(side))) is not None]
        standing = (
            frame.facing is not None and bool(knees) and min(knees) >= STANDING_KNEE
            and abs(frame.left.ankle[0] - frame.right.ankle[0]) <= 2 * HALF_STANCE_WIDTH
            and abs(frame.left.ankle[1] - frame.right.ankle[1]) <= FLOOR_BAND
        )
        if not standing:
            setup = None
        elif setup is None or frame.facing != setup.facing or any(
            not _near_start(frame.leg(side), setup.leg(side), SETUP_DRIFT) for side in SIDES
        ):
            setup = frame
        else:
            ready = frame.time - setup.time >= SETUP_DWELL_MS
    if cycle is not None:
        if cycle.phases[-1][0] in ("ascent", "recovery"):
            return "incomplete_recovery"
        return "incomplete_descent" if not cycle.bottom_held else "unreliable_phase_transitions"
    return reason


def _observed_frames(batch: Sequence[NormalizedFrame]) -> tuple[list[list[_Frame]], TrackingEvidence]:
    tracks = {
        side: {sample.timestamp_ms: (segment_id, sample.points)
               for segment_id, segment in enumerate(track_side(batch, ANCHORS, side=side).segments)
               for sample in segment}
        for side in SIDES
    }
    segments: list[list[_Frame]] = []
    previous = None
    observed = [batch[0].timestamp_ms] if batch else []
    for frame in batch:
        left, right = (tracks[side].get(frame.timestamp_ms) for side in SIDES)
        if left is None or right is None:
            previous = None
            continue
        labels = (left[0], right[0])
        legs = []
        for side, (_, (hip, ankle, heel, toe)) in zip(SIDES, (left, right), strict=True):
            legs.append(_Leg(hip, ankle, frame.point(side, "knee", ANCHORS.minimum_visibility),
                             frame.point(side, "shoulder", ANCHORS.minimum_visibility), toe[0] - heel[0]))
        if labels != previous:
            segments.append([])
        segments[-1].append(_Frame(frame.timestamp_ms, legs[0], legs[1]))
        previous = labels
        observed.append(frame.timestamp_ms)
    if batch:
        observed.append(batch[-1].timestamp_ms)
    count = sum(map(len, segments))
    gap = max((b - a for a, b in zip(observed, observed[1:])), default=None) if len(batch) > 1 else None
    return segments, TrackingEvidence(len(batch), count, count / len(batch) if batch else None, gap)


def _measurements(repetitions: Sequence[LungeRepetition]) -> tuple[tuple[Measurement, ...], tuple[LungeComparison, ...]]:
    measurements = [Measurement("completed_repetitions", len(repetitions), "count", "estimated")]
    comparisons = []
    previous_by_side: dict[Side, tuple[int, LungeRepetition, dict[str, float]]] = {}
    for index, repetition in enumerate(repetitions, 1):
        metrics = {entry.name: entry.value for entry in repetition.measurements}
        for side in SIDES:
            prior = previous_by_side.get(side)
            if prior is None:
                continue
            prior_index, prior_rep, prior_metrics = prior
            step = metrics["step_displacement"]
            duration = metrics["repetition_duration"]
            span = repetition.setup_leg_span
            prior_span = prior_rep.setup_leg_span
            if (prior_rep.facing != repetition.facing or abs(span - prior_span) > 0.15 * max(span, prior_span)
                or abs(step - prior_metrics["step_displacement"]) > 0.15 * max(step, prior_metrics["step_displacement"])
                or abs(duration - prior_metrics["repetition_duration"]) > 0.25 * max(duration, prior_metrics["repetition_duration"])):
                continue
            delta = metrics["lead_knee_min"] - prior_metrics["lead_knee_min"]
            if side == repetition.lead:
                measurements.extend((
                    Measurement("repeated_lead_knee_min_change", delta, "degrees", "estimated", side),
                    Measurement("repeated_duration_change", duration - prior_metrics["repetition_duration"],
                                "milliseconds", "estimated", side),
                ))
            elif side == "left":
                comparisons.append(LungeComparison(prior_index, index, -delta))
            else:
                comparisons.append(LungeComparison(index, prior_index, delta))
        previous_by_side[repetition.lead] = (index, repetition, metrics)
    return tuple(measurements), tuple(comparisons)


class SyntheticLungeAnalyzer:
    def analyze(self, capture: CaptureBinding, batch: Sequence[NormalizedFrame], /) -> AnalysisEvidence:
        segments, tracking = _observed_frames(batch)
        start = batch[0].timestamp_ms if batch else None
        end = batch[-1].timestamp_ms if batch else None
        aspect = batch[0].aspect if batch else None
        conditions = AnalysisConditions(
            ANALYSIS_VERSION, "synthetic_landmarks_v1", None, "synthetic_fixture",
            start, end, tracking, aspect,
        )
        if capture.movement != "lunge" or capture.protocol != PROTOCOL or capture.data_mode != "synthetic":
            return AbstainedEvidence(conditions, "unsupported_protocol")
        if capture.view != "side":
            return AbstainedEvidence(conditions, "incompatible_view")
        if start is None or end is None or end - start < MIN_CAPTURE_MS:
            return AbstainedEvidence(conditions, "insufficient_capture_duration")
        if any(b.timestamp_ms - a.timestamp_ms > ANCHORS.maximum_gap_ms for a, b in zip(batch, batch[1:])):
            return AbstainedEvidence(conditions, "timestamp_discontinuity")
        if aspect is not None and any(abs(frame.aspect / aspect - 1) > ANCHORS.maximum_aspect_change for frame in batch):
            return AbstainedEvidence(conditions, "unstable_aspect")
        if not segments:
            return AbstainedEvidence(conditions, "insufficient_observable_joints")
        if (tracking.usable_frames < ANCHORS.minimum_coverage * len(batch)
                or (tracking.longest_gap_ms is not None and tracking.longest_gap_ms > ANCHORS.maximum_gap_ms)):
            return AbstainedEvidence(conditions, "excessive_tracking_loss")
        if all(frame.facing is None for segment in segments for frame in segment):
            return AbstainedEvidence(conditions, "ambiguous_lead_leg")

        repetitions: list[LungeRepetition] = []
        reasons = [_cycles(segment, repetitions) for segment in segments]
        if not repetitions:
            reason = next((reason for reason in reasons if reason != "no_lunge_detected"), "no_lunge_detected")
            if reason == "no_lunge_detected" and not any(
                _sample(frame, side, 0) is not None for segment in segments for frame in segment for side in SIDES
            ):
                reason = "insufficient_observable_joints"
            return AbstainedEvidence(conditions, reason)
        measurements, comparisons = _measurements(repetitions)
        return MeasuredLungeEvidence(
            conditions, measurements, tuple(event for rep in repetitions for event in rep.anchors),
            repetitions=tuple(repetitions), comparisons=comparisons,
        )
