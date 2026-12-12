from dataclasses import dataclass
from datetime import UTC, datetime
from uuid import UUID

from .assessment_evidence import MIN_CONFIDENCE
from .recommendation_schemas import (
    CoachingMessage,
    CoachingResponse,
    FindingCode,
    FindingExclusion,
    GuidanceDecision,
    GuidanceRequest,
    GuidanceStatus,
    PlanResponse,
    PracticeActivity,
    PracticeDefinition,
    PracticeLibrary,
    PracticePlan,
    Recommendation,
    RecommendationResponse,
    SportContext,
)
from .schemas import Movement, RecoveryStatus
from .safe_gate import make_decision
from .screening import AdaptiveScreening
from .screening_schemas import SafetyDecision
from .service import RecordNotFoundError


STOP_CONDITIONS = (
    "Stop if symptoms appear or worsen.",
    "Stop if you lose balance or control.",
)
REPEAT_FINDINGS = {FindingCode.REPETITION_INCONSISTENCY, FindingCode.MOVEMENT_DETERIORATION}


@dataclass(frozen=True)
class CoachingLanguage:
    observation: str
    focus: str
    cue: str


FINDING_LANGUAGE = {
    FindingCode.BILATERAL_ASYMMETRY: CoachingLanguage(
        "The two sides moved differently in the recording.",
        "Pay attention to how evenly the two sides move.",
        "Keep the timing as even as feels comfortable.",
    ),
    FindingCode.MOVEMENT_INSTABILITY: CoachingLanguage(
        "Parts of the recorded movement looked unsteady.",
        "Focus on a steady position before moving again.",
        "Pause briefly when you are steady.",
    ),
    FindingCode.LIMITED_RANGE_OF_MOTION: CoachingLanguage(
        "The recording showed a small range in the assessed part of the motion.",
        "Use a comfortable range you can control.",
        "Keep the motion small and easy.",
    ),
    FindingCode.MOVEMENT_CONTROL_DEVIATION: CoachingLanguage(
        "Part of the recorded motion differed from the expected movement pattern.",
        "Focus on a smooth change of direction or pace.",
        "Move slowly enough to stay in control.",
    ),
    FindingCode.REPETITION_INCONSISTENCY: CoachingLanguage(
        "The repetitions varied in the recording.",
        "Aim for a repeatable pace within your comfortable range.",
        "Use the same easy rhythm each time.",
    ),
    FindingCode.MOVEMENT_DETERIORATION: CoachingLanguage(
        "Later repetitions looked less controlled than earlier ones in the recording.",
        "Focus on maintaining the same control throughout the practice.",
        "Pause when the movement becomes harder to control.",
    ),
}


@dataclass(frozen=True)
class PracticeMatch:
    practice: PracticeDefinition
    recommendation: Recommendation


@dataclass(frozen=True)
class Evaluation:
    safety: SafetyDecision
    decision: GuidanceDecision
    matches: tuple[PracticeMatch, ...]


class MovementGuidance:
    def __init__(self, screening: AdaptiveScreening, library: PracticeLibrary):
        self.screening = screening
        self.library = library

    def evaluate(self, user_id: UUID, data: GuidanceRequest) -> Evaluation:
        reference = data.assessment_reference()
        reported_warning = any(value is True for value in data.safety_intake.red_flags.model_dump().values())
        evidence = self.screening.load_evidence(user_id, reference) if reference and not reported_warning else None
        intake = evidence.authorization.safety_intake if evidence else data.safety_intake
        safety, history = self.screening.evaluate(user_id, intake)
        movement = Movement.SQUAT if evidence else None
        confidence = None

        def decision(
            status: GuidanceStatus, reason_code: str, message: str, *, sport_context: SportContext | None = None,
            exclusions: tuple[FindingExclusion, ...] = (), matches: tuple[PracticeMatch, ...] = (),
        ) -> Evaluation:
            return Evaluation(safety, GuidanceDecision(
                status=status, reason_code=reason_code, message=message,
                movement=movement, assessment_confidence=confidence, sport_context=sport_context,
                practice_library_version=self.library.version, excluded_findings=exclusions,
            ), matches)

        if safety.status in ("consult", "urgent"):
            return decision("blocked", "safety_paused", "Movement guidance is paused. Follow the safety message.")
        if evidence is None:
            return decision("insufficient_evidence", "analysis_required", "A server analysis is required for movement guidance.")
        if data.safety_intake.has_current_symptoms or data.safety_intake.current_symptoms:
            safety = make_decision("consult", ("new_symptoms_reported",), "Pause activity and run a new safety check.")
            return decision("blocked", "new_symptoms_reported", "Movement guidance is paused. Run a new safety check.")
        changes = {field: getattr(data.safety_intake, field) for field in data.safety_intake.model_fields_set
                   if getattr(data.safety_intake, field) != getattr(intake, field)}
        if changes:
            updated_intake = intake.model_copy(update=changes)
            safety = self.screening.check(user_id, updated_intake)
            if safety.status in ("consult", "urgent"):
                return decision("blocked", "safety_paused", "Movement guidance is paused. Follow the safety message.")
            safety = make_decision("consult", ("safety_intake_changed",), "Pause activity and run a new safety check.")
            return decision("blocked", "safety_intake_changed", "Movement guidance is paused. Run a new safety check.")
        conflict = self.screening.load_evidence(user_id, reference).safety_conflict(datetime.now(UTC))
        if conflict:
            safety = make_decision("consult", (conflict,), "Pause activity and run a new safety check.")
            return decision("blocked", conflict, "Movement guidance is paused. Run a new safety check.")
        if movement not in safety.allowed_movements:
            return decision("blocked", "movement_restricted", "SAFE-GATE restricted the assessed movement.")
        if evidence.analysis is None:
            return decision("insufficient_evidence", "analysis_required", "A server analysis is required for movement guidance.")
        if data.finding_id is not None and not any(
            finding.id == data.finding_id for finding in evidence.analysis.findings or ()
        ):
            raise RecordNotFoundError("Assessment evidence is unavailable.")
        analysis = evidence.analysis.for_guidance(data.finding_id)
        confidence = analysis.confidence
        if analysis.status != "ok":
            return decision("insufficient_evidence", "analysis_unavailable", "The analysis did not report a usable result.")
        if confidence is None or confidence < MIN_CONFIDENCE:
            return decision("insufficient_evidence", "assessment_confidence_too_low", "The recording has too little confidence for movement guidance.")
        if not analysis.findings:
            return decision("insufficient_evidence", "no_findings", "The analysis provided no findings to guide practice.")

        sport_context = None
        profile = history.profile
        if profile:
            sport = self.screening.sport_dna.select(profile.classification, profile.primary_sport)
            candidate = next((item for item in sport.candidates if item.movement == movement), None)
            if sport.mapping_key and candidate:
                sport_context = SportContext(mapping_key=sport.mapping_key, explanation=candidate.explanation)

        active_regions = {
            injury.region for injury in history.injuries if injury.recovery_status == RecoveryStatus.RECOVERING
        }
        active_regions.update(
            symptom.region for symptom in (*intake.current_symptoms, *history.recent_pain)
            if symptom.region is not None and symptom.intensity
        )
        allowed_movements = frozenset(safety.allowed_movements)
        practices = tuple(entry for entry in self.library.practices if entry.assessment_movement == movement)
        finding_scores: dict[str, list[float | None]] = {}
        for finding in analysis.findings:
            finding_scores.setdefault(finding.code, []).append(finding.confidence)

        matches = []
        exclusions = []
        for code, scores in sorted(finding_scores.items()):
            if code not in FINDING_LANGUAGE:
                exclusions.append(FindingExclusion(code=code, reason_code="unknown_finding"))
                continue
            if None in scores:
                exclusions.append(FindingExclusion(code=code, reason_code="missing_finding_confidence"))
                continue
            effective_confidence = min(confidence, *(score for score in scores if score is not None))
            if effective_confidence < MIN_CONFIDENCE:
                exclusions.append(FindingExclusion(code=code, reason_code="low_finding_confidence"))
                continue
            if code in REPEAT_FINDINGS and (analysis.reps is None or analysis.reps < 2):
                exclusions.append(FindingExclusion(code=code, reason_code="insufficient_repetitions"))
                continue

            candidates = tuple(entry for entry in practices if code in entry.finding_codes)
            practice = next((
                entry for entry in candidates
                if entry.required_movements <= allowed_movements
                and entry.contraindicated_regions.isdisjoint(active_regions)
            ), None)
            if practice is None:
                reason = "practice_contraindicated" if candidates else "no_matching_practice"
                exclusions.append(FindingExclusion(code=code, reason_code=reason))
                continue

            language = FINDING_LANGUAGE[code]
            reason = f"{language.observation} {language.focus} {practice.details.objective}"
            matches.append(PracticeMatch(practice, Recommendation(
                finding_code=code, observation=language.observation, focus=language.focus,
                confidence=effective_confidence, reason=reason,
                practice_id=practice.id, practice_name=practice.details.name,
            )))

        if matches:
            return decision("available", "findings_supported", "Practice is available for supported findings.",
                            sport_context=sport_context, exclusions=tuple(exclusions), matches=tuple(matches))
        if any(item.reason_code in ("no_matching_practice", "practice_contraindicated") for item in exclusions):
            return decision("no_matching_practice", "practice_unavailable",
                            "The practice library has no suitable activity under the current restrictions.",
                            sport_context=sport_context, exclusions=tuple(exclusions))
        return decision("insufficient_evidence", "no_supported_findings", "The findings do not support movement guidance.",
                        sport_context=sport_context, exclusions=tuple(exclusions))

    def recommend(self, user_id: UUID, data: GuidanceRequest) -> RecommendationResponse:
        result = self.evaluate(user_id, data)
        return RecommendationResponse(
            safety=result.safety, decision=result.decision,
            recommendations=tuple(match.recommendation for match in result.matches),
        )

    def coach(self, user_id: UUID, data: GuidanceRequest) -> CoachingResponse:
        result = self.evaluate(user_id, data)
        limitations = ("This observation describes the recorded movement. Confidence reflects the analysis evidence.",)
        if result.safety.status == "caution":
            limitations += ("Follow any professional restrictions during practice.",)
        return CoachingResponse(safety=result.safety, decision=result.decision, messages=tuple(
            CoachingMessage(
                finding_code=rec.finding_code, observation=rec.observation, focus=rec.focus,
                practice_cue=FINDING_LANGUAGE[rec.finding_code].cue, stop_conditions=STOP_CONDITIONS,
                confidence=rec.confidence, limitations=limitations,
            ) for rec in (match.recommendation for match in result.matches)
        ))

    def plan(self, user_id: UUID, data: GuidanceRequest) -> PlanResponse:
        result = self.evaluate(user_id, data)
        activities = []
        by_practice: dict[str, list[PracticeMatch]] = {}
        for match in result.matches:
            by_practice.setdefault(match.practice.id, []).append(match)
        for practice_id, matches in by_practice.items():
            details = matches[0].practice.details.model_dump()
            findings = tuple(match.recommendation.finding_code for match in matches)
            details["safety_restrictions"] += STOP_CONDITIONS
            if result.safety.status == "caution":
                details["safety_restrictions"] += ("Follow any professional restrictions during practice.",)
                details["progression_conditions"] = ("Repeat SAFE-GATE before considering any progression.",)
            activities.append(PracticeActivity(practice_id=practice_id, finding_codes=findings, **details))
        plan = PracticePlan(movement=result.decision.movement, activities=activities) if activities else None
        return PlanResponse(safety=result.safety, decision=result.decision, plan=plan)
