from dataclasses import dataclass
from datetime import UTC, datetime
from heapq import nlargest
from threading import Lock
from typing import Protocol
from uuid import UUID, uuid4

from ..longitudinal.schemas import Alert, Assessment, PracticeLog
from .assessment_evidence import AssessmentEvidence, AssessmentSafetyConflict, SquatAuthorization, SquatResult
from .recommendation_schemas import AssessmentReference
from .schemas import InjuryRecord, InjuryUpdate, PainRecord, ProfileRecord, ProfileUpdate
from .screening_schemas import STATUS_ORDER


class RepositoryUnavailableError(Exception):
    pass


class DuplicateRecordError(Exception):
    pass


@dataclass(frozen=True)
class ScreeningHistory:
    profile: ProfileRecord | None
    injuries: tuple[InjuryRecord, ...]
    recent_pain: tuple[PainRecord, ...]


class UserIntelligenceRepository(Protocol):
    @property
    def can_write_safety_alerts(self) -> bool: ...

    def add_profile(self, user_id: UUID, record: ProfileRecord) -> ProfileRecord | None: ...
    def get_profile(self, user_id: UUID) -> ProfileRecord | None: ...
    def update_profile(self, user_id: UUID, changes: ProfileUpdate) -> ProfileRecord | None: ...
    def add_injury(self, user_id: UUID, record: InjuryRecord) -> InjuryRecord: ...
    def list_injuries(self, user_id: UUID) -> tuple[InjuryRecord, ...]: ...
    def update_injury(
        self, user_id: UUID, injury_id: UUID, changes: InjuryUpdate
    ) -> InjuryRecord | None: ...
    def add_pain(self, user_id: UUID, record: PainRecord) -> PainRecord: ...
    def list_pain(self, user_id: UUID) -> tuple[PainRecord, ...]: ...
    def screening_history(self, user_id: UUID, since: datetime) -> ScreeningHistory: ...
    def get_assessment_evidence(self, user_id: UUID, reference: AssessmentReference) -> AssessmentEvidence | None: ...
    def complete_trusted_assessment(
        self, user_id: UUID, reference: AssessmentReference, assessment: Assessment, fingerprint: str,
        alert: Alert | None,
    ) -> Assessment: ...
    def list_assessments(self, user_id: UUID) -> tuple[Assessment, ...]: ...
    def get_report_assessment(self, user_id: UUID, id: UUID, *, by_session: bool = False) -> Assessment | None: ...
    def list_report_assessments(self, user_id: UUID, anchor: Assessment, limit: int) -> tuple[Assessment, ...]: ...
    def list_report_injuries(self, user_id: UUID, limit: int) -> tuple[InjuryRecord, ...]: ...
    def list_report_pain(
        self, user_id: UUID, since: datetime, through: datetime, limit: int,
    ) -> tuple[PainRecord, ...]: ...
    def list_report_alerts(self, user_id: UUID, through: datetime, limit: int) -> tuple[Alert, ...]: ...
    def add_practice(self, user_id: UUID, record: PracticeLog) -> PracticeLog | None: ...
    def list_practice(self, user_id: UUID) -> tuple[PracticeLog, ...]: ...
    def list_plan_practice(self, user_id: UUID) -> tuple[PracticeLog, ...]: ...
    def add_alerts(self, user_id: UUID, records: tuple[Alert, ...]) -> None: ...
    def list_alerts(self, user_id: UUID) -> tuple[Alert, ...]: ...
    def acknowledge_alert(self, user_id: UUID, alert_id: UUID, at: datetime) -> Alert | None: ...


class InMemoryUserIntelligenceRepository:
    can_write_safety_alerts = True

    def __init__(self):
        self._profiles: dict[UUID, ProfileRecord] = {}
        self._injuries: dict[UUID, dict[UUID, InjuryRecord]] = {}
        self._pain: dict[UUID, list[PainRecord]] = {}
        self._assessments: dict[UUID, tuple[UUID, str, Assessment]] = {}
        self._report_sessions: dict[UUID, UUID] = {}
        self._practice: dict[UUID, tuple[UUID, PracticeLog]] = {}
        self._alerts: dict[UUID, dict[UUID, Alert]] = {}
        self._safety_revisions: dict[UUID, int] = {}
        self._authorizations: dict[UUID, SquatAuthorization] = {}
        self._squat_results: dict[UUID, SquatResult] = {}
        self._lock = Lock()

    def _bump_safety_revision(self, user_id: UUID) -> None:
        self._safety_revisions[user_id] = self._safety_revisions.get(user_id, 0) + 1

    def add_profile(self, user_id: UUID, record: ProfileRecord) -> ProfileRecord | None:
        with self._lock:
            if user_id in self._profiles:
                return None
            self._profiles[user_id] = record
            self._bump_safety_revision(user_id)
            return record

    def get_profile(self, user_id: UUID) -> ProfileRecord | None:
        with self._lock:
            return self._profiles.get(user_id)

    def update_profile(self, user_id: UUID, changes: ProfileUpdate) -> ProfileRecord | None:
        with self._lock:
            current = self._profiles.get(user_id)
            if current is None:
                return None
            updated = current.model_copy(update=changes)
            self._profiles[user_id] = updated
            self._bump_safety_revision(user_id)
            return updated

    def add_injury(self, user_id: UUID, record: InjuryRecord) -> InjuryRecord:
        with self._lock:
            self._injuries.setdefault(user_id, {})[record.id] = record
            self._bump_safety_revision(user_id)
            return record

    def list_injuries(self, user_id: UUID) -> tuple[InjuryRecord, ...]:
        with self._lock:
            return tuple(self._injuries.get(user_id, {}).values())

    def update_injury(
        self, user_id: UUID, injury_id: UUID, changes: InjuryUpdate
    ) -> InjuryRecord | None:
        with self._lock:
            injuries = self._injuries.get(user_id)
            if injuries is None or injury_id not in injuries:
                return None
            updated = injuries[injury_id].model_copy(update=changes)
            injuries[injury_id] = updated
            self._bump_safety_revision(user_id)
            return updated

    def add_pain(self, user_id: UUID, record: PainRecord) -> PainRecord:
        with self._lock:
            self._pain.setdefault(user_id, []).append(record)
            self._bump_safety_revision(user_id)
            return record

    def list_pain(self, user_id: UUID) -> tuple[PainRecord, ...]:
        with self._lock:
            return tuple(self._pain.get(user_id, ()))

    def screening_history(self, user_id: UUID, since: datetime) -> ScreeningHistory:
        with self._lock:
            return ScreeningHistory(
                profile=self._profiles.get(user_id),
                injuries=tuple(self._injuries.get(user_id, {}).values()),
                recent_pain=tuple(
                    record for record in self._pain.get(user_id, ()) if record.recorded_at >= since
                ),
            )

    def seed_squat_evidence(self, authorization: SquatAuthorization, analysis: SquatResult | None) -> None:
        """Provision synthetic test/demo records from server code."""
        if authorization.data_mode != "synthetic":
            raise ValueError("The in-memory repository accepts synthetic evidence only.")
        with self._lock:
            owner = authorization.user_id
            if analysis is not None and not AssessmentEvidence(
                authorization=authorization, current_revision=self._safety_revisions.get(owner), analysis=analysis,
            ).matches(owner, analysis):
                raise ValueError("The synthetic analysis does not belong to the authorization.")
            prior = self._authorizations.get(authorization.session_id)
            if prior is not None and prior != authorization:
                raise DuplicateRecordError("The authorization already exists.")
            if analysis is not None and analysis.analysis_id in self._squat_results:
                raise DuplicateRecordError("The analysis already exists.")
            self._authorizations[authorization.session_id] = authorization
            if analysis is not None:
                self._squat_results[analysis.analysis_id] = analysis

    def get_assessment_evidence(self, user_id: UUID, reference: AssessmentReference) -> AssessmentEvidence | None:
        with self._lock:
            return self._get_assessment_evidence(user_id, reference)

    def _get_assessment_evidence(self, user_id: UUID, reference: AssessmentReference) -> AssessmentEvidence | None:
        authorization = self._authorizations.get(reference.session_id)
        if authorization is None:
            return None
        evidence = AssessmentEvidence(
            authorization=authorization, current_revision=self._safety_revisions.get(user_id),
            analysis=self._squat_results.get(reference.analysis_id) if reference.analysis_id else None,
        )
        return evidence if evidence.matches(user_id, reference) else None

    def complete_trusted_assessment(
        self, user_id: UUID, reference: AssessmentReference, assessment: Assessment, fingerprint: str,
        alert: Alert | None,
    ) -> Assessment:
        with self._lock:
            evidence = self._get_assessment_evidence(user_id, reference)
            conflict = evidence.safety_conflict(datetime.now(UTC)) if evidence else "stale_safety"
            if conflict:
                raise AssessmentSafetyConflict(conflict)
            return self._complete_assessment(user_id, assessment, fingerprint, alert)

    def complete_assessment(
        self, user_id: UUID, assessment: Assessment, fingerprint: str, alert: Alert | None,
    ) -> Assessment:
        """Seed historical assessments for offline reports and tests."""
        with self._lock:
            return self._complete_assessment(user_id, assessment, fingerprint, alert)

    def _complete_assessment(
        self, user_id: UUID, assessment: Assessment, fingerprint: str, alert: Alert | None,
    ) -> Assessment:
        existing = self._assessments.get(assessment.session_id)
        if existing is not None:
            if existing[:2] != (user_id, fingerprint):
                raise DuplicateRecordError("This assessment ID is already in use.")
            return existing[2]
        if alert is not None and any(alert.id in records for records in self._alerts.values()):
            raise DuplicateRecordError("This screening alert ID is already in use.")
        report_id = uuid4()
        assessment = assessment.model_copy(update={"report_id": report_id})
        self._assessments[assessment.session_id] = (user_id, fingerprint, assessment)
        self._report_sessions[report_id] = assessment.session_id
        if alert is not None:
            self._alerts.setdefault(user_id, {})[alert.id] = alert
        return assessment

    def list_assessments(self, user_id: UUID) -> tuple[Assessment, ...]:
        with self._lock:
            return tuple(row for owner, _, row in self._assessments.values() if owner == user_id)

    def get_report_assessment(self, user_id: UUID, id: UUID, *, by_session: bool = False) -> Assessment | None:
        with self._lock:
            row = self._assessments.get(id if by_session else self._report_sessions.get(id))
            return row[2] if row is not None and row[0] == user_id else None

    def list_report_assessments(self, user_id: UUID, anchor: Assessment, limit: int) -> tuple[Assessment, ...]:
        with self._lock:
            return tuple(nlargest(limit, (
                row for owner, _, row in self._assessments.values()
                if owner == user_id and (row.completed_at, row.session_id) < (anchor.completed_at, anchor.session_id)
            ), key=lambda row: (row.completed_at, row.session_id)))

    def list_report_injuries(self, user_id: UUID, limit: int) -> tuple[InjuryRecord, ...]:
        with self._lock:
            rows = self._injuries.get(user_id, {}).values()
            return tuple(nlargest(limit, rows, key=lambda row: (row.injury_date, row.id)))

    def list_report_pain(
        self, user_id: UUID, since: datetime, through: datetime, limit: int,
    ) -> tuple[PainRecord, ...]:
        with self._lock:
            rows = (row for row in self._pain.get(user_id, ()) if since <= row.recorded_at <= through)
            return tuple(nlargest(limit, rows, key=lambda row: (row.recorded_at, -row.id.int)))

    def list_report_alerts(self, user_id: UUID, through: datetime, limit: int) -> tuple[Alert, ...]:
        with self._lock:
            rows = (row for row in self._alerts.get(user_id, {}).values()
                    if row.acknowledged_at is None and row.created_at <= through)
            return tuple(nlargest(limit, rows, key=lambda row: (
                STATUS_ORDER.index(row.severity), row.created_at, row.id,
            )))

    def add_practice(self, user_id: UUID, record: PracticeLog) -> PracticeLog | None:
        if record.plan_id is not None:
            return None
        with self._lock:
            existing = self._practice.get(record.id)
            if existing is not None:
                if existing != (user_id, record):
                    raise DuplicateRecordError("This practice record ID is already in use.")
                return existing[1]
            self._practice[record.id] = (user_id, record)
            return record

    def list_practice(self, user_id: UUID) -> tuple[PracticeLog, ...]:
        with self._lock:
            return tuple(row for owner, row in self._practice.values() if owner == user_id)

    def list_plan_practice(self, user_id: UUID) -> tuple[PracticeLog, ...]:
        # The fixture repository has no persisted recommendation/plan lineage.
        return ()

    def add_alerts(self, user_id: UUID, records: tuple[Alert, ...]) -> None:
        with self._lock:
            stored = self._alerts.setdefault(user_id, {})
            for record in records:
                stored.setdefault(record.id, record)

    def list_alerts(self, user_id: UUID) -> tuple[Alert, ...]:
        with self._lock:
            return tuple(self._alerts.get(user_id, {}).values())

    def acknowledge_alert(self, user_id: UUID, alert_id: UUID, at: datetime) -> Alert | None:
        with self._lock:
            alerts = self._alerts.get(user_id, {})
            alert = alerts.get(alert_id)
            if alert is not None and alert.acknowledged_at is None:
                alert = alert.model_copy(update={"acknowledged_at": at})
                alerts[alert_id] = alert
            return alert
