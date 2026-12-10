import re
from datetime import UTC, date, datetime
from enum import StrEnum
from typing import Annotated
from uuid import UUID

from pydantic import AwareDatetime, BaseModel, BeforeValidator, ConfigDict, Field
from pydantic import StrictBool, StrictInt, StringConstraints, with_config
from typing_extensions import TypedDict


class Schema(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)


ShortText = Annotated[
    str, StringConstraints(strict=True, strip_whitespace=True, min_length=1, max_length=120)
]
SymptomText = Annotated[
    str, StringConstraints(strict=True, strip_whitespace=True, min_length=1, max_length=500)
]
Age = Annotated[StrictInt, Field(ge=1, le=120)]
TrainingDays = Annotated[StrictInt, Field(ge=0, le=7)]
FitnessGoals = Annotated[tuple[ShortText, ...], Field(max_length=10)]
PainIntensity = Annotated[StrictInt, Field(ge=0, le=10)]
DurationMinutes = Annotated[StrictInt, Field(ge=0)]


def validate_injury_date(value: object) -> date:
    if isinstance(value, str) and re.fullmatch(r"[0-9]{4}-[0-9]{2}-[0-9]{2}", value):
        value = date.fromisoformat(value)
    if not isinstance(value, date) or isinstance(value, datetime):
        raise ValueError("Use a calendar date in YYYY-MM-DD format.")
    if value > datetime.now(UTC).date():
        raise ValueError("Injury date cannot be in the future.")
    return value


InjuryDate = Annotated[date, BeforeValidator(validate_injury_date)]


class Classification(StrEnum):
    ATHLETE = "athlete"
    NON_ATHLETE = "non_athlete"


class ActivityLevel(StrEnum):
    SEDENTARY = "sedentary"
    LIGHT = "light"
    MODERATE = "moderate"
    HIGH = "high"
    VERY_HIGH = "very_high"


class TrainingExperience(StrEnum):
    NONE = "none"
    BEGINNER = "beginner"
    INTERMEDIATE = "intermediate"
    ADVANCED = "advanced"


class ProfileCreate(Schema):
    classification: Classification
    age: Age
    activity_level: ActivityLevel
    primary_sport: ShortText | None = None
    training_experience: TrainingExperience
    training_days_per_week: TrainingDays
    fitness_goals: FitnessGoals


@with_config(ConfigDict(extra="forbid"))
class ProfileUpdate(TypedDict, total=False):
    classification: Classification
    age: Age
    activity_level: ActivityLevel
    primary_sport: ShortText | None
    training_experience: TrainingExperience
    training_days_per_week: TrainingDays
    fitness_goals: FitnessGoals


class ProfileRecord(ProfileCreate):
    id: UUID


class Movement(StrEnum):
    SQUAT = "squat"
    LUNGE = "lunge"
    RUNNING = "running"
    JUMP = "jump"
    DEADLIFT = "deadlift"


class MovementCandidate(Schema):
    movement: Movement
    explanation: str


class SportDNAStatus(StrEnum):
    MAPPED = "mapped"
    NO_SPORT_SELECTED = "no_sport_selected"
    UNSUPPORTED_SPORT = "unsupported_sport"


class SportDNAResult(Schema):
    status: SportDNAStatus
    mapping_key: str | None
    candidates: tuple[MovementCandidate, ...]
    message: str


class ProfileResponse(ProfileRecord):
    sport_dna: SportDNAResult


class BodyRegion(StrEnum):
    HEAD = "head"
    NECK = "neck"
    SHOULDER = "shoulder"
    UPPER_ARM = "upper_arm"
    ELBOW = "elbow"
    FOREARM = "forearm"
    WRIST = "wrist"
    HAND = "hand"
    CHEST = "chest"
    ABDOMEN = "abdomen"
    UPPER_BACK = "upper_back"
    LOWER_BACK = "lower_back"
    HIP = "hip"
    GROIN = "groin"
    THIGH = "thigh"
    KNEE = "knee"
    LOWER_LEG = "lower_leg"
    ANKLE = "ankle"
    FOOT = "foot"
    OTHER = "other"


class Side(StrEnum):
    LEFT = "left"
    RIGHT = "right"
    BILATERAL = "bilateral"
    MIDLINE = "midline"
    NOT_APPLICABLE = "not_applicable"
    UNKNOWN = "unknown"


class RecoveryStatus(StrEnum):
    RECOVERING = "recovering"
    RECOVERED = "recovered"
    ONGOING = "ongoing"
    UNKNOWN = "unknown"


class ClearanceStatus(StrEnum):
    CLEARED = "cleared"
    CLEARED_WITH_RESTRICTIONS = "cleared_with_restrictions"
    NOT_CLEARED = "not_cleared"
    NOT_ASSESSED = "not_assessed"
    UNKNOWN = "unknown"


class InjuryCreate(Schema):
    region: BodyRegion
    injury_type: ShortText
    side: Side
    injury_date: InjuryDate
    recovery_status: RecoveryStatus
    professional_clearance_status: ClearanceStatus


@with_config(ConfigDict(extra="forbid"))
class InjuryUpdate(TypedDict, total=False):
    region: BodyRegion
    injury_type: ShortText
    side: Side
    injury_date: InjuryDate
    recovery_status: RecoveryStatus
    professional_clearance_status: ClearanceStatus


class InjuryRecord(InjuryCreate):
    id: UUID


class PainType(StrEnum):
    ACHING = "aching"
    SHARP = "sharp"
    BURNING = "burning"
    THROBBING = "throbbing"
    TINGLING = "tingling"
    CRAMPING = "cramping"
    OTHER = "other"
    UNKNOWN = "unknown"


class PainOnset(StrEnum):
    SUDDEN = "sudden"
    GRADUAL = "gradual"
    UNKNOWN = "unknown"


class SymptomProgression(StrEnum):
    IMPROVING = "improving"
    UNCHANGED = "unchanged"
    WORSENING = "worsening"
    FLUCTUATING = "fluctuating"
    UNKNOWN = "unknown"


class ActivityTiming(StrEnum):
    DURING_ACTIVITY = "during_activity"
    AFTER_ACTIVITY = "after_activity"
    DURING_AND_AFTER_ACTIVITY = "during_and_after_activity"
    UNRELATED = "unrelated"
    UNKNOWN = "unknown"


class ActivityRelatedSymptoms(Schema):
    timing: ActivityTiming
    activity: ShortText | None = None
    symptoms: SymptomText | None = None


class RedFlagAnswers(Schema):
    chest_pain: StrictBool | None
    difficulty_breathing: StrictBool | None
    fainting_or_loss_of_consciousness: StrictBool | None
    new_numbness_or_weakness: StrictBool | None
    unable_to_bear_weight: StrictBool | None


class PainCreate(Schema):
    region: BodyRegion
    side: Side
    location_details: ShortText | None = None
    intensity: PainIntensity
    pain_type: PainType
    duration_minutes: DurationMinutes
    onset: PainOnset
    progression: SymptomProgression
    activity_related_symptoms: ActivityRelatedSymptoms
    red_flags: RedFlagAnswers


class PainRecord(PainCreate):
    id: UUID
    recorded_at: AwareDatetime


class PainHistory(Schema):
    records: tuple[PainRecord, ...]
    body_map: dict[BodyRegion, dict[Side, list[UUID]]]
