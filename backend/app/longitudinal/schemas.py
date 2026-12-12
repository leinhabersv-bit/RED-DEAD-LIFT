from datetime import UTC, datetime
from typing import Annotated, Literal, Self
from uuid import UUID

from pydantic import AwareDatetime, Field, StrictInt, field_validator, model_validator

from ..personalization.recommendation_schemas import AssessmentReference, Code, Confidence, DataMode
from ..personalization.schemas import BodyRegion, Movement, Schema, ShortText, Side, SymptomText
from ..personalization.screening_schemas import SafetyStatus


Percent = Annotated[float, Field(strict=True, ge=0, le=100, allow_inf_nan=False)]


def observation_time(value: datetime) -> datetime:
    if value > datetime.now(UTC):
        raise ValueError("Observation timestamps cannot be in the future.")
    return value.astimezone(UTC)


class MeasurementConditions(Schema):
    protocol: Code
    camera_view: Code
    scoring_version: Code
    model_version: ShortText | None = None
    data_mode: DataMode | None = None


class JointMetric(Schema):
    name: Code
    side: Side
    unit: Code
    value: Annotated[float, Field(strict=True, ge=-1e9, le=1e9, allow_inf_nan=False)]


class MovementObservation(Schema):
    movement: Movement
    measured_at: AwareDatetime | None = None
    data_mode: DataMode | None = None
    abstention_reason: Code | None = None
    conditions: MeasurementConditions | None = None
    confidence: Confidence | None = None
    score: Percent | None = None
    joint_metrics: tuple[JointMetric, ...] = Field(default=(), max_length=50)
    asymmetry_percent: Percent | None = None
    repetition_consistency_percent: Percent | None = None

    @model_validator(mode="after")
    def unique_joint_metrics(self) -> Self:
        keys = {(metric.name, metric.side) for metric in self.joint_metrics}
        if len(keys) != len(self.joint_metrics):
            raise ValueError("Joint metric names must be unique per side.")
        return self


class CompleteAssessment(AssessmentReference):
    analysis_id: UUID


class Assessment(Schema):
    session_id: UUID
    report_id: UUID | None = None
    analysis_id: UUID | None = None
    observation_status: Literal["measured", "abstained"] | None = None
    completed_at: AwareDatetime
    movements: tuple[MovementObservation, ...]
    safety_status: SafetyStatus
    safety_reason_codes: tuple[str, ...]
    allowed_movements: tuple[Movement, ...]


class JointMetricDelta(Schema):
    name: Code
    side: Side
    unit: Code
    baseline: float
    reassessment: float
    difference: float


class Comparison(Schema):
    status: Literal["comparable", "partial", "incompatible", "insufficient_data"]
    baseline_session_id: UUID | None
    reassessment_session_id: UUID | None
    movement: Movement
    confidence: Confidence | None = None
    confidence_threshold: Confidence
    limitations: tuple[str, ...] = ()
    score_difference: float | None = None
    joint_metric_differences: tuple[JointMetricDelta, ...] = ()
    asymmetry_change: float | None = None
    repetition_consistency_change: float | None = None


class PracticeLog(Schema):
    id: UUID
    plan_id: UUID | None = None
    movement: Movement | None = None
    completion_percent: Annotated[StrictInt, Field(ge=0, le=100)]
    notes: SymptomText | None = None
    recorded_at: AwareDatetime

    _recorded_in_past = field_validator("recorded_at")(observation_time)


PainTrendStatus = Literal["improving", "stable", "persistent", "worsening", "insufficient_data"]


class PainPoint(Schema):
    record_id: UUID
    recorded_at: AwareDatetime
    intensity: int


class PainTrend(Schema):
    region: BodyRegion
    side: Side
    status: PainTrendStatus
    reason_code: str
    change: int | None
    span_days: int
    points: tuple[PainPoint, ...]


class PainTrends(Schema):
    status: Literal["available", "insufficient_data"]
    ruleset: str
    professional_review_required: Literal[True] = True
    trends: tuple[PainTrend, ...]


class Alert(Schema):
    id: UUID
    session_id: UUID | None = None
    evidence_id: UUID | None = None
    source: Literal["screening", "pain_report", "pain_trend", "injury", "legacy"]
    severity: Literal["urgent", "consult", "caution"]
    reason_codes: tuple[str, ...]
    created_at: AwareDatetime
    recommended_next_action: str
    acknowledged_at: AwareDatetime | None = None


class Alerts(Schema):
    alerts: tuple[Alert, ...]
    unacknowledged_count: int
    highest_severity: Literal["urgent", "consult", "caution"] | None
    current_alert_ids: tuple[UUID, ...]
    highest_current_severity: Literal["urgent", "consult", "caution"] | None


class DualVerification(Schema):
    improved_movements: tuple[Movement, ...]
    current_symptom_alert_ids: tuple[UUID, ...]
    movement_improved_with_symptom_alert: bool


class AssessmentCompletion(Schema):
    report_id: UUID
    assessment: Assessment
    comparisons: tuple[Comparison, ...]
    pain_trends: PainTrends
    alerts: Alerts
    dual_verification: DualVerification


class AssessmentHistoryEntry(Schema):
    assessment: Assessment
    comparisons: tuple[Comparison, ...]


class MovementPoint(Schema):
    session_id: UUID
    completed_at: AwareDatetime
    measured_at: AwareDatetime | None = None
    score: Percent | None
    comparable_score: Percent | None
    confidence: Confidence | None
    comparison_status: Literal["baseline", "comparable", "partial", "incompatible", "insufficient_data"]


class MovementTrend(Schema):
    movement: Movement
    baseline_session_id: UUID | None
    session_count: int
    latest_comparison: Comparison
    points: tuple[MovementPoint, ...]


class PracticeSummary(Schema):
    logged_sessions: int
    completed_sessions: int
    mean_completion_percent: float | None
    completion_rate_percent: float | None
    records: tuple[PracticeLog, ...]


class ProgressResponse(Schema):
    status: Literal["available", "insufficient_data"]
    assessment_count: int
    latest_assessment_at: AwareDatetime | None
    assessments: tuple[AssessmentHistoryEntry, ...]
    movement_trends: tuple[MovementTrend, ...]
    requested_comparison: Comparison | None
    practice_activity: PracticeSummary
    practice_adherence: PracticeSummary
    pain_trends: PainTrends
    alerts: Alerts
    dual_verification: DualVerification
    interpretation: str = "Movement scores describe recorded performance. Medical recovery requires professional assessment."
