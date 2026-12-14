"""Offline processing of anatomically labeled, upright 2D pose landmarks."""

from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from math import hypot
from types import MappingProxyType
from typing import Literal

from .evidence import Side, TrackingEvidence
from .pose_geometry import MIN_VISIBILITY, included_angle_degrees

type Point = tuple[float, float]
Joint = Literal["shoulder", "hip", "knee", "ankle", "heel", "foot_index"]
JOINTS = ("shoulder", "hip", "knee", "ankle", "heel", "foot_index")
PROCESSING_VERSION = "1.0.0"


class InvalidPoseInput(ValueError):
    """The supplied frames do not satisfy the offline pose input format."""


@dataclass(frozen=True, slots=True)
class Landmark:
    x: float
    y: float
    visibility: float


@dataclass(frozen=True, slots=True)
class ImageFrame:
    timestamp_ms: int
    width: int
    height: int
    left: Mapping[Joint, Landmark | None]
    right: Mapping[Joint, Landmark | None]


@dataclass(frozen=True, slots=True)
class NormalizedFrame:
    timestamp_ms: int
    aspect: float
    left: Mapping[Joint, Landmark | None]
    right: Mapping[Joint, Landmark | None]

    def point(self, side: Side, joint: Joint, minimum_visibility: float) -> Point | None:
        landmark = (self.left if side == "left" else self.right).get(joint)
        if landmark is None:
            return None
        if not (minimum_visibility <= landmark.visibility and 0 < landmark.x < 1 and 0 < landmark.y < 1):
            return None
        return (landmark.x * self.aspect, landmark.y)


@dataclass(frozen=True, slots=True)
class TrackingPolicy:
    """Quality bounds chosen by the movement protocol, in elapsed ms and image-height units."""

    required_joints: tuple[Joint, ...]
    minimum_coverage: float
    maximum_gap_ms: int
    minimum_segment_frames: int
    maximum_aspect_change: float
    minimum_visibility: float = MIN_VISIBILITY
    maximum_speed_per_second: float | None = None

    def __post_init__(self) -> None:
        if (
            not self.required_joints or any(joint not in JOINTS for joint in self.required_joints)
            or len(set(self.required_joints)) != len(self.required_joints)
            or not 0 <= self.minimum_coverage <= 1 or not 0 <= self.minimum_visibility <= 1
            or not 0 <= self.maximum_aspect_change < 1
            or self.maximum_gap_ms <= 0 or self.minimum_segment_frames < 1
            or (self.maximum_speed_per_second is not None and not 0 < self.maximum_speed_per_second < float("inf"))
        ):
            raise ValueError("Invalid tracking policy.")


@dataclass(frozen=True, slots=True)
class TrackedFrame:
    timestamp_ms: int
    points: tuple[Point, ...]


@dataclass(frozen=True, slots=True)
class TrackedPose:
    side: Side | None
    joints: tuple[Joint, ...]
    segments: tuple[tuple[TrackedFrame, ...], ...]
    tracking: TrackingEvidence
    reason: Literal[
        "insufficient_observable_joints", "excessive_tracking_loss", "unstable_aspect",
        "insufficient_contiguous_tracking",
    ] | None


def _normalize_side(
    landmarks: Mapping[Joint, Landmark | None], x_scale: int, y_scale: int,
) -> Mapping[Joint, Landmark | None]:
    if not isinstance(landmarks, Mapping) or any(joint not in JOINTS for joint in landmarks):
        raise InvalidPoseInput("Expected anatomically labeled joints.")
    normalized = {}
    for joint, landmark in landmarks.items():
        if landmark is None:
            normalized[joint] = None
            continue
        if not isinstance(landmark, Landmark) or not all(
            type(value) in (int, float) and 0 <= value <= maximum
            for value, maximum in ((landmark.x, x_scale), (landmark.y, y_scale), (landmark.visibility, 1))
        ):
            raise InvalidPoseInput("Expected finite coordinates within the image and visibility in [0, 1].")
        normalized[joint] = Landmark(landmark.x / x_scale, landmark.y / y_scale, landmark.visibility)
    return MappingProxyType(normalized)


def normalize_frames(
    frames: Sequence[ImageFrame], *, coordinates: Literal["pixels", "normalized"],
    max_frames: int = 1800, max_timestamp_ms: int = 120_000,
) -> tuple[NormalizedFrame, ...]:
    """Normalize on a top-left origin and preserve elapsed timestamps and anatomical labels."""
    if coordinates not in ("pixels", "normalized"):
        raise InvalidPoseInput("Unknown coordinate space.")
    if not isinstance(frames, Sequence) or isinstance(frames, (str, bytes)) or len(frames) > max_frames:
        raise InvalidPoseInput("Expected a bounded frame sequence.")
    normalized = []
    previous = -1
    for frame in frames:
        if not isinstance(frame, ImageFrame):
            raise InvalidPoseInput("Invalid frame shape.")
        if type(frame.timestamp_ms) is not int or not previous < frame.timestamp_ms <= max_timestamp_ms:
            raise InvalidPoseInput("Expected strictly increasing elapsed integer timestamps.")
        if not all(type(size) is int and 0 < size <= 16_384 for size in (frame.width, frame.height)):
            raise InvalidPoseInput("Expected positive integer image dimensions.")
        aspect = frame.width / frame.height
        if not 0.1 <= aspect <= 10:
            raise InvalidPoseInput("Image aspect is outside the supported range.")
        x_scale, y_scale = (frame.width, frame.height) if coordinates == "pixels" else (1, 1)
        normalized.append(NormalizedFrame(
            frame.timestamp_ms, aspect, _normalize_side(frame.left, x_scale, y_scale),
            _normalize_side(frame.right, x_scale, y_scale),
        ))
        previous = frame.timestamp_ms
    return tuple(normalized)


def track_side(
    frames: Sequence[NormalizedFrame], policy: TrackingPolicy, *, side: Side | None = None,
) -> TrackedPose:
    """Lock the first observable anatomical side and segment without interpolating gaps."""
    if side not in (None, "left", "right"):
        raise InvalidPoseInput("Unknown anatomical side.")
    segments: list[list[TrackedFrame]] = []
    segment: list[TrackedFrame] = []
    observed = [frames[0].timestamp_ms] if frames else []
    for frame in frames:
        for candidate in (("left", "right") if side is None else (side,)):
            points = tuple(frame.point(candidate, joint, policy.minimum_visibility) for joint in policy.required_joints)
            if all(point is not None for point in points):
                side = candidate
                break
        else:
            segment = []
            continue
        sample = TrackedFrame(frame.timestamp_ms, tuple(point for point in points if point is not None))
        if segment:
            delta = sample.timestamp_ms - segment[-1].timestamp_ms
            if delta > policy.maximum_gap_ms:
                segment = []
            elif policy.maximum_speed_per_second is not None and any(
                hypot(x - last_x, y - last_y) * 1_000 > policy.maximum_speed_per_second * delta
                for (x, y), (last_x, last_y) in zip(sample.points, segment[-1].points, strict=True)
            ):
                segment = []
                continue
        if not segment:
            segments.append(segment)
        segment.append(sample)
        observed.append(sample.timestamp_ms)

    count = sum(map(len, segments))
    if frames:
        observed.append(frames[-1].timestamp_ms)
    gap = max((second - first for first, second in zip(observed, observed[1:])), default=None) if len(frames) > 1 else None
    coverage = count / len(frames) if frames else None
    reason = None
    if frames and any(abs(frame.aspect / frames[0].aspect - 1) > policy.maximum_aspect_change for frame in frames):
        reason = "unstable_aspect"
    elif not count:
        reason = "insufficient_observable_joints"
    elif count < policy.minimum_coverage * len(frames) or (gap is not None and gap > policy.maximum_gap_ms):
        reason = "excessive_tracking_loss"
    elif not any(len(run) >= policy.minimum_segment_frames for run in segments):
        reason = "insufficient_contiguous_tracking"
    return TrackedPose(side, policy.required_joints, tuple(map(tuple, segments)),
                       TrackingEvidence(len(frames), count, coverage, gap), reason)


def projected_joint_angle(first: Point, center: Point, last: Point) -> float | None:
    """Take points already aspect-corrected into image-height units."""
    return included_angle_degrees((first[0] - center[0], first[1] - center[1]),
                                  (last[0] - center[0], last[1] - center[1]))
