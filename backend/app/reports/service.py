import logging
from datetime import UTC, datetime, timedelta
from uuid import UUID

from ..longitudinal.alerts import CAUTION_ACTION, CONSULT_ACTION, independent_alerts
from ..longitudinal.analysis import LongitudinalRules, movement_history, pain_trends
from ..personalization.data_access import UserDataAccess
from ..personalization.safe_gate import STATUS_ORDER, SafeGate, urgent_decision
from ..personalization.service import RecordNotFoundError
from .pdf import ReportData, render_pdf


logger = logging.getLogger(__name__)


class ReportGenerationError(Exception):
    pass


class ReportService:
    def __init__(self, safe_gate: SafeGate, rules: LongitudinalRules):
        self.safe_gate = safe_gate
        self.rules = rules

    def generate(self, access: UserDataAccess, report_id: UUID, *, synthetic: bool = False) -> bytes:
        owner, repository = access.user_id, access.repository
        assessments = repository.list_assessments(owner)
        assessment = next((row for row in assessments if row.session_id == report_id), None)
        if assessment is None:
            raise RecordNotFoundError("Report not found.")

        generated_at = datetime.now(UTC)
        anchor = (assessment.completed_at, report_id)
        history = tuple(row for row in assessments if (row.completed_at, row.session_id) <= anchor)
        entries, trends = movement_history(history, self.rules.minimum_confidence)
        movements = {row.movement for row in assessment.movements}

        profile = repository.get_profile(owner)
        injuries = repository.list_injuries(owner)
        pain = repository.list_pain(owner)
        symptom_trends = pain_trends(pain, generated_at, self.rules)
        since = generated_at - timedelta(days=self.rules.pain_lookback_days)
        recent_pain = sorted(
            (record for record in pain if since <= record.recorded_at <= generated_at),
            key=lambda record: (record.recorded_at, record.id), reverse=True,
        )

        # Reuse the safety rules without writing or acknowledging alerts during a download.
        current = independent_alerts(owner, pain, injuries, symptom_trends, self.safe_gate, generated_at)
        stored = {row.id: row for row in repository.list_alerts(owner)}
        relevant = {row.id: stored.get(row.id, row) for row in current}
        relevant.update({
            row.id: row for row in stored.values()
            if row.session_id == report_id or row.acknowledged_at is None
        })
        follow_up = None
        if assessment.safety_status == "urgent":
            follow_up = urgent_decision(assessment.safety_reason_codes).escalation_message
        elif assessment.safety_status == "consult":
            follow_up = CONSULT_ACTION
        elif assessment.safety_status == "caution":
            follow_up = CAUTION_ACTION
        if any(
            row.session_id == report_id and row.recommended_next_action == follow_up for row in relevant.values()
        ):
            follow_up = None
        data = ReportData(
            assessment=assessment, generated_at=generated_at, profile=profile,
            injuries=tuple(sorted(injuries, key=lambda row: (row.injury_date, row.id), reverse=True)),
            symptoms=tuple(recent_pain), comparisons=entries[-1].comparisons,
            assessments_by_id={row.session_id: row for row in history},
            movement_trends=tuple(row for row in trends if row.movement in movements),
            symptom_trends=symptom_trends.trends, lookback_days=self.rules.pain_lookback_days,
            minimum_confidence=self.rules.minimum_confidence,
            alerts=tuple(sorted(relevant.values(), key=lambda row: (
                STATUS_ORDER.index(row.severity), row.acknowledged_at is None, row.created_at, row.id,
            ), reverse=True)), synthetic=synthetic,
            assessment_follow_up=follow_up,
        )
        try:
            return render_pdf(data)
        except Exception as error:
            # ReportLab exceptions may contain fragments of the source document.
            logger.error("Report rendering failed (%s).", type(error).__name__)
            raise ReportGenerationError from None
