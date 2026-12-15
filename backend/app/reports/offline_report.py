"""Synthetic DOC-CONNECT composition. No route or persistence wiring."""

from dataclasses import replace
from datetime import UTC, datetime
from uuid import UUID

from ..integrations.offline_coaching import AUTHORITY_ERRORS
from ..longitudinal.offline_recovery import SyntheticWearables, review_wearables
from ..longitudinal.practice_review import review_practice_plan
from ..longitudinal.analysis import summarize_practice
from ..personalization.assessment_authority import IssuanceSnapshot
from ..personalization.assessment_evidence import AssessmentEvidence
from ..personalization.data_access import UserDataAccess
from ..personalization.recommendation_schemas import AssessmentReference, GuidanceRequest
from ..personalization.recommendations import MovementGuidance
from ..personalization.schemas import Movement
from ..personalization.service import RecordNotFoundError
from .service import ReportBusyError, ReportGenerationError, ReportService


class OfflineReport(ReportService):
    def generate_offline(
        self, access: UserDataAccess, report_id: UUID, *,
        wearable_source: SyntheticWearables | None = None,
        guidance: MovementGuidance | None = None, assessment_ref: AssessmentReference | None = None,
        attempt_id: UUID | None = None,
        baseline_session_id: UUID | None = None,
    ) -> bytes:
        if not self._downloads.acquire(blocking=False):
            raise ReportBusyError
        try:
            return self._review(access, report_id, wearable_source, guidance, assessment_ref, attempt_id, baseline_session_id)
        finally:
            self._downloads.release()

    def _review(self, access, report_id, source, guidance, reference, attempt_id, baseline_session_id):
        anchor = access.repository.get_report_assessment(access.user_id, report_id)
        if anchor is None or anchor.report_id != report_id or not anchor.movements or any(
            (row.data_mode or (row.conditions.data_mode if row.conditions else None)) != "synthetic"
            for row in anchor.movements
        ):
            raise RecordNotFoundError("Report not found.")
        historical = self._compose(access, report_id, by_session=False, synthetic_only=True)
        if historical.assessment != anchor:
            raise RecordNotFoundError("Report not found.")

        def check_report():
            current = access.repository.get_report_assessment(access.user_id, report_id)
            if current != anchor:
                raise RecordNotFoundError("Report not found.")

        def read_optional():
            wearable = review_wearables(source, access.user_id, datetime.now(UTC)) if source is not None else None
            practice = None
            authority = None
            if (
                guidance is not None and guidance.screening.repository is access.repository
                and attempt_id is not None and baseline_session_id is not None
                and reference is not None and reference.data_mode == "synthetic"
                and reference.session_id == anchor.session_id and reference.analysis_id == anchor.analysis_id
                and anchor.analysis_id is not None and Movement.SQUAT in anchor.allowed_movements
                and anchor.safety_status in ("eligible", "caution")
            ):
                practice, authority = self._read_practice(
                    access, guidance, reference, attempt_id, baseline_session_id,
                )
            return wearable, practice, authority

        def read_boundary():
            check_report()
            wearable_snapshot = source.read(access.user_id) if source is not None else None
            if wearable_snapshot is not None and (
                wearable_snapshot.owner_id != access.user_id
                or type(wearable_snapshot.revision) is not int or wearable_snapshot.revision < 1
            ):
                raise ReportGenerationError
            assessment_state = None
            if reference is not None:
                if (
                    guidance is None or guidance.screening.repository is not access.repository
                    or reference.data_mode != "synthetic" or reference.session_id != anchor.session_id
                    or reference.analysis_id is None or reference.analysis_id != anchor.analysis_id
                    or attempt_id is None
                ):
                    raise ReportGenerationError
                assessment_state = self._read_assessment_state(access, guidance, reference, attempt_id)
            check_report()
            return assessment_state, wearable_snapshot

        initial_boundary = read_boundary()
        before = read_optional()
        wearable, practice, _ = before
        adherence = summarize_practice(access.repository.list_plan_practice(access.user_id))
        lines = []
        if adherence.logged_sessions:
            lines.append(f"Historical verified practice logs: {adherence.logged_sessions}.")
        if wearable is not None:
            lines.extend(
                f"Synthetic {row.metric.replace('_', ' ')} ({row.source}): "
                f"{row.value:g} {row.unit}, observed {row.end.astimezone(UTC).isoformat()}."
                for row in wearable.current
            )
            if wearable.missing:
                lines.append("Unavailable wearable measurements: " + ", ".join(wearable.missing) + ".")
            if wearable.workload.recent_seconds is not None:
                lines.append(f"Synthetic recorded workout exposure, recent 7 days: {wearable.workload.recent_seconds:g} seconds.")
        if practice is not None:
            lines.append("Currently eligible for continued review: " +
                         ", ".join(activity.practice_id for activity in practice.activities) +
                         ". Repeat SAFE-GATE before starting or changing practice.")

        document = self._render(replace(historical, offline_context=tuple(lines)))
        final_boundary = read_boundary()
        current = read_optional()
        if read_boundary() != final_boundary:
            raise ReportGenerationError
        if final_boundary == initial_boundary and current == before:
            return document
        if wearable is None and practice is None:
            raise ReportGenerationError

        # Capture actual revisions even when withdrawal already removed
        # eligibility. There is exactly one historical-only regeneration.
        before_regeneration = read_boundary()
        if before_regeneration != final_boundary:
            raise ReportGenerationError
        document = self._render(historical)
        if read_boundary() != before_regeneration:
            raise ReportGenerationError
        return document

    @staticmethod
    def _read_assessment_state(access, guidance, reference, attempt_id):
        owner, repository = access.user_id, access.repository
        read_issuance = getattr(repository, "get_issuance_snapshot", None)
        if not callable(read_issuance):
            raise ReportGenerationError

        def issuance():
            value = read_issuance(owner)
            if not isinstance(value, IssuanceSnapshot):
                raise ReportGenerationError
            # A null event is a valid recorded absence of current consent.
            checked = IssuanceSnapshot.model_validate(dict(value), strict=True)
            if checked.consent_event_id is not None and checked.consent_event_id < 1:
                raise ReportGenerationError
            return checked

        try:
            before = issuance()
            value = repository.get_assessment_evidence(owner, reference)
            if not isinstance(value, AssessmentEvidence):
                raise ReportGenerationError
            evidence = AssessmentEvidence.model_validate(value.model_dump(warnings=False), strict=True)
            # Both RPCs read the owner's current revision, distinct from the
            # historical revision recorded when the authorization was issued.
            if (
                evidence.current_revision != before.safety_revision or not evidence.matches(owner, reference)
                or evidence.analysis is None or evidence.analysis.attempt_id != attempt_id
                or evidence.analysis.protocol != "bodyweight_v1" or evidence.analysis.source != "synthetic_fixture"
            ):
                raise ReportGenerationError
            safety = guidance.screening.check(owner, evidence.authorization.safety_intake)
            if issuance() != before or repository.get_assessment_evidence(owner, reference) != evidence:
                raise ReportGenerationError
            expired = datetime.now(UTC) >= evidence.authorization.expires_at
            return before, evidence, expired, safety
        except AUTHORITY_ERRORS:
            raise ReportGenerationError from None

    def _read_practice(self, access, guidance, reference, attempt_id, baseline_session_id):
        try:
            before = self._read_assessment_state(access, guidance, reference, attempt_id)
            issuance, evidence, expired, safety = before
            if (
                issuance.consent_event_id is None or expired or evidence.authorization.state != "active"
                or evidence.authorization.safety_revision != evidence.current_revision
                or evidence.analysis.protocol != "bodyweight_v1" or evidence.analysis.source != "synthetic_fixture"
                or evidence.analysis.outcome != "measured"
                or safety.status not in ("eligible", "caution") or Movement.SQUAT not in safety.allowed_movements
            ):
                return None, None
            request = GuidanceRequest(**reference.model_dump())
            review = review_practice_plan(guidance, access.user_id, request, baseline_session_id)
            after = self._read_assessment_state(access, guidance, reference, attempt_id)
        except AUTHORITY_ERRORS:
            return None, None
        if before == after and review.state == "continue_existing_practice":
            return review.plan, after
        return None, None
