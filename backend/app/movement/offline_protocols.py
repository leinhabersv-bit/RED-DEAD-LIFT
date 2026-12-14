"""Offline protocol dispatch. Registration does not authorize capture or persistence."""

from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from types import MappingProxyType
from typing import Literal

from .deadlift_analyzer import PROTOCOL as DEADLIFT_PROTOCOL, SyntheticDeadliftAnalyzer
from .evidence import AnalysisEvidence, CameraView, CaptureBinding, Movement, MovementAnalyzer
from .jump_analyzer import PROTOCOL as JUMP_PROTOCOL, SyntheticJumpAnalyzer
from .lunge_analyzer import PROTOCOL as LUNGE_PROTOCOL, SyntheticLungeAnalyzer
from .pose_processing import ImageFrame, Joint, Landmark, NormalizedFrame, normalize_frames
from .running_analyzer import OVERGROUND_PROTOCOL, PROTOCOL as RUNNING_PROTOCOL, SyntheticRunningAnalyzer
from .squat_kernel import MAX_FRAMES, MAX_TIMESTAMP_MS, PROTOCOL, Leg, PoseJoint, SquatFrame
from .synthetic_squat import SyntheticSquatAnalyzer


def _squat_leg(landmarks: Mapping[Joint, Landmark | None]) -> Leg:
    def joint(name: Joint) -> PoseJoint | None:
        sample = landmarks.get(name)
        return PoseJoint(sample.x, sample.y, sample.visibility) if sample is not None else None

    return Leg(joint("hip"), joint("knee"), joint("ankle"))


class SquatPoseAdapter:
    def analyze(self, capture: CaptureBinding, batch: Sequence[NormalizedFrame], /) -> AnalysisEvidence:
        frames = tuple(SquatFrame(frame.timestamp_ms, frame.aspect, _squat_leg(frame.left), _squat_leg(frame.right))
                       for frame in batch)
        return SyntheticSquatAnalyzer().analyze(capture, frames)


@dataclass(frozen=True, slots=True)
class OfflineProtocol:
    movement: Movement
    views: tuple[CameraView, ...]
    analyzer: MovementAnalyzer[Sequence[NormalizedFrame]] | None = None
    max_frames: int = 1800
    max_timestamp_ms: int = 120_000


PROTOCOLS = MappingProxyType({
    PROTOCOL: OfflineProtocol("squat", ("side",), SquatPoseAdapter(), MAX_FRAMES, MAX_TIMESTAMP_MS),
    LUNGE_PROTOCOL: OfflineProtocol("lunge", ("side",), SyntheticLungeAnalyzer()),
    RUNNING_PROTOCOL: OfflineProtocol("running", ("side",), SyntheticRunningAnalyzer()),
    OVERGROUND_PROTOCOL: OfflineProtocol("running", ("side",)),
    JUMP_PROTOCOL: OfflineProtocol("jump", ("side",), SyntheticJumpAnalyzer()),
    DEADLIFT_PROTOCOL: OfflineProtocol("deadlift", ("side",), SyntheticDeadliftAnalyzer()),
})


@dataclass(frozen=True, slots=True)
class UnavailableAnalysis:
    reason: Literal["unsupported_protocol", "unsupported_analyzer", "incompatible_view", "unsupported_data_mode"]
    outcome: Literal["unavailable"] = "unavailable"


def analyze_offline(
    capture: CaptureBinding, frames: Sequence[ImageFrame], *,
    coordinates: Literal["pixels", "normalized"],
) -> AnalysisEvidence | UnavailableAnalysis:
    if capture.data_mode != "synthetic":
        return UnavailableAnalysis("unsupported_data_mode")
    protocol = PROTOCOLS.get(capture.protocol)
    if protocol is None or protocol.movement != capture.movement:
        return UnavailableAnalysis("unsupported_protocol")
    if protocol.analyzer is None:
        return UnavailableAnalysis("unsupported_analyzer")
    if capture.view not in protocol.views:
        return UnavailableAnalysis("incompatible_view")
    batch = normalize_frames(frames, coordinates=coordinates, max_frames=protocol.max_frames,
                             max_timestamp_ms=protocol.max_timestamp_ms)
    return protocol.analyzer.analyze(capture, batch)
