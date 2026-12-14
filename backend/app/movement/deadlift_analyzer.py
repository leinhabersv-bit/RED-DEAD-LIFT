"""Offline projected evidence for a synthetic unloaded bottom-start hinge."""

from collections.abc import Sequence
from dataclasses import dataclass, field
from math import atan2, degrees

from .evidence import (
    AbstainedEvidence, AnalysisConditions, AnalysisEvidence, CaptureBinding, MeasuredEvidence,
    Measurement, PhaseEvent, Side,
)
from .pose_processing import NormalizedFrame, Point, TrackingPolicy, projected_joint_angle, track_side

PROTOCOL = "side_unloaded_deadlift_v1"
POLICY = TrackingPolicy(("shoulder", "hip", "knee", "ankle"), 0.8, 100, 3, 0.01,
                        maximum_speed_per_second=4)
MIN_CAPTURE_MS = 1_000
DWELL_MS = 100
MIN_TRANSITION_MS = 120


@dataclass(frozen=True, slots=True)
class HingeSample:
    timestamp_ms: int
    shoulder: Point
    hip: Point
    ankle: Point
    hip_angle: float
    knee_angle: float
    trunk_inclination: float


@dataclass(frozen=True, slots=True)
class HingeRepetition:
    phases: tuple[PhaseEvent, ...]
    trace: tuple[HingeSample, ...]
    measurements: tuple[Measurement, ...]
    projected_pattern: str


@dataclass(frozen=True, slots=True, kw_only=True)
class MeasuredDeadliftEvidence(MeasuredEvidence):
    side: Side
    repetitions: tuple[HingeRepetition, ...]
    protocol: str = PROTOCOL


def _distance(a: Point, b: Point) -> float:
    return max(abs(a[0] - b[0]), abs(a[1] - b[1]))


def _bottom(row: HingeSample) -> bool:
    return row.hip_angle <= 125 and row.trunk_inclination >= 35 and row.knee_angle >= 125


@dataclass(slots=True)
class _Hinge:
    setup: HingeSample
    trace: list[HingeSample]
    events: list[tuple[str, int]]
    dwell: int | None = None

    def hold(self, condition: bool, time: int) -> int | None:
        if not condition:
            self.dwell = None
        elif self.dwell is None:
            self.dwell = time
        elif time - self.dwell >= DWELL_MS:
            return self.dwell
        return None

    def update(self, row: HingeSample) -> str | None:
        time = row.timestamp_ms
        phase, started = self.events[-1]
        if _distance(row.ankle, self.setup.ankle) > 0.045:
            return "unstable_capture_or_step"
        if time - self.events[1][1] > 6_000:
            return "interrupted_hinge"
        self.trace.append(row)
        if phase == "upward_lift":
            upright = row.hip_angle >= 158 and row.knee_angle >= 150 and row.trunk_inclination <= 18
            anchor = self.hold(upright and time - started >= MIN_TRANSITION_MS, time)
            if anchor is not None:
                self.events.append(("upright_lockout", anchor))
                self.dwell = None
            elif row.hip_angle <= self.setup.hip_angle + 4:
                return "incomplete_lockout"
        elif phase == "upright_lockout":
            if row.hip_angle <= 145 and row.trunk_inclination >= 24:
                self.events.append(("lowering", time))
        elif phase == "lowering":
            returned = (
                _bottom(row) and _distance(row.hip, self.setup.hip) <= 0.035
                and abs(row.hip_angle - self.setup.hip_angle) <= 12
                and abs(row.knee_angle - self.setup.knee_angle) <= 12
                and abs(row.trunk_inclination - self.setup.trunk_inclination) <= 10
            )
            anchor = self.hold(returned and time - started >= MIN_TRANSITION_MS, time)
            if anchor is not None:
                self.events.extend((("return_to_setup", anchor), ("completed", time)))
        return None

    def finish(self, index: int, side: Side) -> HingeRepetition:
        metrics = []
        for key in ("hip_angle", "knee_angle", "trunk_inclination"):
            values = [getattr(row, key) for row in self.trace]
            metrics.extend(Measurement(f"{key}_{label}", scalar, "degrees", "estimated", side)
                           for label, scalar in (("min", min(values)), ("max", max(values))))
        for joint in ("hip", "shoulder"):
            for axis, label in enumerate(("horizontal", "vertical")):
                points = [getattr(row, joint)[axis] for row in self.trace]
                metrics.append(Measurement(f"{joint}_{label}_excursion", max(points) - min(points),
                                           "image_heights", "estimated", side))
        times = dict(self.events)
        for (phase, start), (_, end) in zip(self.events[1:], self.events[2:]):
            metrics.append(Measurement(f"{phase}_duration", end - start, "milliseconds", "estimated", side))
        metrics.append(Measurement("repetition_duration", times["completed"] - times["upward_lift"],
                                   "milliseconds", "estimated", side))
        lift = [row for row in self.trace if times["upward_lift"] <= row.timestamp_ms <= times["upright_lockout"]]
        peaks = [max(getattr(row, key) for row in lift) - getattr(self.setup, key) for key in ("hip_angle", "knee_angle")]
        hip_delta, knee_delta = peaks
        pattern = ("hip_dominant_projection" if hip_delta >= knee_delta + 15 else
                   "knee_dominant_projection" if knee_delta >= hip_delta + 15 else "mixed_projection")
        if min(peaks) >= 10:
            halfway = [
                next(row.timestamp_ms for row in lift if getattr(row, key) >= getattr(self.setup, key) + delta / 2)
                for key, delta in zip(("hip_angle", "knee_angle"), peaks, strict=True)
            ]
            metrics.append(Measurement("knee_minus_hip_half_extension_time", halfway[1] - halfway[0],
                                       "milliseconds", "estimated", side))
        # Count the longest contiguous near-stationary interval during the lift.
        longest = 0
        reference = lift[0]
        for row in lift:
            if abs(row.hip_angle - reference.hip_angle) > 3 or _distance(row.hip, reference.hip) > 0.012:
                reference = row
            longest = max(longest, row.timestamp_ms - reference.timestamp_ms)
        metrics.append(Measurement("longest_lift_pause_proxy", longest, "milliseconds", "estimated", side))
        return HingeRepetition(tuple(PhaseEvent(name, time, index, side, "estimated") for name, time in self.events),
                               tuple(self.trace), tuple(metrics), pattern)


def _scan(rows: Sequence[HingeSample], side: Side, output: list[HingeRepetition]) -> str:
    setup = None
    armed = False
    attempt = None
    reason = "static_or_no_hinge_detected"
    for row in rows:
        if attempt is not None:
            failure = attempt.update(row)
            if failure or attempt.events[-1][0] == "completed":
                if failure:
                    reason = failure
                else:
                    output.append(attempt.finish(len(output) + 1, side))
                attempt = setup = None
                armed = False
            continue
        if armed and setup is not None:
            if _distance(row.ankle, setup.ankle) > 0.045:
                reason = "unstable_capture_or_step"
                setup = None
                armed = False
            elif row.hip_angle >= setup.hip_angle + 12 and row.trunk_inclination <= setup.trunk_inclination - 8:
                attempt = _Hinge(setup, [setup, row], [("setup", setup.timestamp_ms), ("upward_lift", row.timestamp_ms)])
            elif not _bottom(row):
                reason = "incomplete_lift"
            continue
        if not _bottom(row):
            setup = None
            if row.knee_angle < 125 and row.trunk_inclination < 35:
                reason = "ambiguous_or_squat_like_pattern"
        elif setup is None or _distance(row.hip, setup.hip) > 0.018 or abs(row.hip_angle - setup.hip_angle) > 5:
            setup = row
        else:
            armed = row.timestamp_ms - setup.timestamp_ms >= DWELL_MS
            if armed:
                reason = "incomplete_lift"
    if attempt is not None:
        phase = attempt.events[-1][0]
        if phase == "upward_lift":
            return "incomplete_lockout"
        if phase == "upright_lockout":
            return "incomplete_lowering"
        return "incomplete_return"
    return reason


class SyntheticDeadliftAnalyzer:
    def analyze(self, capture: CaptureBinding, batch: Sequence[NormalizedFrame], /) -> AnalysisEvidence:
        tracks = [track_side(batch, POLICY, side=side) for side in ("left", "right")]
        track, other = sorted(tracks, key=lambda item: item.tracking.usable_frames, reverse=True)
        side = track.side
        start = batch[0].timestamp_ms if batch else None
        end = batch[-1].timestamp_ms if batch else None
        conditions = AnalysisConditions("1.0.0", "synthetic_landmarks_v1", None, "synthetic_fixture",
                                        start, end, track.tracking, batch[0].aspect if batch else None)
        if capture.movement != "deadlift" or capture.protocol != PROTOCOL or capture.data_mode != "synthetic":
            return AbstainedEvidence(conditions, "unsupported_protocol")
        if capture.view != "side":
            return AbstainedEvidence(conditions, "incompatible_view")
        if start is None or end - start < MIN_CAPTURE_MS:
            return AbstainedEvidence(conditions, "insufficient_capture_duration")
        if any(b.timestamp_ms - a.timestamp_ms > POLICY.maximum_gap_ms for a, b in zip(batch, batch[1:])):
            return AbstainedEvidence(conditions, "timestamp_discontinuity")
        if track.reason == "unstable_aspect":
            return AbstainedEvidence(conditions, "unstable_capture")
        if track.reason in ("insufficient_contiguous_tracking", "insufficient_observable_joints"):
            return AbstainedEvidence(conditions, "insufficient_observable_joints")
        if track.reason == "excessive_tracking_loss":
            chosen = {row.timestamp_ms for segment in track.segments for row in segment}
            alternate = {row.timestamp_ms for segment in other.segments for row in segment}
            reason = ("anatomical_side_discontinuity" if alternate - chosen and len(chosen | alternate) >= POLICY.minimum_coverage * len(batch)
                      else "excessive_tracking_loss")
            return AbstainedEvidence(conditions, reason)

        repetitions: list[HingeRepetition] = []
        reasons = []
        for segment in track.segments:
            rows = []
            for sample in segment:
                shoulder, hip, knee, ankle = sample.points
                hip_angle = projected_joint_angle(shoulder, hip, knee)
                knee_angle = projected_joint_angle(hip, knee, ankle)
                if hip_angle is None or knee_angle is None or hip[1] - shoulder[1] <= 0.02:
                    if rows:
                        reasons.append(_scan(rows, side, repetitions))
                        rows = []
                    reasons.append("degenerate_joint_geometry")
                    continue
                inclination = degrees(atan2(abs(shoulder[0] - hip[0]), hip[1] - shoulder[1]))
                rows.append(HingeSample(sample.timestamp_ms, shoulder, hip, ankle, hip_angle, knee_angle, inclination))
            if rows:
                reasons.append(_scan(rows, side, repetitions))
        if not repetitions:
            reason = next((r for r in reasons if r != "static_or_no_hinge_detected"), "static_or_no_hinge_detected")
            return AbstainedEvidence(conditions, reason)
        measurements = [Measurement("completed_repetitions", len(repetitions), "count", "estimated", side)]
        if len(repetitions) >= 2:
            for name, unit in (("hip_angle_min", "degrees"), ("repetition_duration", "milliseconds")):
                values = [m.value for rep in repetitions for m in rep.measurements if m.name == name]
                measurements.append(Measurement(f"repeated_{name}_range", max(values) - min(values), unit,
                                                "estimated", side))
        return MeasuredDeadliftEvidence(conditions, tuple(measurements),
                                        tuple(event for rep in repetitions for event in rep.phases),
                                        side=side, repetitions=tuple(repetitions))
