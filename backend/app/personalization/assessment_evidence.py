from datetime import UTC, datetime
from typing import Annotated, Literal, Self
from uuid import UUID

from pydantic import AwareDatetime, Field, StrictInt, model_validator

from ..longitudinal.schemas import JointMetric, MeasurementConditions, MovementObservation, Percent
from .recommendation_schemas import (
    AssessmentReference, Code, Confidence, DataMode, MovementAnalysis, MovementFinding,
)
from .schemas import Schema, ShortText
from .screening_schemas import SafetyIntake


MIN_CONFIDENCE = 0.80
SafetyRevision = Annotated[StrictInt, Field(ge=1)]


class SquatFinding(MovementFinding):
    id: UUID


class SquatAngle(JointMetric):
    unit: Literal["degrees"]


class SquatResult(AssessmentReference):
    analysis_id: UUID
    attempt_id: UUID | None = None
    user_id: UUID
    movement: Literal["squat"]
    view: Literal["front", "side", "oblique", "unknown"]
    measured_at: AwareDatetime
    analyzed_at: AwareDatetime
    source: Literal["p1_session_capture", "synthetic_fixture"]
    model_version: ShortText
    protocol: Code
    scoring_version: Code
    outcome: Literal["measured", "abstained"]
    abstention_reason: Code | None
    confidence: Confidence | None
    score: Percent | None
    repetitions: Annotated[StrictInt, Field(ge=0)] | None
    asymmetry_percent: Percent | None = None
    repetition_consistency_percent: Percent | None = None
    findings: tuple[SquatFinding, ...] | None = Field(max_length=50)
    joint_metrics: tuple[SquatAngle, ...] = Field(max_length=50)

    @model_validator(mode="after")
    def validate_observation(self) -> Self:
        if self.measured_at > self.analyzed_at:
            raise ValueError("Analysis cannot precede measurement.")
        if (self.data_mode == "synthetic") != (self.source == "synthetic_fixture"):
            raise ValueError("Analysis source must match its data mode.")
        if self.outcome == "abstained":
            if (self.abstention_reason is None or self.findings or self.joint_metrics
                    or any(value is not None for value in (
                        self.score, self.repetitions, self.asymmetry_percent, self.repetition_consistency_percent,
                    ))):
                raise ValueError("Abstention requires a reason and no measurements or findings.")
        elif self.abstention_reason is not None or self.view == "unknown" or self.confidence is None:
            raise ValueError("A measured analysis requires a known view and confidence.")
        if self.findings and len({finding.id for finding in self.findings}) != len(self.findings):
            raise ValueError("Finding IDs must be unique.")
        if len({(metric.name, metric.side) for metric in self.joint_metrics}) != len(self.joint_metrics):
            raise ValueError("Joint metrics must be unique by name and side.")
        return self

    def for_guidance(self, finding_id: UUID | None) -> MovementAnalysis:
        findings = self.findings or ()
        selected_code = next((finding.code for finding in findings if finding.id == finding_id), None)
        return MovementAnalysis(
            movement=self.movement, confidence=self.confidence, reps=self.repetitions,
            status="ok" if self.outcome == "measured" else "abstained",
            findings=tuple(
                MovementFinding(code=finding.code, confidence=finding.confidence)
                for finding in findings if finding_id is None or finding.code == selected_code
            ),
        )

    def for_assessment(self) -> MovementObservation:
        if self.outcome == "abstained" or self.confidence is None or self.confidence < MIN_CONFIDENCE:
            return MovementObservation(
                movement=self.movement, measured_at=self.measured_at, confidence=self.confidence,
                data_mode=self.data_mode, abstention_reason=self.abstention_reason or "confidence_below_threshold",
            )
        return MovementObservation(
            movement=self.movement, measured_at=self.measured_at, confidence=self.confidence, score=self.score,
            data_mode=self.data_mode,
            conditions=MeasurementConditions(
                protocol=self.protocol, camera_view=self.view, scoring_version=self.scoring_version,
                model_version=self.model_version,
                data_mode=self.data_mode,
            ),
            joint_metrics=self.joint_metrics, asymmetry_percent=self.asymmetry_percent,
            repetition_consistency_percent=self.repetition_consistency_percent,
        )


class SquatAuthorization(Schema):
    user_id: UUID
    session_id: UUID
    movement: Literal["squat"]
    safety_decision_id: UUID
    safety_revision: SafetyRevision
    data_mode: DataMode
    state: Literal["active", "stopped", "revoked"]
    created_at: AwareDatetime
    expires_at: AwareDatetime
    safety_intake: SafetyIntake


class AssessmentEvidence(Schema):
    authorization: SquatAuthorization
    current_revision: SafetyRevision | None
    analysis: SquatResult | None

    def safety_conflict(self, now: datetime) -> str | None:
        authorization = self.authorization
        if authorization.state != "active":
            return "session_stopped" if authorization.state == "stopped" else "stale_safety"
        if self.current_revision != authorization.safety_revision or not (
            authorization.created_at <= now < authorization.expires_at
        ):
            return "stale_safety"
        return None

    def matches(self, user_id: UUID, reference: AssessmentReference) -> bool:
        authorization = self.authorization
        if (authorization.user_id, authorization.session_id, authorization.safety_decision_id,
                authorization.data_mode) != (
            user_id, reference.session_id, reference.safety_decision_id, reference.data_mode,
        ):
            return False
        if reference.analysis_id is None:
            return self.analysis is None
        result = self.analysis
        return result is not None and (
            result.user_id, result.session_id, result.safety_decision_id, result.analysis_id, result.data_mode,
        ) == (user_id, reference.session_id, reference.safety_decision_id, reference.analysis_id, reference.data_mode) and (
            authorization.created_at <= result.measured_at <= result.analyzed_at < authorization.expires_at
            and result.analyzed_at <= datetime.now(UTC)
        )


class AssessmentSafetyConflict(Exception):
    def __init__(self, code: str):
        self.code = code
        super().__init__(code)
