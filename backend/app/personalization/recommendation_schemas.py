from enum import StrEnum
from pathlib import Path
from typing import Annotated, Literal, Self
from uuid import UUID

from pydantic import Field, JsonValue, StrictInt, StringConstraints, model_validator

from .schemas import BodyRegion, Movement, Schema, ShortText
from .screening_schemas import SafetyDecision, SafetyIntake


Confidence = Annotated[float, Field(strict=True, ge=0, le=1, allow_inf_nan=False)]
Code = Annotated[str, StringConstraints(strict=True, pattern=r"^[a-z][a-z0-9_]{0,63}$")]
GuidanceStatus = Literal["available", "blocked", "insufficient_evidence", "no_matching_practice"]
DataMode = Literal["real", "synthetic"]


class AssessmentReference(Schema):
    session_id: UUID
    safety_decision_id: UUID
    analysis_id: UUID | None
    data_mode: DataMode


class FindingCode(StrEnum):
    BILATERAL_ASYMMETRY = "bilateral_asymmetry"
    MOVEMENT_INSTABILITY = "movement_instability"
    LIMITED_RANGE_OF_MOTION = "limited_range_of_motion"
    MOVEMENT_CONTROL_DEVIATION = "movement_control_deviation"
    REPETITION_INCONSISTENCY = "repetition_inconsistency"
    MOVEMENT_DETERIORATION = "movement_deterioration"


class MovementFinding(Schema):
    code: Code
    confidence: Confidence | None = None


class MovementAnalysis(Schema):
    movement: Movement | None = None
    phase: ShortText | None = None
    reps: Annotated[StrictInt, Field(ge=0)] | None = None
    confidence: Confidence | None = None
    status: Code | None = None
    metrics: dict[str, JsonValue] | None = None
    findings: tuple[MovementFinding, ...] | None = Field(default=None, max_length=50)
    forecast: dict[str, JsonValue] | None = None


class GuidanceRequest(Schema):
    session_id: UUID | None = None
    safety_decision_id: UUID | None = None
    analysis_id: UUID | None = None
    data_mode: DataMode | None = None
    finding_id: UUID | None = None
    goal: ShortText | None = None
    language: Literal["en", "es"] = "en"
    analysis: MovementAnalysis | None = None
    safety_intake: SafetyIntake = SafetyIntake()

    def assessment_reference(self) -> AssessmentReference | None:
        if self.session_id is None:
            return None
        return AssessmentReference(
            session_id=self.session_id, safety_decision_id=self.safety_decision_id,
            analysis_id=self.analysis_id, data_mode=self.data_mode,
        )

    @model_validator(mode="after")
    def validate_reference(self) -> Self:
        fields = (self.safety_decision_id, self.data_mode)
        if self.session_id is not None:
            if None in fields:
                raise ValueError("Supply session_id, safety_decision_id and data_mode together.")
        elif any(value is not None for value in (*fields, self.analysis_id, self.finding_id)):
            raise ValueError("An assessment reference requires session_id.")
        if self.finding_id is not None and self.analysis_id is None:
            raise ValueError("A finding reference requires analysis_id.")
        return self


class PracticeAmount(Schema):
    repetitions: Annotated[StrictInt, Field(gt=0)] | None = None
    duration_seconds: Annotated[StrictInt, Field(gt=0)] | None = None

    @model_validator(mode="after")
    def validate_amount(self) -> Self:
        if (self.repetitions is None) == (self.duration_seconds is None):
            raise ValueError("Provide either repetitions or a duration.")
        return self


class PracticeDetails(Schema):
    name: ShortText
    objective: ShortText
    instructions: tuple[ShortText, ...] = Field(min_length=1)
    suggested_amount: PracticeAmount
    rest_guidance: ShortText
    progression_conditions: tuple[ShortText, ...] = Field(min_length=1)
    safety_restrictions: tuple[ShortText, ...] = Field(min_length=1)


class PracticeDefinition(Schema):
    id: Code
    assessment_movement: Movement
    finding_codes: frozenset[FindingCode] = Field(min_length=1)
    required_movements: frozenset[Movement] = frozenset()
    contraindicated_regions: frozenset[BodyRegion] = Field(min_length=1)
    details: PracticeDetails


class PracticeLibrary(Schema):
    version: ShortText
    practices: tuple[PracticeDefinition, ...]

    @model_validator(mode="after")
    def unique_practice_ids(self) -> Self:
        if len({practice.id for practice in self.practices}) != len(self.practices):
            raise ValueError("Practice IDs must be unique.")
        return self

    @classmethod
    def load(cls, path: Path) -> Self:
        return cls.model_validate_json(path.read_text(encoding="utf-8"))


class SportContext(Schema):
    mapping_key: str
    explanation: str


class FindingExclusion(Schema):
    code: Code
    reason_code: Literal[
        "unknown_finding", "missing_finding_confidence", "low_finding_confidence",
        "insufficient_repetitions", "no_matching_practice", "practice_contraindicated",
    ]


class GuidanceDecision(Schema):
    status: GuidanceStatus
    reason_code: str
    message: str
    movement: Movement | None
    assessment_confidence: Confidence | None
    sport_context: SportContext | None
    practice_library_version: str
    excluded_findings: tuple[FindingExclusion, ...] = ()


class Recommendation(Schema):
    finding_code: FindingCode
    observation: str
    focus: str
    confidence: Confidence
    reason: str
    practice_id: Code
    practice_name: str


class CoachingMessage(Schema):
    finding_code: FindingCode
    observation: str
    focus: str
    practice_cue: str
    stop_conditions: tuple[str, ...]
    confidence: Confidence
    limitations: tuple[str, ...]


class PracticeActivity(PracticeDetails):
    practice_id: Code
    finding_codes: tuple[FindingCode, ...]


class PracticePlan(Schema):
    movement: Movement
    activities: tuple[PracticeActivity, ...]
    recheck_before_practice: Literal[True] = True


class GuidanceResponse(Schema):
    safety: SafetyDecision
    decision: GuidanceDecision


class RecommendationResponse(GuidanceResponse):
    recommendations: tuple[Recommendation, ...]


class CoachingResponse(GuidanceResponse):
    messages: tuple[CoachingMessage, ...]


class PlanResponse(GuidanceResponse):
    plan: PracticePlan | None
