"""Deterministic projected measurements for one unloaded side-view squat protocol."""

from collections.abc import Sequence
from dataclasses import dataclass
from typing import Literal

from .pose_geometry import knee_angle

PROTOCOL = "side_unloaded_squat_v1"
ANALYSIS_VERSION = "1.0.0"
MAX_FRAMES = 240
MAX_TIMESTAMP_MS = 30_000
MIN_FRAMES = 12
MIN_DURATION_MS = 1_000
MIN_COVERAGE = 0.65
MAX_GAP_MS = 400
MAX_ASPECT_CHANGE = 0.01
NOISE_WINDOW_MS = 100
NOISE_JUMP_DEGREES = 35
MIN_EXCURSION_DEGREES = 10

STANDING_ANGLE = 155
DESCENT_ANGLE = 145
BOTTOM_ANGLE = 105
ASCENT_ANGLE = 115
SETUP_DWELL_MS = 120
MIN_DESCENT_MS = 180
BOTTOM_DWELL_MS = 120
MIN_BOTTOM_TO_COMPLETION_MS = 220
MIN_ASCENT_MS = 100
RETURN_DWELL_MS = 120

Side = Literal["left", "right"]
View = Literal["front", "side", "oblique", "unknown"]
AbstentionReason = Literal[
    "incompatible_movement", "incompatible_view", "capture_too_short",
    "insufficient_observable_joints", "excessive_tracking_loss", "unstable_aspect",
    "no_squat_detected", "incomplete_squat", "unreliable_phase_evidence",
]


class InvalidSquatInput(ValueError):
    """The input cannot be interpreted as a pose batch."""


@dataclass(frozen=True, slots=True)
class PoseJoint:
    x: float
    y: float
    visibility: float


@dataclass(frozen=True, slots=True)
class Leg:
    hip: PoseJoint | None
    knee: PoseJoint | None
    ankle: PoseJoint | None


@dataclass(frozen=True, slots=True)
class SquatFrame:
    timestamp_ms: int
    aspect: float
    left: Leg | None = None
    right: Leg | None = None


@dataclass(frozen=True, slots=True)
class MeasurementConditions:
    movement: str
    view: View
    side: Side | None
    duration_ms: int
    reference_aspect: float | None
    protocol: Literal["side_unloaded_squat_v1"] = PROTOCOL
    analysis_version: Literal["1.0.0"] = ANALYSIS_VERSION
    source: Literal["provided_normalized_2d_landmarks"] = "provided_normalized_2d_landmarks"
    angle_unit: Literal["degrees"] = "degrees"
    time_unit: Literal["milliseconds"] = "milliseconds"
    scoring_version: None = None


@dataclass(frozen=True, slots=True)
class TrackingQuality:
    frame_count: int
    usable_frames: int
    coverage: float | None
    longest_gap_ms: int | None


@dataclass(frozen=True, slots=True)
class KneeSample:
    timestamp_ms: int
    angle_degrees: int | None


@dataclass(frozen=True, slots=True)
class SquatRepetition:
    setup_ms: int
    descent_ms: int
    bottom_ms: int
    ascent_ms: int
    completion_ms: int


@dataclass(frozen=True, slots=True)
class MeasuredSquat:
    conditions: MeasurementConditions
    tracking: TrackingQuality
    samples: tuple[KneeSample, ...]
    min_angle_degrees: int
    max_angle_degrees: int
    repetitions: tuple[SquatRepetition, ...]
    outcome: Literal["measured"] = "measured"
    confidence: None = None

    @property
    def completed_repetitions(self) -> int:
        return len(self.repetitions)


@dataclass(frozen=True, slots=True)
class AbstainedSquat:
    conditions: MeasurementConditions
    tracking: TrackingQuality
    reason: AbstentionReason
    outcome: Literal["abstained"] = "abstained"
    confidence: None = None


def _in_range(value: object, low: float, high: float) -> bool:
    return type(value) in (int, float) and low <= value <= high


def _validate_frames(frames: Sequence[SquatFrame]) -> None:
    if not isinstance(frames, Sequence) or isinstance(frames, (str, bytes, bytearray)) or len(frames) > MAX_FRAMES:
        raise InvalidSquatInput("Expected a sequence of at most 240 squat frames.")
    previous = -1
    for frame in frames:
        if not isinstance(frame, SquatFrame):
            raise InvalidSquatInput("Invalid frame shape.")
        time = frame.timestamp_ms
        if type(time) is not int or not previous < time <= MAX_TIMESTAMP_MS:
            raise InvalidSquatInput("Use increasing integer timestamps in [0, 30000] ms.")
        previous = time
        if not _in_range(frame.aspect, 0.1, 10):
            raise InvalidSquatInput("Frame aspect must be in [0.1, 10].")
        for leg in (frame.left, frame.right):
            if leg is None:
                continue
            if not isinstance(leg, Leg):
                raise InvalidSquatInput("Invalid leg shape.")
            for joint in (leg.hip, leg.knee, leg.ankle):
                if joint is not None and (
                    not isinstance(joint, PoseJoint)
                    or not all(_in_range(value, 0, 1) for value in (joint.x, joint.y, joint.visibility))
                ):
                    raise InvalidSquatInput("Expected null or finite normalized joint coordinates and visibility.")


def _trace(frames: Sequence[SquatFrame], side: Side | None) -> tuple[tuple[KneeSample, ...], Side | None]:
    samples = []
    for frame in frames:
        angle = None
        candidates: tuple[Side, ...] = (side,) if side else ("left", "right")
        for candidate in candidates:
            leg = frame.left if candidate == "left" else frame.right
            if leg is not None:
                angle = knee_angle(leg.hip, leg.knee, leg.ankle, frame.aspect)
                if angle is not None:
                    side = candidate
                    break
        samples.append(KneeSample(frame.timestamp_ms, angle))
    return tuple(samples), side


@dataclass(slots=True)
class _Cycle:
    setup: int | None = None
    armed: bool = False
    descent: int | None = None
    bottom: int | None = None
    bottom_held: bool = False
    ascent: int | None = None
    return_to_standing: int | None = None


def _find_repetitions(samples: Sequence[KneeSample]) -> tuple[SquatRepetition, ...]:
    repetitions = []
    cycle = _Cycle()
    for sample in samples:
        time, angle = sample.timestamp_ms, sample.angle_degrees
        if angle is None:
            cycle = _Cycle()
            continue
        if angle >= STANDING_ANGLE:
            if cycle.descent is not None:
                if (
                    cycle.setup is not None and cycle.bottom is not None and cycle.ascent is not None
                    and time - cycle.bottom >= MIN_BOTTOM_TO_COMPLETION_MS
                    and time - cycle.ascent >= MIN_ASCENT_MS
                ):
                    if cycle.return_to_standing is None:
                        cycle.return_to_standing = time
                        continue
                    if time - cycle.return_to_standing < RETURN_DWELL_MS:
                        continue
                    repetitions.append(SquatRepetition(
                        cycle.setup, cycle.descent, cycle.bottom, cycle.ascent, cycle.return_to_standing,
                    ))
                    cycle = _Cycle(setup=cycle.return_to_standing, armed=True)
                else:
                    cycle = _Cycle(setup=time)
            elif cycle.setup is None:
                cycle.setup = time
            else:
                cycle.armed = time - cycle.setup >= SETUP_DWELL_MS
            continue
        cycle.return_to_standing = None
        if not cycle.armed:
            cycle = _Cycle()
            continue
        if cycle.descent is None:
            if angle < DESCENT_ANGLE:
                cycle.descent = time
            continue
        if angle <= BOTTOM_ANGLE:
            if cycle.ascent is not None:
                # A second dip requires a new observed dwell and ascent.
                cycle.bottom = cycle.ascent = None
                cycle.bottom_held = False
            if time - cycle.descent >= MIN_DESCENT_MS:
                if cycle.bottom is None:
                    cycle.bottom = time
                else:
                    cycle.bottom_held |= time - cycle.bottom >= BOTTOM_DWELL_MS
        elif not cycle.bottom_held:
            cycle.bottom = None
        elif cycle.ascent is None and angle >= ASCENT_ANGLE:
            cycle.ascent = time
    return tuple(repetitions)


def analyze_squat(
    frames: Sequence[SquatFrame], *, movement: str, view: View, locked_side: Side | None = None,
) -> MeasuredSquat | AbstainedSquat:
    """Measure an unloaded squat under the fixed side-view protocol."""
    _validate_frames(frames)
    if movement not in ("squat", "lunge", "running", "jump", "deadlift"):
        raise InvalidSquatInput("Unknown movement.")
    if view not in ("front", "side", "oblique", "unknown") or locked_side not in (None, "left", "right"):
        raise InvalidSquatInput("Unknown view or anatomical side.")
    duration = frames[-1].timestamp_ms - frames[0].timestamp_ms if frames else 0
    aspect = frames[0].aspect if frames else None
    longest_gap = max((b.timestamp_ms - a.timestamp_ms for a, b in zip(frames, frames[1:])), default=None)
    samples, side = _trace(frames, locked_side) if movement == "squat" and view == "side" else ((), None)
    conditions = MeasurementConditions(movement, view, side, duration, aspect)
    angles = [sample.angle_degrees for sample in samples if sample.angle_degrees is not None]
    coverage = len(angles) / len(frames) if samples else None
    tracking = TrackingQuality(len(frames), len(angles), coverage, longest_gap)

    def abstain(reason: AbstentionReason) -> AbstainedSquat:
        return AbstainedSquat(conditions, tracking, reason)

    if movement != "squat":
        return abstain("incompatible_movement")
    if view != "side":
        return abstain("incompatible_view")
    if len(frames) < MIN_FRAMES or duration < MIN_DURATION_MS:
        return abstain("capture_too_short")
    if not angles:
        return abstain("insufficient_observable_joints")
    if (coverage is not None and coverage < MIN_COVERAGE) or (longest_gap is not None and longest_gap > MAX_GAP_MS):
        return abstain("excessive_tracking_loss")
    if aspect is not None and any(abs(frame.aspect / aspect - 1) > MAX_ASPECT_CHANGE for frame in frames):
        return abstain("unstable_aspect")
    if any(
        a.angle_degrees is not None and b.angle_degrees is not None
        and b.timestamp_ms - a.timestamp_ms <= NOISE_WINDOW_MS
        and abs(b.angle_degrees - a.angle_degrees) > NOISE_JUMP_DEGREES
        for a, b in zip(samples, samples[1:])
    ):
        return abstain("unreliable_phase_evidence")
    minimum, maximum = min(angles), max(angles)
    if maximum - minimum < MIN_EXCURSION_DEGREES:
        return abstain("no_squat_detected")
    repetitions = _find_repetitions(samples)
    if not repetitions:
        return abstain("incomplete_squat")
    return MeasuredSquat(conditions, tracking, samples, minimum, maximum, repetitions)
