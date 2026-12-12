from typing import Literal

from pydantic import Field, StrictBool

from .schemas import BodyRegion, ClearanceStatus, Movement, PainIntensity, RedFlagAnswers, Schema, SymptomProgression


class ScreeningRedFlags(RedFlagAnswers):
    chest_pain: StrictBool | None = None
    difficulty_breathing: StrictBool | None = None
    fainting_or_loss_of_consciousness: StrictBool | None = None
    new_numbness_or_weakness: StrictBool | None = None
    unable_to_bear_weight: StrictBool | None = None


class CurrentSymptom(Schema):
    region: BodyRegion | None = None
    intensity: PainIntensity | None = None
    progression: SymptomProgression | None = None


class ProfessionalClearance(Schema):
    status: ClearanceStatus | Literal["not_required"]
    restricted_movements: frozenset[Movement] = frozenset()


class SafetyIntake(Schema):
    injury_history_confirmed: StrictBool | None = None
    has_current_symptoms: StrictBool | None = None
    current_symptoms: tuple[CurrentSymptom, ...] = Field(default=(), max_length=20)
    red_flags: ScreeningRedFlags = ScreeningRedFlags()
    professional_clearance: ProfessionalClearance | None = None


SafetyStatus = Literal["eligible", "caution", "consult", "urgent"]
STATUS_ORDER: tuple[SafetyStatus, ...] = ("eligible", "caution", "consult", "urgent")


class SafetyDecision(Schema):
    status: SafetyStatus
    reason_codes: tuple[str, ...]
    allowed_movements: tuple[Movement, ...]
    restricted_movements: tuple[Movement, ...]
    movement_restriction_reasons: dict[Movement, tuple[str, ...]]
    explanation: str
    escalation_message: str | None


class ScreeningMovement(Schema):
    movement: Movement
    variant: Literal["unloaded"] | None = None
    selected: bool
    reason_codes: tuple[str, ...]
    explanation: str


class ScreeningResult(Schema):
    safety: SafetyDecision
    movements: tuple[ScreeningMovement, ...]
