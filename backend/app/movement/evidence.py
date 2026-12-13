"""Private movement evidence types. This module grants no write authority."""

from dataclasses import dataclass
from datetime import datetime
from typing import Literal, Protocol
from uuid import UUID

Movement = Literal["squat", "lunge", "running", "jump", "deadlift"]
CameraView = Literal["side", "front", "oblique", "unknown"]
DataMode = Literal["synthetic", "real"]
Side = Literal["left", "right"]


@dataclass(frozen=True, slots=True)
class CaptureBinding:
    """A server-side snapshot of an authorization, supplied by a trusted adapter."""

    attempt_id: UUID
    owner_id: UUID
    session_id: UUID
    safety_decision_id: UUID
    safety_revision: int
    movement: Movement
    protocol: str
    view: CameraView
    data_mode: DataMode
    capture_started_at: datetime
    measured_at: datetime


@dataclass(frozen=True, slots=True)
class TrackingEvidence:
    frame_count: int
    usable_frames: int
    coverage: float | None
    longest_gap_ms: int | None


@dataclass(frozen=True, slots=True)
class Measurement:
    name: str
    value: float
    unit: Literal["degrees", "count", "milliseconds", "percent", "meters", "image_heights", "steps_per_minute"]
    origin: Literal["observed", "estimated"]
    side: Side | None = None


@dataclass(frozen=True, slots=True)
class PhaseEvent:
    phase: str
    timestamp_ms: int
    repetition: int
    side: Side | None = None
    origin: Literal["observed", "estimated"] | None = None


@dataclass(frozen=True, slots=True)
class Finding:
    finding_id: UUID
    code: str
    confidence: float | None
    evidence_timestamps_ms: tuple[int, ...]


@dataclass(frozen=True, slots=True)
class AnalysisConditions:
    analysis_version: str
    model_version: str
    scoring_version: str | None
    source: Literal["synthetic_fixture", "p1_session_capture"]
    first_frame_ms: int | None
    last_frame_ms: int | None
    tracking: TrackingEvidence
    reference_aspect: float | None


@dataclass(frozen=True, slots=True)
class MeasuredEvidence:
    conditions: AnalysisConditions
    measurements: tuple[Measurement, ...]
    phases: tuple[PhaseEvent, ...]
    findings: tuple[Finding, ...] | None = None
    confidence: float | None = None
    outcome: Literal["measured"] = "measured"


@dataclass(frozen=True, slots=True)
class AbstainedEvidence:
    conditions: AnalysisConditions
    reason: str
    confidence: float | None = None
    outcome: Literal["abstained"] = "abstained"


type AnalysisEvidence = MeasuredEvidence | AbstainedEvidence


@dataclass(frozen=True, slots=True)
class MovementEvidence:
    analysis_id: UUID
    capture: CaptureBinding
    analyzed_at: datetime
    analysis: AnalysisEvidence


class MovementAnalyzer[Batch](Protocol):
    """Each movement adapter consumes its own typed capture batch."""

    def analyze(self, capture: CaptureBinding, batch: Batch, /) -> AnalysisEvidence: ...
