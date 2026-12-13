"""Synthetic side-view two-foot countermovement jump analysis."""

from collections.abc import Sequence
from dataclasses import dataclass, field
from math import atan2, degrees

from .evidence import (
    AbstainedEvidence, AnalysisConditions, AnalysisEvidence, CaptureBinding, MeasuredEvidence,
    Measurement, PhaseEvent, TrackingEvidence,
)
from .pose_processing import NormalizedFrame, Point, TrackingPolicy, projected_joint_angle, track_side

PROTOCOL = "side_jump_v1"
SIDES = ("left", "right")
POLICY = TrackingPolicy(("hip", "ankle", "heel", "foot_index"), 0.8, 75, 3, 0.01,
                        maximum_speed_per_second=5)
MIN_CAPTURE_MS = 1_000
SETUP_MS = 120
PREP_MS = 80
CONTACT_DWELL_MS = 40
STABLE_MS = 140
NEAR_DECK = 0.018
CLEARANCE = 0.045
TRAVEL_LIMIT = 0.08
STABLE_BAND = 0.018


@dataclass(frozen=True, slots=True)
class JumpSample:
    timestamp_ms: int
    hip_center: Point
    feet: tuple[Point, Point]
    knee_flexion: tuple[float | None, float | None]
    hip_angle: tuple[float | None, float | None]
    trunk_inclination: tuple[float | None, float | None]


@dataclass(frozen=True, slots=True)
class JumpRepetition:
    phases: tuple[PhaseEvent, ...]
    trace: tuple[JumpSample, ...]
    measurements: tuple[Measurement, ...]


@dataclass(frozen=True, slots=True, kw_only=True)
class MeasuredJumpEvidence(MeasuredEvidence):
    protocol: str = PROTOCOL
    repetitions: tuple[JumpRepetition, ...]


def _sample(frame: NormalizedFrame) -> JumpSample | None:
    hips, feet, knees, angles, trunks = [], [], [], [], []
    for side in SIDES:
        hip, ankle, heel, toe, knee, shoulder = (
            frame.point(side, joint, POLICY.minimum_visibility)
            for joint in ("hip", "ankle", "heel", "foot_index", "knee", "shoulder")
        )
        if hip is None or ankle is None or heel is None or toe is None:
            return None
        hips.append(hip)
        feet.append((ankle[0], max(heel[1], toe[1])))
        bend = projected_joint_angle(hip, knee, ankle) if knee is not None else None
        knees.append(180 - bend if bend is not None else None)
        angles.append(projected_joint_angle(shoulder, hip, knee) if shoulder and knee else None)
        trunks.append(degrees(atan2(abs(shoulder[0] - hip[0]), hip[1] - shoulder[1]))
                      if shoulder and hip[1] - shoulder[1] >= 0.02 else None)
    return JumpSample(frame.timestamp_ms, ((hips[0][0] + hips[1][0]) / 2, (hips[0][1] + hips[1][1]) / 2),
                      tuple(feet), tuple(knees), tuple(angles), tuple(trunks))


def _near(point: Point, reference: Point, tolerance: float) -> bool:
    return max(abs(point[0] - reference[0]), abs(point[1] - reference[1])) <= tolerance


@dataclass(slots=True)
class _Attempt:
    setup: JumpSample
    anchors: list[tuple[str, int]]
    low_hip: float
    trace: list[JumpSample] = field(default_factory=list)
    pending: int | None = None
    split_since: int | None = None
    settle_reference: Point | None = None

    def hold(self, condition: bool, time: int, duration: int) -> int | None:
        if not condition:
            self.pending = None
        elif self.pending is None:
            self.pending = time
        elif time - self.pending >= duration:
            return self.pending
        return None

    def advance(self, phase: str, time: int) -> None:
        self.anchors.append((phase, time))
        self.pending = None

    def update(self, sample: JumpSample) -> str | None:
        time = sample.timestamp_ms
        phase, started = self.anchors[-1]
        clearance = tuple(b[1] - a[1] for a, b in zip(sample.feet, self.setup.feet, strict=True))
        grounded = all(abs(height) <= NEAR_DECK for height in clearance)
        air = all(height >= CLEARANCE for height in clearance)
        hip_y = sample.hip_center[1]
        self.trace.append(sample)
        if any(height < -0.035 for height in clearance):
            return "ambiguous_landing" if phase in ("flight", "landing_absorption", "stabilization") else "unstable_capture"
        if (abs(sample.hip_center[0] - self.setup.hip_center[0]) > TRAVEL_LIMIT
                or any(abs(a[0] - b[0]) > TRAVEL_LIMIT for a, b in zip(sample.feet, self.setup.feet, strict=True))):
            return "stepping_or_horizontal_travel"
        split = max(clearance) >= CLEARANCE and min(clearance) <= NEAR_DECK
        if split:
            if self.split_since is None:
                self.split_since = time
            elif time - self.split_since >= 60:
                return "ambiguous_landing" if phase == "flight" else "ambiguous_takeoff"
        else:
            self.split_since = None

        if phase == "preparation":
            self.low_hip = max(self.low_hip, hip_y)
            if air:
                return "ambiguous_takeoff"
            if time - started >= PREP_MS and self.low_hip - hip_y >= 0.025 and grounded:
                self.advance("propulsion", time)
            elif time - started > 1_500:
                return "incomplete_takeoff"
        elif phase == "propulsion":
            rising = self.setup.hip_center[1] - hip_y >= 0.025
            takeoff = self.hold(air and rising and time - started >= 40, time, CONTACT_DWELL_MS)
            if takeoff is not None:
                self.advance("takeoff", takeoff)
                self.advance("flight", takeoff)
            elif time - started > 800:
                return "incomplete_takeoff"
        elif phase == "flight":
            landing = self.hold(grounded, time, CONTACT_DWELL_MS)
            if landing is not None:
                if landing - started < 100:
                    return "ambiguous_landing"
                self.advance("landing", landing)
                self.advance("landing_absorption", landing)
                self.low_hip = max(row.hip_center[1] for row in self.trace if row.timestamp_ms >= landing)
            elif time - started > 900:
                return "ambiguous_landing"
        elif phase in ("landing_absorption", "stabilization"):
            if not grounded:
                return "ambiguous_landing"
            self.low_hip = max(self.low_hip, hip_y)
            if phase == "landing_absorption":
                if time - started >= 80 and self.low_hip - hip_y >= 0.02:
                    self.advance("stabilization", time)
                elif time - started > 850:
                    return "incomplete_stabilization"
            else:
                if self.settle_reference is None or not _near(sample.hip_center, self.settle_reference, STABLE_BAND):
                    self.settle_reference = sample.hip_center
                    self.pending = None
                if self.hold(abs(hip_y - self.setup.hip_center[1]) <= 0.05, time, STABLE_MS) is not None:
                    self.advance("completed", time)
                elif time - started > 900:
                    return "incomplete_stabilization"
        return None

    def finish(self, index: int) -> JumpRepetition:
        times = dict(self.anchors)
        landing = next(row for row in self.trace if row.timestamp_ms == times["landing"])
        absorption = tuple(row for row in self.trace if times["landing"] <= row.timestamp_ms <= times["stabilization"])
        preparation = tuple(row for row in self.trace if row.timestamp_ms <= times["propulsion"])
        flight = tuple(row for row in self.trace if times["takeoff"] <= row.timestamp_ms < times["landing"])
        metrics = [
            Measurement("flight_duration", times["landing"] - times["takeoff"], "milliseconds", "estimated"),
            Measurement("vertical_hip_displacement", self.setup.hip_center[1] - min(row.hip_center[1] for row in flight),
                        "image_heights", "estimated"),
            Measurement("landing_absorption_duration", times["stabilization"] - times["landing"], "milliseconds", "estimated"),
            Measurement("stabilization_duration", times["completed"] - times["stabilization"], "milliseconds", "estimated"),
            Measurement("repetition_duration", times["completed"] - times["preparation"], "milliseconds", "estimated"),
            Measurement("post_landing_hip_horizontal_excursion",
                        max(abs(row.hip_center[0] - landing.hip_center[0]) for row in self.trace
                            if row.timestamp_ms >= times["landing"]), "image_heights", "estimated"),
        ]
        for i, side in enumerate(SIDES):
            for name, rows, field_name in (
                ("preparation_knee_flexion_max", preparation, "knee_flexion"),
                ("landing_knee_flexion_max", absorption, "knee_flexion"),
                ("landing_hip_angle_max", absorption, "hip_angle"),
                ("landing_trunk_inclination_max", absorption, "trunk_inclination"),
            ):
                values = [value for row in rows if (value := getattr(row, field_name)[i]) is not None]
                if values and len(values) >= 0.8 * len(rows):
                    metrics.append(Measurement(name, max(values), "degrees", "estimated", side))
            if (bend := landing.knee_flexion[i]) is not None:
                metrics.append(Measurement("knee_flexion_at_landing", bend, "degrees", "estimated", side))
                maximum = next((m.value for m in metrics if m.name == "landing_knee_flexion_max" and m.side == side), None)
                if maximum is not None:
                    metrics.append(Measurement("landing_knee_flexion_change", maximum - bend, "degrees", "estimated", side))
        phases = tuple(PhaseEvent(name, time, index, origin="estimated") for name, time in self.anchors)
        return JumpRepetition(phases, tuple(self.trace), tuple(metrics))


def _scan(samples: Sequence[JumpSample], repetitions: list[JumpRepetition]) -> str:
    setup = None
    ready = False
    attempt = None
    reason = "no_jump_detected"
    for sample in samples:
        time = sample.timestamp_ms
        if attempt is not None:
            failure = attempt.update(sample)
            if failure or attempt.anchors[-1][0] == "completed":
                if failure:
                    reason = failure
                else:
                    repetitions.append(attempt.finish(len(repetitions) + 1))
                attempt = setup = None
                ready = False
            continue

        if ready and setup is not None:
            if any(not _near(a, b, 0.035) for a, b in zip(sample.feet, setup.feet, strict=True)):
                reason = "ambiguous_takeoff"
                setup = None
                ready = False
            elif sample.hip_center[1] - setup.hip_center[1] >= 0.045:
                attempt = _Attempt(setup, [("setup", setup.timestamp_ms), ("preparation", time)],
                                   sample.hip_center[1], [sample])
            continue
        if (setup is None or not _near(sample.hip_center, setup.hip_center, STABLE_BAND)
                or any(not _near(a, b, STABLE_BAND) for a, b in zip(sample.feet, setup.feet, strict=True))):
            setup = sample
        elif time - setup.timestamp_ms >= SETUP_MS:
            ready = True
    if attempt is not None:
        phase = attempt.anchors[-1][0]
        if phase == "flight":
            return "ambiguous_landing" if attempt.pending is not None else "incomplete_jump"
        if phase in ("landing_absorption", "stabilization"):
            return "incomplete_stabilization"
        return "ambiguous_takeoff" if attempt.pending is not None else "incomplete_takeoff"
    return reason


class SyntheticJumpAnalyzer:
    def analyze(self, capture: CaptureBinding, batch: Sequence[NormalizedFrame], /) -> AnalysisEvidence:
        tracks = [track_side(batch, POLICY, side=side) for side in SIDES]
        segments_by_side = [{row.timestamp_ms: i for i, segment in enumerate(track.segments) for row in segment}
                            for track in tracks]
        segments: list[list[JumpSample]] = []
        previous = None
        valid_times = []
        clipped = False
        for frame in batch:
            labels = tuple(track.get(frame.timestamp_ms) for track in segments_by_side)
            sample = _sample(frame) if None not in labels else None
            if sample is None:
                previous = None
                for landmarks in (frame.left, frame.right):
                    for joint in ("ankle", "heel", "foot_index"):
                        point = landmarks.get(joint)
                        clipped |= point is not None and not (0 < point.x < 1 and 0 < point.y < 1)
                continue
            if previous != labels:
                segments.append([])
            segments[-1].append(sample)
            previous = labels
            valid_times.append(frame.timestamp_ms)

        start = batch[0].timestamp_ms if batch else None
        end = batch[-1].timestamp_ms if batch else None
        aspect = batch[0].aspect if batch else None
        times = [start, *valid_times, end] if batch else []
        tracking = TrackingEvidence(len(batch), len(valid_times), len(valid_times) / len(batch) if batch else None,
                                    max((b - a for a, b in zip(times, times[1:])), default=None) if len(batch) > 1 else None)
        conditions = AnalysisConditions("1.0.0", "synthetic_landmarks_v1", None, "synthetic_fixture",
                                        start, end, tracking, aspect)

        if capture.movement != "jump" or capture.protocol != PROTOCOL or capture.data_mode != "synthetic":
            return AbstainedEvidence(conditions, "unsupported_protocol")
        if capture.view != "side":
            return AbstainedEvidence(conditions, "incompatible_view")
        if start is None or end - start < MIN_CAPTURE_MS:
            return AbstainedEvidence(conditions, "insufficient_capture_duration")
        if any(b.timestamp_ms - a.timestamp_ms > POLICY.maximum_gap_ms for a, b in zip(batch, batch[1:])):
            return AbstainedEvidence(conditions, "timestamp_discontinuity")
        if any(track.reason == "unstable_aspect" for track in tracks):
            return AbstainedEvidence(conditions, "unstable_capture")
        if clipped:
            return AbstainedEvidence(conditions, "feet_out_of_frame")
        if not segments:
            return AbstainedEvidence(conditions, "missing_foot_or_ankle_landmarks")
        if tracking.coverage < POLICY.minimum_coverage or tracking.longest_gap_ms > POLICY.maximum_gap_ms:
            return AbstainedEvidence(conditions, "excessive_tracking_loss")

        repetitions: list[JumpRepetition] = []
        reasons = [_scan(segment, repetitions) for segment in segments]
        if not repetitions:
            return AbstainedEvidence(conditions, next((r for r in reasons if r != "no_jump_detected"), "no_jump_detected"))
        metrics = [Measurement("completed_jumps", len(repetitions), "count", "estimated")]
        if len(repetitions) >= 2:
            for name, unit in (("flight_duration", "milliseconds"), ("vertical_hip_displacement", "image_heights")):
                values = [m.value for rep in repetitions for m in rep.measurements if m.name == name]
                metrics.append(Measurement(f"repeated_{name}_range", max(values) - min(values), unit, "estimated"))
        return MeasuredJumpEvidence(conditions, tuple(metrics), tuple(p for rep in repetitions for p in rep.phases),
                                    repetitions=tuple(repetitions))
