"""Private deterministic reassessment review for the existing trusted practice path."""

from dataclasses import dataclass, field
from datetime import datetime
from typing import Literal
from uuid import UUID

from ..personalization.assessment_evidence import AssessmentSafetyConflict, MIN_CONFIDENCE
from ..personalization.recommendation_schemas import GuidanceRequest, PracticePlan
from ..personalization.recommendations import MovementGuidance
from ..personalization.repository import RepositoryUnavailableError
from ..personalization.service import RecordNotFoundError
from .analysis import compare, find_observation
from .schemas import Assessment, Comparison


@dataclass(frozen=True, slots=True)
class PracticeReview:
    state: Literal["continue_existing_practice", "reassessment_required", "withheld"]
    reason: str
    comparison: Comparison | None = None
    plan: PracticePlan | None = None
    increases_intensity: Literal[False] = field(default=False, init=False)
    medical_recovery_inferred: Literal[False] = field(default=False, init=False)


def review_practice_plan(
    guidance: MovementGuidance, owner_id: UUID, request: GuidanceRequest, baseline_session_id: UUID,
) -> PracticeReview:
    """Use owner-scoped completed history and re-evaluate P2 authority at review."""
    threshold = max(MIN_CONFIDENCE, guidance.screening.trend_rules.minimum_confidence)
    reference = request.assessment_reference()
    if reference is None:
        return PracticeReview("reassessment_required", "trusted_assessment_required")

    try:
        history = guidance.screening.repository.list_assessments(owner_id)
        current = guidance.plan(owner_id, request)
    except AssessmentSafetyConflict as error:
        return PracticeReview("withheld", error.code)
    except (RecordNotFoundError, RepositoryUnavailableError):
        return PracticeReview("withheld", "current_evidence_unavailable")
    if current.safety.status in ("urgent", "consult") or current.decision.status == "blocked":
        return PracticeReview("withheld", current.decision.reason_code)
    if current.plan is None or current.decision.status != "available":
        return PracticeReview("reassessment_required", current.decision.reason_code)

    movement = current.plan.movement
    if movement not in current.safety.allowed_movements:
        return PracticeReview("withheld", "movement_restricted")

    measured_history: list[Assessment] = [
        row for row in history if row.analysis_id is not None and find_observation(row, movement) is not None
    ]
    baseline = next((row for row in measured_history if row.session_id == baseline_session_id), None)
    reassessments = [row for row in measured_history if row.analysis_id == reference.analysis_id]
    if len(reassessments) != 1:
        return PracticeReview("reassessment_required", "reassessment_completion_required")
    reassessment = reassessments[0]

    def captured_at(row: Assessment) -> datetime:
        observation = find_observation(row, movement)
        return observation.measured_at if observation and observation.measured_at else row.completed_at

    if any(row is not reassessment and captured_at(row) >= captured_at(reassessment) for row in measured_history):
        return PracticeReview("reassessment_required", "reassessment_stale_or_ambiguous")
    comparison = compare(baseline, reassessment, movement, threshold, baseline_id=baseline_session_id)
    if comparison.status not in ("comparable", "partial") or comparison.score_difference is None:
        return PracticeReview("reassessment_required", "comparison_unavailable", comparison)
    if comparison.score_difference < 0:
        return PracticeReview("reassessment_required", "recorded_movement_deteriorated", comparison)

    activities = tuple(activity.model_copy(update={
        "progression_conditions": ("Repeat SAFE-GATE before changing practice intensity.",),
    }) for activity in current.plan.activities)
    plan = current.plan.model_copy(update={"activities": activities})
    return PracticeReview("continue_existing_practice", "current_guidance_and_comparable_reassessment", comparison, plan)
