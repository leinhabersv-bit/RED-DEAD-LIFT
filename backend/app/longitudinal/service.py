from datetime import UTC, datetime
from hashlib import sha256
from json import dumps
from logging import getLogger
from uuid import UUID

from ..personalization.repository import RepositoryUnavailableError, UserIntelligenceRepository
from ..personalization.safe_gate import SafeGate
from ..personalization.schemas import Movement
from ..personalization.screening import AdaptiveScreening
from ..personalization.service import RecordNotFoundError
from ..personalization.sport_dna import SportDNA
from .alerts import independent_alerts, screening_alert, summarize_alerts
from .analysis import LongitudinalRules, compare, movement_history, pain_trends, practice_adherence
from .schemas import (
    Alert, Alerts, Assessment, AssessmentCompletion, Comparison, CompleteAssessment, DualVerification,
    PainTrends, PracticeLog, ProgressResponse,
)


def assessment_fingerprint(data: CompleteAssessment) -> str:
    payload = data.model_dump(mode="json")
    for observation in payload["movements"]:
        observation["joint_metrics"].sort(key=lambda row: (row["name"], row["side"]))
    payload["movements"].sort(key=lambda row: row["movement"])
    intake = payload["safety_intake"]
    intake["current_symptoms"].sort(key=lambda row: dumps(row, sort_keys=True))
    if intake["professional_clearance"] is not None:
        intake["professional_clearance"]["restricted_movements"].sort()
    return sha256(dumps(payload, sort_keys=True).encode()).hexdigest()


def dual_verification(comparisons: tuple[Comparison, ...], current_alerts: tuple[Alert, ...]) -> DualVerification:
    improved = tuple(sorted({row.movement for row in comparisons if (row.score_difference or 0) > 0}))
    symptom_alerts = tuple(sorted(row.id for row in current_alerts if row.source in ("pain_report", "pain_trend")))
    return DualVerification(
        improved_movements=improved, current_symptom_alert_ids=symptom_alerts,
        movement_improved_with_symptom_alert=bool(improved and symptom_alerts),
    )


class LongitudinalProgress:
    def __init__(self, user_id: UUID, repository: UserIntelligenceRepository, safe_gate: SafeGate,
                 sport_dna: SportDNA, rules: LongitudinalRules):
        self.user_id = user_id
        self.repository = repository
        self.screening = AdaptiveScreening(repository, safe_gate, sport_dna, rules)
        self.rules = rules

    def complete(self, data: CompleteAssessment) -> AssessmentCompletion:
        decision = self.screening.check(self.user_id, data.safety_intake)
        assessment = Assessment(
            session_id=data.session_id, completed_at=data.completed_at,
            movements=tuple(sorted(data.movements, key=lambda row: row.movement)),
            safety_status=decision.status, safety_reason_codes=decision.reason_codes,
            allowed_movements=decision.allowed_movements,
        )
        alert = screening_alert(self.user_id, decision, datetime.now(UTC), data.session_id)
        persisted = self.repository.complete_assessment(self.user_id, assessment, assessment_fingerprint(data), alert)
        entries, _ = movement_history(self.repository.list_assessments(self.user_id), self.rules.minimum_confidence)
        entry = next(row for row in entries if row.assessment.session_id == persisted.session_id)
        trends, alerts, current = self.refresh_alerts()
        return AssessmentCompletion(
            assessment=persisted, comparisons=entry.comparisons, pain_trends=trends, alerts=alerts,
            dual_verification=dual_verification(entry.comparisons, current),
        )

    def read(self, baseline_id: UUID | None, reassessment_id: UUID | None, movement: Movement | None) -> ProgressResponse:
        assessments = self.repository.list_assessments(self.user_id)
        entries, movement_trends = movement_history(assessments, self.rules.minimum_confidence)
        requested = None
        if movement is not None:
            by_id = {row.session_id: row for row in assessments}
            requested = compare(
                by_id.get(baseline_id), by_id.get(reassessment_id), movement, self.rules.minimum_confidence,
                baseline_id=baseline_id, reassessment_id=reassessment_id,
            )
        trends, alerts, current = self.refresh_alerts()
        comparisons = (requested,) if requested else tuple(row.latest_comparison for row in movement_trends)
        return ProgressResponse(
            status="available" if assessments else "insufficient_data", assessment_count=len(entries),
            latest_assessment_at=entries[-1].assessment.completed_at if entries else None,
            assessments=entries, movement_trends=movement_trends, requested_comparison=requested,
            practice_adherence=practice_adherence(self.repository.list_practice(self.user_id)),
            pain_trends=trends, alerts=alerts, dual_verification=dual_verification(comparisons, current),
        )

    def log_practice(self, record: PracticeLog) -> PracticeLog:
        saved = self.repository.add_practice(self.user_id, record)
        if saved is None:
            raise RecordNotFoundError("Practice plan not found.")
        return saved

    def symptom_trends(self) -> PainTrends:
        return pain_trends(self.repository.list_pain(self.user_id), datetime.now(UTC), self.rules)

    def refresh_alerts(self) -> tuple[PainTrends, Alerts, tuple[Alert, ...]]:
        now = datetime.now(UTC)
        pain = self.repository.list_pain(self.user_id)
        trends = pain_trends(pain, now, self.rules)
        current = independent_alerts(
            self.user_id, pain, self.repository.list_injuries(self.user_id), trends, self.screening.safe_gate, now,
        )
        stored = self.repository.list_alerts(self.user_id)
        known_ids = {row.id for row in stored}
        new = tuple(row for row in current if row.id not in known_ids)
        if new and self.repository.can_write_safety_alerts:
            try:
                self.repository.add_alerts(self.user_id, new)
                return trends, summarize_alerts(self.repository.list_alerts(self.user_id)), current
            except RepositoryUnavailableError:
                getLogger(__name__).warning("Could not reconcile symptom and injury alerts.")
        return trends, summarize_alerts((*stored, *new)), current

    def acknowledge(self, alert_id: UUID) -> Alert:
        alert = self.repository.acknowledge_alert(self.user_id, alert_id, datetime.now(UTC))
        if alert is None:
            raise RecordNotFoundError("Alert not found.")
        return alert
