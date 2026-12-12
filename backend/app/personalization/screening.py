from dataclasses import replace
from datetime import UTC, datetime, timedelta
from uuid import UUID

from ..longitudinal.analysis import LongitudinalRules, pain_trends
from .assessment_evidence import AssessmentEvidence
from .recommendation_schemas import AssessmentReference
from .repository import RepositoryUnavailableError, ScreeningHistory, UserIntelligenceRepository
from .safe_gate import SafeGate
from .schemas import Movement
from .screening_schemas import SafetyDecision, SafetyIntake, ScreeningMovement, ScreeningResult
from .service import RecordNotFoundError
from .sport_dna import SportDNA


RESTRICTION_EXPLANATIONS = {
    "current_or_recent_pain": "The prototype limits this movement based on the location of current or recent pain.",
    "injury_still_recovering": "The prototype limits this movement while the recorded injury is recovering.",
    "professional_movement_restrictions": "You reported a professional restriction for this movement.",
}


class AdaptiveScreening:
    def __init__(
        self, repository: UserIntelligenceRepository, safe_gate: SafeGate, sport_dna: SportDNA,
        trend_rules: LongitudinalRules | None = None,
    ):
        self.repository = repository
        self.safe_gate = safe_gate
        self.sport_dna = sport_dna
        self.trend_rules = trend_rules if trend_rules is not None else LongitudinalRules()

    def check(self, user_id: UUID, intake: SafetyIntake) -> SafetyDecision:
        safety, _ = self.evaluate(user_id, intake)
        return safety

    def load_evidence(self, user_id: UUID, reference: AssessmentReference) -> AssessmentEvidence:
        evidence = self.repository.get_assessment_evidence(user_id, reference)
        if evidence is None:
            raise RecordNotFoundError("Assessment evidence is unavailable.")
        return evidence

    def generate(self, user_id: UUID, intake: SafetyIntake) -> ScreeningResult:
        safety, history = self.evaluate(user_id, intake)
        blocked = safety.status in ("urgent", "consult")
        profile = history.profile
        sport_dna = self.sport_dna.select(profile.classification, profile.primary_sport) if profile and not blocked else None
        candidates = {}
        if sport_dna:
            for candidate in sport_dna.candidates:
                candidates.setdefault(candidate.movement, candidate.explanation)

        movements = []
        # Preserve SPORT-DNA priority, then explain each remaining supported movement.
        for movement in dict.fromkeys((*candidates, *Movement)):
            selected = movement in candidates and movement in safety.allowed_movements and not blocked
            if blocked:
                reason_codes = ("safety_screening_paused", *safety.reason_codes)
                explanation = "SAFE-GATE paused all movement screening. Follow the safety message."
            elif movement not in safety.allowed_movements:
                reasons = safety.movement_restriction_reasons[movement]
                reason_codes = ("safety_movement_restricted", *reasons)
                explanation = " ".join(RESTRICTION_EXPLANATIONS[reason] for reason in reasons)
            elif selected:
                reason_codes = ("sport_dna_match", "safety_movement_allowed")
                explanation = candidates[movement]
                if movement == Movement.DEADLIFT:
                    explanation += " The screening candidate is an unloaded hip hinge."
            elif sport_dna and not candidates:
                reason_codes = (sport_dna.status,)
                explanation = sport_dna.message
            else:
                reason_codes = ("not_in_sport_dna_mapping",)
                explanation = "The SPORT-DNA mapping for this profile does not include this movement."
            movements.append(ScreeningMovement(
                movement=movement,
                variant="unloaded" if movement == Movement.DEADLIFT else None,
                selected=selected,
                reason_codes=reason_codes,
                explanation=explanation,
            ))
        return ScreeningResult(safety=safety, movements=tuple(movements))

    def evaluate(self, user_id: UUID, intake: SafetyIntake) -> tuple[SafetyDecision, ScreeningHistory]:
        now = datetime.now(UTC)
        recent_since = now - self.safe_gate.rules.recent_pain_window
        trend_since = now - timedelta(days=self.trend_rules.pain_lookback_days)
        try:
            history = self.repository.screening_history(user_id, min(recent_since, trend_since))
        except RepositoryUnavailableError:
            # Preserve urgent escalation for direct reports even when history is unavailable.
            if not any(answer is True for answer in intake.red_flags.model_dump().values()):
                raise
            history = ScreeningHistory(None, (), ())
        trends = pain_trends(history.recent_pain, now, self.trend_rules)
        trend_reasons = tuple(sorted({
            f"reported_symptoms_{trend.status}"
            for trend in trends.trends if trend.status in ("worsening", "persistent")
        }))
        history = replace(history, recent_pain=tuple(
            record for record in history.recent_pain if recent_since <= record.recorded_at <= now
        ))
        return self.safe_gate.evaluate(intake, history, trend_reasons=trend_reasons), history
