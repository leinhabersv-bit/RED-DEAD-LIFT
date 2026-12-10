from dataclasses import dataclass
from datetime import timedelta

from .repository import ScreeningHistory
from .schemas import BodyRegion, ClearanceStatus, InjuryRecord, Movement, PainRecord, RecoveryStatus, SymptomProgression
from .screening_schemas import CurrentSymptom, SafetyDecision, SafetyIntake, SafetyStatus


ALL_MOVEMENTS = frozenset(Movement)
IMPACT_MOVEMENTS = frozenset({Movement.RUNNING, Movement.JUMP})
MOVEMENTS_BY_REGION = {
    BodyRegion.WRIST: IMPACT_MOVEMENTS,
    BodyRegion.HAND: IMPACT_MOVEMENTS,
    BodyRegion.ELBOW: IMPACT_MOVEMENTS,
    BodyRegion.FOREARM: IMPACT_MOVEMENTS,
    BodyRegion.FOOT: IMPACT_MOVEMENTS | {Movement.LUNGE, Movement.SQUAT},
    BodyRegion.ANKLE: IMPACT_MOVEMENTS | {Movement.LUNGE, Movement.SQUAT},
    BodyRegion.KNEE: IMPACT_MOVEMENTS | {Movement.LUNGE, Movement.SQUAT},
}
STATUS_ORDER: tuple[SafetyStatus, ...] = ("eligible", "caution", "consult", "urgent")
EXPLANATIONS: dict[SafetyStatus, str] = {
    "eligible": "Your answers meet the prototype criteria for movement screening candidates.",
    "caution": "Reported symptoms, recovery, or restrictions limit the movements this prototype can suggest.",
    "consult": "Your information requires review before movement screening can proceed.",
    "urgent": "You reported a warning sign that needs urgent medical assessment.",
}


@dataclass(frozen=True)
class SafetyRules:
    minimum_age: int = 18
    consult_pain_intensity: int = 4
    recent_pain_window: timedelta = timedelta(hours=24)

    def __post_init__(self):
        if not 18 <= self.minimum_age <= 120:
            raise ValueError("The prototype requires a minimum age of at least 18.")
        if not 1 <= self.consult_pain_intensity <= 4:
            raise ValueError("The consult intensity threshold must be between 1 and 4.")
        if self.recent_pain_window < timedelta(hours=24):
            raise ValueError("The prototype reviews at least 24 hours of pain records.")


def urgent_decision(reason_codes: tuple[str, ...]) -> SafetyDecision:
    if any(code != "red_flag_unable_to_bear_weight" for code in reason_codes):
        message = "Stop activity and contact your local emergency services now."
    else:
        message = "Stop activity and seek urgent medical care now."
    return make_decision("urgent", reason_codes, message)


def make_decision(
    status: SafetyStatus, codes: tuple[str, ...], escalation: str | None,
    restrictions: dict[Movement, set[str]] | None = None,
) -> SafetyDecision:
    restricted = {}
    if status in ("urgent", "consult"):
        restricted = dict.fromkeys(Movement, codes)
    elif restrictions:
        restricted = {movement: tuple(sorted(restrictions[movement])) for movement in Movement if movement in restrictions}
    return SafetyDecision(
        status=status,
        reason_codes=codes,
        allowed_movements=tuple(movement for movement in Movement if movement not in restricted),
        restricted_movements=tuple(movement for movement in Movement if movement in restricted),
        movement_restriction_reasons=restricted,
        explanation=EXPLANATIONS[status] + " This prototype provides neither diagnoses nor medical clearance.",
        escalation_message=escalation,
    )


class SafeGate:
    def __init__(self, rules: SafetyRules):
        self.rules = rules

    def symptom_review_codes(self, symptom: CurrentSymptom | PainRecord) -> tuple[str, ...]:
        if symptom.intensity == 0:
            return ()
        codes = []
        if symptom.region is None or symptom.intensity is None or symptom.progression in (
            None, SymptomProgression.UNKNOWN,
        ):
            codes.append("incomplete_symptom_details")
        if symptom.progression == SymptomProgression.WORSENING:
            codes.append("worsening_symptoms")
        if symptom.intensity is not None and symptom.intensity >= self.rules.consult_pain_intensity:
            codes.append("pain_intensity_requires_review")
        return tuple(codes)

    @staticmethod
    def injury_review(injury: InjuryRecord) -> tuple[str, SafetyStatus] | None:
        clearance = injury.professional_clearance_status
        if clearance == ClearanceStatus.NOT_CLEARED:
            return "injury_clearance_denied", "consult"
        if clearance == ClearanceStatus.CLEARED_WITH_RESTRICTIONS:
            return "injury_restrictions_need_review", "consult"
        if injury.recovery_status == RecoveryStatus.RECOVERING and clearance == ClearanceStatus.CLEARED:
            return "injury_still_recovering", "caution"
        if injury.recovery_status != RecoveryStatus.RECOVERED:
            return "unresolved_injury", "consult"
        return None

    def evaluate(
        self, intake: SafetyIntake, history: ScreeningHistory, *, trend_reasons: tuple[str, ...] = (),
    ) -> SafetyDecision:
        current_flags = intake.red_flags.model_dump()
        stored_flags = tuple(pain.red_flags.model_dump() for pain in history.recent_pain)
        urgent_codes = tuple(
            f"red_flag_{flag}"
            for flag in current_flags
            if current_flags[flag] is True or any(answers[flag] is True for answers in stored_flags)
        )
        if urgent_codes:
            return urgent_decision(urgent_codes)

        findings: dict[str, SafetyStatus] = dict.fromkeys(trend_reasons, "consult")
        restrictions: dict[Movement, set[str]] = {}

        def restrict(reason: str, movements: frozenset[Movement]):
            findings[reason] = "caution"
            for movement in movements:
                restrictions.setdefault(movement, set()).add(reason)

        if history.profile is None:
            findings["missing_profile"] = "consult"
        elif history.profile.age < self.rules.minimum_age:
            findings["below_minimum_screening_age"] = "consult"
        if intake.injury_history_confirmed is not True:
            findings["injury_history_unconfirmed"] = "consult"
        if None in current_flags.values():
            findings["missing_red_flag_answers"] = "consult"
        if any(None in answers.values() for answers in stored_flags):
            findings["recent_pain_red_flags_unanswered"] = "consult"
        if intake.has_current_symptoms is None or (intake.has_current_symptoms and not intake.current_symptoms):
            findings["missing_current_symptoms"] = "consult"
        if intake.has_current_symptoms is False and intake.current_symptoms:
            findings["conflicting_current_symptoms"] = "consult"
        if any(symptom.intensity == 0 for symptom in intake.current_symptoms):
            findings["conflicting_current_symptoms"] = "consult"

        clearance = intake.professional_clearance
        if clearance is None or clearance.status in (ClearanceStatus.UNKNOWN, ClearanceStatus.NOT_ASSESSED):
            findings["professional_clearance_unconfirmed"] = "consult"
        elif clearance.status == ClearanceStatus.NOT_CLEARED:
            findings["professional_clearance_denied"] = "consult"
        elif clearance.status == ClearanceStatus.CLEARED_WITH_RESTRICTIONS:
            if clearance.restricted_movements:
                restrict("professional_movement_restrictions", clearance.restricted_movements)
            else:
                findings["missing_professional_restrictions"] = "consult"
        elif clearance.restricted_movements:
            findings["conflicting_professional_clearance"] = "consult"

        for injury in history.injuries:
            review = self.injury_review(injury)
            if review is not None:
                code, severity = review
                if severity == "caution":
                    restrict(code, MOVEMENTS_BY_REGION.get(injury.region, ALL_MOVEMENTS))
                else:
                    findings[code] = severity

        for symptom in (*intake.current_symptoms, *history.recent_pain):
            findings.update(dict.fromkeys(self.symptom_review_codes(symptom), "consult"))
            if symptom.region is not None and symptom.intensity:
                restrict("current_or_recent_pain", MOVEMENTS_BY_REGION.get(symptom.region, ALL_MOVEMENTS))

        if restrictions.keys() == ALL_MOVEMENTS:
            findings["no_movements_available"] = "consult"
        status = max(findings.values(), key=STATUS_ORDER.index, default="eligible")
        if status == "consult":
            information_only = {
                "missing_profile", "injury_history_unconfirmed", "missing_red_flag_answers",
                "missing_current_symptoms", "incomplete_symptom_details", "professional_clearance_unconfirmed",
            }
            message = "Pause screening. Discuss your symptoms or restrictions with a qualified healthcare professional."
            if findings.keys() <= information_only:
                message = "Complete the missing information before repeating the safety check. Seek professional guidance if unsure."
            return make_decision(status, tuple(sorted(findings)), message)
        if status == "caution":
            message = "Follow any professional restrictions. Stop screening if symptoms appear or worsen."
            return make_decision(status, tuple(sorted(findings)), message, restrictions)
        return make_decision(status, ("prototype_criteria_met",), None)
