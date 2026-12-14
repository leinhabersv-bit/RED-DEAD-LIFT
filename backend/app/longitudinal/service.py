from datetime import UTC, datetime
from hashlib import sha256
from json import dumps
from logging import getLogger
from uuid import UUID

from ..personalization.assessment_evidence import AssessmentSafetyConflict
from ..personalization.repository import RepositoryUnavailableError, UserIntelligenceRepository
from ..personalization.safe_gate import SafeGate
from ..personalization.schemas import Movement
from ..personalization.screening import AdaptiveScreening
from ..personalization.service import RecordNotFoundError
from ..personalization.sport_dna import SportDNA
from .alerts import independent_alerts, screening_alert, summarize_alerts
from .analysis import LongitudinalRules, compare, movement_history, pain_trends, summarize_practice
from .schemas import (
    Alert, Alerts, Assessment, AssessmentCompletion, Comparison, CompleteAssessment, DualVerification,
    PainTrends, PracticeLog, ProgressResponse,
)


def dual_verification(comparisons: tuple[Comparison, ...], current_alerts: tuple[Alert, ...]) -> DualVerification:
    improved = tuple(sorted({row.movement for row in comparisons if (row.score_difference or 0) > 0}))
    symptom_alerts = tuple(sorted({row.id for row in current_alerts if row.source in ("pain_report", "pain_trend")}))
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
        evidence = self.screening.load_evidence(self.user_id, data)
        decision = self.screening.check(self.user_id, evidence.authorization.safety_intake)
        now = datetime.now(UTC)
        conflict = evidence.safety_conflict(now)
        if conflict:
            raise AssessmentSafetyConflict(conflict)
        if decision.status in ("consult", "urgent") or Movement.SQUAT not in decision.allowed_movements:
            raise AssessmentSafetyConflict("safety_paused")
        analysis = evidence.analysis
        if analysis is None:
            raise RecordNotFoundError("Assessment evidence is unavailable.")
        observation = analysis.for_assessment()
        assessment = Assessment(
            session_id=data.session_id, analysis_id=analysis.analysis_id, completed_at=now,
            observation_status="measured" if observation.conditions else "abstained", movements=(observation,),
            safety_status=decision.status, safety_reason_codes=decision.reason_codes,
            allowed_movements=decision.allowed_movements,
        )
        alert = screening_alert(self.user_id, decision, now, data.session_id)
        fingerprint = sha256(dumps(data.model_dump(mode="json"), sort_keys=True).encode()).hexdigest()
        persisted = self.repository.complete_trusted_assessment(self.user_id, data, assessment, fingerprint, alert)
        if persisted.report_id is None:
            raise RepositoryUnavailableError
        assessments = {row.session_id: row for row in self.repository.list_assessments(self.user_id)}
        assessments[persisted.session_id] = persisted
        entries, _ = movement_history(tuple(assessments.values()), self.rules.minimum_confidence)
        entry = next(row for row in entries if row.assessment.session_id == persisted.session_id)
        trends, alerts, current = self.refresh_alerts()
        return AssessmentCompletion(
            report_id=persisted.report_id, assessment=persisted, comparisons=entry.comparisons,
            pain_trends=trends, alerts=alerts,
            dual_verification=dual_verification(entry.comparisons, current),
        )

    def read(self, baseline_id: UUID | None, reassessment_id: UUID | None, movement: Movement | None) -> ProgressResponse:
        assessments = self.repository.list_assessments(self.user_id)
        entries, movement_trends = movement_history(assessments, self.rules.minimum_confidence)
        requested = None
        if movement is not None and baseline_id is None and reassessment_id is None:
            requested = next((row.latest_comparison for row in movement_trends if row.movement == movement), None)
            if requested is None:
                requested = compare(None, None, movement, self.rules.minimum_confidence)
        elif movement is not None:
            by_id = {row.session_id: row for row in assessments}
            requested = compare(
                by_id.get(baseline_id), by_id.get(reassessment_id), movement, self.rules.minimum_confidence,
                baseline_id=baseline_id, reassessment_id=reassessment_id,
            )
        trends, alerts, current = self.refresh_alerts()
        comparisons = (requested,) if requested else tuple(row.latest_comparison for row in movement_trends)
        has_comparison = any(row.status in ("comparable", "partial") for row in comparisons)
        practice = self.repository.list_practice(self.user_id)
        return ProgressResponse(
            status="available" if has_comparison else "insufficient_data",
            assessment_count=len(entries),
            latest_assessment_at=entries[-1].assessment.completed_at if entries else None,
            assessments=entries, movement_trends=movement_trends, requested_comparison=requested,
            practice_activity=summarize_practice(tuple(row for row in practice if row.plan_id is None)),
            practice_adherence=summarize_practice(
                self.repository.list_plan_practice(self.user_id) if any(row.plan_id is not None for row in practice) else (),
            ),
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
                stored = self.repository.list_alerts(self.user_id)
            except RepositoryUnavailableError:
                getLogger(__name__).warning("Could not reconcile symptom and injury alerts.")
        return trends, summarize_alerts(stored, current), current

    def acknowledge(self, alert_id: UUID) -> Alert:
        alert = self.repository.acknowledge_alert(self.user_id, alert_id, datetime.now(UTC))
        if alert is None:
            raise RecordNotFoundError("Alert not found.")
        return alert
