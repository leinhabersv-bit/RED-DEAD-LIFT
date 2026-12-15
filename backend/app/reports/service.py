import logging
from datetime import UTC, datetime, timedelta
from threading import BoundedSemaphore
from uuid import UUID

from ..longitudinal.alerts import CAUTION_ACTION, CONSULT_ACTION, independent_alerts
from ..longitudinal.analysis import LongitudinalRules, movement_history, pain_trends
from ..personalization.data_access import UserDataAccess
from ..personalization.safe_gate import STATUS_ORDER, SafeGate, urgent_decision
from ..personalization.service import RecordNotFoundError
from .pdf import ReportData, render_pdf


logger = logging.getLogger(__name__)
ASSESSMENT_LIMIT = 40
INJURY_LIMIT = 20
SYMPTOM_LIMIT = 60
ALERT_LIMIT = 25


class ReportGenerationError(Exception):
    pass


class ReportBusyError(Exception):
    pass


class ReportService:
    def __init__(self, safe_gate: SafeGate, rules: LongitudinalRules):
        self.safe_gate = safe_gate
        self.rules = rules
        self._downloads = BoundedSemaphore(2)

    def generate(self, access: UserDataAccess, id: UUID, *, by_session: bool = False) -> bytes:
        if not self._downloads.acquire(blocking=False):
            raise ReportBusyError
        try:
            return self._generate(access, id, by_session=by_session)
        finally:
            self._downloads.release()

    def _generate(self, access: UserDataAccess, id: UUID, *, by_session: bool) -> bytes:
        return self._render(self._compose(access, id, by_session=by_session))

    def _compose(
        self, access: UserDataAccess, id: UUID, *, by_session: bool, synthetic_only: bool = False,
    ) -> ReportData:
        owner, repository = access.user_id, access.repository
        assessment = repository.get_report_assessment(owner, id, by_session=by_session)
        if assessment is None:
            raise RecordNotFoundError("Report not found.")

        generated_at = datetime.now(UTC)
        earlier = repository.list_report_assessments(owner, assessment, ASSESSMENT_LIMIT)
        history = (assessment, *earlier[:ASSESSMENT_LIMIT - 1])
        if synthetic_only:
            history = (assessment, *(row for row in history[1:] if row.movements and all(
                (item.data_mode or (item.conditions.data_mode if item.conditions else None)) == "synthetic"
                for item in row.movements
            )))
        entries, trends = movement_history(history, self.rules.minimum_confidence)
        movements = {row.movement for row in assessment.movements}

        profile = repository.get_profile(owner)
        injuries = repository.list_report_injuries(owner, INJURY_LIMIT + 1)
        lookback = timedelta(days=self.rules.pain_lookback_days)
        since = generated_at - lookback
        pain = repository.list_report_pain(
            owner, generated_at - max(lookback, self.safe_gate.rules.recent_pain_window), generated_at, SYMPTOM_LIMIT + 1,
        )
        recent_pain = tuple(record for record in pain[:SYMPTOM_LIMIT] if record.recorded_at >= since)
        symptoms_truncated = len(pain) > SYMPTOM_LIMIT and pain[SYMPTOM_LIMIT].recorded_at >= since
        symptom_trends = pain_trends(() if symptoms_truncated else recent_pain, generated_at, self.rules)

        # Reuse the safety rules without writing or acknowledging alerts during a download.
        current = independent_alerts(
            owner, pain[:SYMPTOM_LIMIT], injuries[:INJURY_LIMIT], symptom_trends, self.safe_gate, generated_at,
        )
        stored = repository.list_report_alerts(owner, generated_at, ALERT_LIMIT + 1)
        relevant = {row.id: row for row in (*current, *stored)}
        alerts = sorted(relevant.values(), key=lambda row: (
            STATUS_ORDER.index(row.severity), row.created_at, row.id,
        ), reverse=True)
        follow_up = None
        if assessment.safety_status == "urgent":
            follow_up = urgent_decision(assessment.safety_reason_codes).escalation_message
        elif assessment.safety_status == "consult":
            follow_up = CONSULT_ACTION
        elif assessment.safety_status == "caution":
            follow_up = CAUTION_ACTION
        return ReportData(
            assessment=assessment, generated_at=generated_at, profile=profile,
            injuries=injuries[:INJURY_LIMIT],
            symptoms=recent_pain, comparisons=entries[-1].comparisons,
            assessments_by_id={row.session_id: row for row in history},
            movement_trends=tuple(row for row in trends if row.movement in movements),
            symptom_trends=symptom_trends.trends, lookback_days=self.rules.pain_lookback_days,
            minimum_confidence=self.rules.minimum_confidence,
            alerts=tuple(alerts[:ALERT_LIMIT]),
            synthetic=any(
                (row.data_mode or (row.conditions.data_mode if row.conditions else None)) == "synthetic"
                for row in assessment.movements
            ),
            assessment_follow_up=follow_up,
            history_truncated=len(earlier) >= ASSESSMENT_LIMIT,
            injuries_truncated=len(injuries) > INJURY_LIMIT,
            symptoms_truncated=symptoms_truncated,
            alerts_limited=len(alerts) > ALERT_LIMIT or len(pain) > SYMPTOM_LIMIT or len(injuries) > INJURY_LIMIT,
        )

    @staticmethod
    def _render(data: ReportData) -> bytes:
        try:
            return render_pdf(data)
        except Exception as error:
            # ReportLab exceptions may contain fragments of the source document.
            logger.error("Report rendering failed (%s).", type(error).__name__)
            raise ReportGenerationError from None
