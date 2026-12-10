from dataclasses import dataclass
from datetime import datetime
from threading import Lock
from typing import Protocol
from uuid import UUID

from ..longitudinal.schemas import Alert, Assessment, PracticeLog
from .schemas import InjuryRecord, InjuryUpdate, PainRecord, ProfileRecord, ProfileUpdate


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
    def complete_assessment(
        self, user_id: UUID, assessment: Assessment, fingerprint: str, alert: Alert | None,
    ) -> Assessment: ...
    def list_assessments(self, user_id: UUID) -> tuple[Assessment, ...]: ...
    def add_practice(self, user_id: UUID, record: PracticeLog) -> PracticeLog | None: ...
    def list_practice(self, user_id: UUID) -> tuple[PracticeLog, ...]: ...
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
        self._practice: dict[UUID, tuple[UUID, PracticeLog]] = {}
        self._alerts: dict[UUID, dict[UUID, Alert]] = {}
        self._lock = Lock()

    def add_profile(self, user_id: UUID, record: ProfileRecord) -> ProfileRecord | None:
        with self._lock:
            if user_id in self._profiles:
                return None
            self._profiles[user_id] = record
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
            return updated

    def add_injury(self, user_id: UUID, record: InjuryRecord) -> InjuryRecord:
        with self._lock:
            self._injuries.setdefault(user_id, {})[record.id] = record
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
            return updated

    def add_pain(self, user_id: UUID, record: PainRecord) -> PainRecord:
        with self._lock:
            self._pain.setdefault(user_id, []).append(record)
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

    def complete_assessment(
        self, user_id: UUID, assessment: Assessment, fingerprint: str, alert: Alert | None,
    ) -> Assessment:
        with self._lock:
            existing = self._assessments.get(assessment.session_id)
            if existing is not None:
                if existing[:2] != (user_id, fingerprint):
                    raise DuplicateRecordError("This assessment ID is already in use.")
                return existing[2]
            self._assessments[assessment.session_id] = (user_id, fingerprint, assessment)
            if alert is not None:
                self._alerts.setdefault(user_id, {}).setdefault(alert.id, alert)
            return assessment

    def list_assessments(self, user_id: UUID) -> tuple[Assessment, ...]:
        with self._lock:
            return tuple(row for owner, _, row in self._assessments.values() if owner == user_id)

    def add_practice(self, user_id: UUID, record: PracticeLog) -> PracticeLog | None:
        with self._lock:
            existing = self._practice.get(record.id)
            if existing is not None:
                if existing != (user_id, record):
                    raise DuplicateRecordError("This practice record ID is already in use.")
                return existing[1]
            if record.plan_id is not None:
                # Plans generated in demo mode have no persisted IDs.
                return None
            self._practice[record.id] = (user_id, record)
            return record

    def list_practice(self, user_id: UUID) -> tuple[PracticeLog, ...]:
        with self._lock:
            return tuple(row for owner, row in self._practice.values() if owner == user_id)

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
