from datetime import datetime
from typing import Literal, TypeVar
from uuid import UUID

import httpx
from fastapi.encoders import jsonable_encoder
from pydantic import ValidationError

from ..longitudinal.schemas import Alert, Assessment, MovementObservation, PracticeLog
from .assessment_authority import AssessmentIssue, CaptureAction, CaptureAuthority, CaptureReference, IssuanceSnapshot
from .assessment_evidence import AssessmentEvidence, AssessmentSafetyConflict
from .consent import AssessmentConsent, AssessmentConsentState
from .recommendation_schemas import AssessmentReference
from .repository import DuplicateRecordError, RepositoryUnavailableError, ScreeningHistory
from .schemas import InjuryRecord, InjuryUpdate, PainRecord, ProfileRecord, ProfileUpdate, Schema
from .screening_schemas import SafetyDecision
from .service import RecordNotFoundError


Record = TypeVar("Record", bound=Schema)


def read_record(model: type[Record], row: dict) -> Record:
    try:
        return model.model_validate({key: row[key] for key in model.model_fields if key in row})
    except ValidationError:
        raise RepositoryUnavailableError from None


def response_json(response: httpx.Response):
    try:
        return response.json()
    except (ValueError, RecursionError):
        raise RepositoryUnavailableError from None


def row_array(value: object) -> list[dict]:
    if not isinstance(value, list) or any(not isinstance(row, dict) for row in value):
        raise RepositoryUnavailableError
    return value


def error_code(response: httpx.Response) -> str | None:
    payload = response_json(response)
    if isinstance(payload, dict) and isinstance(payload.get("code"), str):
        return payload["code"]
    return None


ASSESSMENT_COLUMNS = (
    "id,report_id,completed_at,analysis_id,observation_status,safety_status,safety_reason_codes,allowed_movements,completion_fingerprint,"
    "movement_results(movement,score,observations)"
)
ALERT_COLUMNS = ("id,session_id,evidence_id,source,severity:safety_status,reason_codes,created_at,"
                 "recommended_next_action:escalation_message,acknowledged_at")


def read_assessment(row: dict) -> Assessment:
    try:
        return _validate_assessment(row)
    except (KeyError, TypeError, ValidationError):
        raise RepositoryUnavailableError from None


def _validate_assessment(row: dict) -> Assessment:
    movements = []
    for result in row_array(row["movement_results"]):
        observations = result["observations"] if row["completion_fingerprint"] is not None else {}
        movements.append(MovementObservation.model_validate({
            **observations, "movement": result["movement"], "score": result["score"],
        }))
    return Assessment(
        session_id=row["id"], completed_at=row["completed_at"], movements=tuple(sorted(movements, key=lambda x: x.movement)),
        report_id=row.get("report_id"),
        analysis_id=row.get("analysis_id"), observation_status=row.get("observation_status"),
        safety_status=row["safety_status"], safety_reason_codes=row["safety_reason_codes"],
        allowed_movements=row["allowed_movements"],
    )


def alert_row(record: Alert) -> dict:
    data = record.model_dump(mode="json", exclude={"severity", "recommended_next_action", "acknowledged_at"})
    return {**data, "safety_status": record.severity, "escalation_message": record.recommended_next_action}


class SupabaseUserIntelligenceRepository:
    """A request-scoped adapter using the verified user's access token and database RLS."""

    def __init__(self, client: httpx.Client, user_id: UUID, writer: httpx.Client | None = None):
        self._client = client
        self._user_id = user_id
        self._writer = writer

    @property
    def can_write_safety_alerts(self) -> bool:
        return self._writer is not None

    def _scope(self, user_id: UUID) -> dict[str, str]:
        if user_id != self._user_id:
            raise PermissionError("Repository access is limited to the authenticated user.")
        return {"user_id": f"eq.{user_id}"}

    def _request(self, method: str, path: str, *, write_longitudinal: bool = False, **kwargs) -> httpx.Response:
        client = self._writer if write_longitudinal else self._client
        if client is None:
            raise RepositoryUnavailableError
        try:
            return client.request(method, f"/rest/v1/{path}", **kwargs)
        except httpx.RequestError:
            raise RepositoryUnavailableError from None

    @staticmethod
    def _require_success(response: httpx.Response) -> None:
        if not response.is_success:
            raise RepositoryUnavailableError

    def record_assessment_consent(self, user_id: UUID, choice: AssessmentConsent) -> None:
        self._scope(user_id)
        response = self._request(
            "POST", "rpc/safemove_record_assessment_consent", json=choice.model_dump(mode="json"),
        )
        if response.status_code == 409 and error_code(response) == "PT409":
            reason = response_json(response).get("message")
            supported = ("consent_request_conflict", "consent_policy_changed", "consent_profile_required")
            raise AssessmentSafetyConflict(reason if reason in supported else "stale_consent")
        self._require_success(response)

    def assessment_consent_state(self, user_id: UUID, data_mode: str) -> AssessmentConsentState:
        self._scope(user_id)
        response = self._request("POST", "rpc/safemove_assessment_consent_state", json={"data_mode": data_mode})
        self._require_success(response)
        try:
            return AssessmentConsentState.model_validate(response_json(response))
        except ValidationError:
            raise RepositoryUnavailableError from None

    def _authority_rpc(self, user_id: UUID, name: str, **params):
        self._scope(user_id)
        response = self._request(
            "POST", f"rpc/{name}", write_longitudinal=True, json={"owner_id": str(user_id), **params},
        )
        if response.status_code == 404 and error_code(response) == "PT404":
            raise RecordNotFoundError("Assessment capture is unavailable.")
        if response.status_code == 409 and error_code(response) == "PT409":
            reason = response_json(response).get("message")
            supported = ("consent_required", "session_stopped", "attempt_used")
            raise AssessmentSafetyConflict(reason if reason in supported else "stale_safety")
        self._require_success(response)
        return response

    def get_issuance_snapshot(self, user_id: UUID) -> IssuanceSnapshot | None:
        data = response_json(self._authority_rpc(user_id, "safemove_assessment_issuance_snapshot"))
        try:
            return None if data is None else IssuanceSnapshot.model_validate(data)
        except ValidationError:
            raise RepositoryUnavailableError from None

    def issue_assessment(
        self, user_id: UUID, snapshot: IssuanceSnapshot | None, request: AssessmentIssue, safety: SafetyDecision,
    ) -> CaptureAuthority | None:
        allowed = safety.status in ("eligible", "caution") and request.movement in safety.allowed_movements
        if snapshot is None and safety.status != "urgent":
            if allowed:
                raise AssessmentSafetyConflict("stale_safety")
            return None
        intake = request.safety_intake.model_dump(mode="json")
        clearance = intake["professional_clearance"]
        if clearance is not None:
            clearance["restricted_movements"].sort()
        data = response_json(self._authority_rpc(
            user_id, "safemove_issue_squat_assessment",
            safety_revision=snapshot.safety_revision if snapshot else None,
            consent_event_id=snapshot.consent_event_id if snapshot else None,
            intake=intake, decision=safety.model_dump(mode="json"),
        ))
        try:
            if allowed:
                return CaptureAuthority.model_validate(data)
            if data is not None:
                raise RepositoryUnavailableError
            return None
        except ValidationError:
            raise RepositoryUnavailableError from None

    def transition_capture(
        self, user_id: UUID, reference: CaptureReference, action: CaptureAction | Literal["check"],
    ) -> None:
        self._authority_rpc(
            user_id, "safemove_assessment_capture", reference=reference.model_dump(mode="json"), action=action,
        )

    def _insert(self, table: str, user_id: UUID, record: Schema) -> httpx.Response:
        self._scope(user_id)
        data = record.model_dump(mode="json", exclude={"id", "recorded_at"})
        return self._request(
            "POST", table, json={**data, "user_id": str(user_id)},
            params={"select": ",".join(type(record).model_fields)},
            headers={"Prefer": "return=representation"},
        )

    def _inserted(self, model: type[Record], response: httpx.Response) -> Record:
        self._require_success(response)
        rows = row_array(response_json(response))
        if len(rows) != 1:
            raise RepositoryUnavailableError
        return read_record(model, rows[0])

    def _one(
        self, model: type[Record], table: str, filters: dict[str, str], changes: dict | None = None,
    ) -> Record | None:
        params = {**filters, "select": ",".join(model.model_fields)}
        if changes:
            response = self._request(
                "PATCH", table, params=params, json=jsonable_encoder(changes),
                headers={"Prefer": "return=representation"},
            )
        else:
            response = self._request("GET", table, params={**params, "limit": 1})
        self._require_success(response)
        rows = row_array(response_json(response))
        return read_record(model, rows[0]) if rows else None

    def _list(
        self, model: type[Record], table: str, user_id: UUID, order: str, select: str | None = None,
    ) -> tuple[Record, ...]:
        params = {**self._scope(user_id), "select": select or ",".join(model.model_fields), "order": order}
        return tuple(read_record(model, row) for row in self._rows(table, params))

    def _rows(self, table: str, params: dict[str, str], *, limit: int | None = None):
        offset = 0
        # PostgREST can cap each response at a project-configured size.
        while limit is None or offset < limit:
            page = {**params, "offset": offset}
            if limit is not None:
                page["limit"] = limit - offset
            response = self._request("GET", table, params=page)
            self._require_success(response)
            rows = row_array(response_json(response))
            if limit is not None and len(rows) > limit - offset:
                raise RepositoryUnavailableError
            if not rows:
                return
            yield from rows
            offset += len(rows)

    def add_profile(self, user_id: UUID, record: ProfileRecord) -> ProfileRecord | None:
        response = self._insert("user_profiles", user_id, record)
        if response.status_code == 409 and error_code(response) == "23505":
            return None
        return self._inserted(ProfileRecord, response)

    def get_profile(self, user_id: UUID) -> ProfileRecord | None:
        return self._one(ProfileRecord, "user_profiles", self._scope(user_id))

    def update_profile(self, user_id: UUID, changes: ProfileUpdate) -> ProfileRecord | None:
        return self._one(ProfileRecord, "user_profiles", self._scope(user_id), changes)

    def add_injury(self, user_id: UUID, record: InjuryRecord) -> InjuryRecord:
        return self._inserted(InjuryRecord, self._insert("injury_history", user_id, record))

    def list_injuries(self, user_id: UUID) -> tuple[InjuryRecord, ...]:
        return self._list(InjuryRecord, "injury_history", user_id, "created_at.asc,id.asc")

    def update_injury(self, user_id: UUID, injury_id: UUID, changes: InjuryUpdate) -> InjuryRecord | None:
        filters = {**self._scope(user_id), "id": f"eq.{injury_id}"}
        return self._one(InjuryRecord, "injury_history", filters, changes)

    def add_pain(self, user_id: UUID, record: PainRecord) -> PainRecord:
        return self._inserted(PainRecord, self._insert("pain_logs", user_id, record))

    def list_pain(self, user_id: UUID) -> tuple[PainRecord, ...]:
        return self._list(PainRecord, "pain_logs", user_id, "recorded_at.desc,id.asc")

    def screening_history(self, user_id: UUID, since: datetime) -> ScreeningHistory:
        self._scope(user_id)
        # This RPC derives ownership from auth.uid() and reads all three inputs in one snapshot.
        response = self._request("POST", "rpc/safemove_screening_history", json={"since": since.isoformat()})
        self._require_success(response)
        data = response_json(response)
        if not isinstance(data, dict) or not {"profile", "injuries", "recent_pain"} <= data.keys():
            raise RepositoryUnavailableError
        if data["profile"] is not None and not isinstance(data["profile"], dict):
            raise RepositoryUnavailableError
        return ScreeningHistory(
            profile=read_record(ProfileRecord, data["profile"]) if data["profile"] is not None else None,
            injuries=tuple(read_record(InjuryRecord, row) for row in row_array(data["injuries"])),
            recent_pain=tuple(read_record(PainRecord, row) for row in row_array(data["recent_pain"])),
        )

    def get_assessment_evidence(self, user_id: UUID, reference: AssessmentReference) -> AssessmentEvidence | None:
        self._scope(user_id)
        response = self._request(
            "POST", "rpc/safemove_squat_evidence", write_longitudinal=True,
            json={"owner_id": str(user_id), "reference": reference.model_dump(mode="json")},
        )
        self._require_success(response)
        data = response_json(response)
        if data is None:
            return None
        try:
            evidence = AssessmentEvidence.model_validate(data)
        except ValidationError:
            raise RepositoryUnavailableError from None
        return evidence if evidence.matches(user_id, reference) else None

    def complete_trusted_assessment(
        self, user_id: UUID, reference: AssessmentReference, assessment: Assessment, fingerprint: str,
        alert: Alert | None,
    ) -> Assessment:
        filters = self._scope(user_id)
        response = self._request(
            "POST", "rpc/safemove_complete_trusted_squat", write_longitudinal=True,
            json={
                "owner_id": str(user_id), "reference": reference.model_dump(mode="json"),
                "assessment": assessment.model_dump(mode="json"),
                "fingerprint": fingerprint, "alert": alert_row(alert) if alert else None,
            },
        )
        if response.status_code == 409:
            code = error_code(response)
            if code == "23505":
                raise DuplicateRecordError("This assessment or its screening alert is already in use.")
            if code == "PT409":
                reason = response_json(response).get("message")
                raise AssessmentSafetyConflict("session_stopped" if reason == "session_stopped" else "stale_safety")
        self._require_success(response)
        response = self._request("GET", "assessment_sessions", params={
            **filters, "id": f"eq.{assessment.session_id}", "select": ASSESSMENT_COLUMNS,
        })
        self._require_success(response)
        rows = row_array(response_json(response))
        if not rows:
            raise RepositoryUnavailableError
        return read_assessment(rows[0])

    def list_assessments(self, user_id: UUID) -> tuple[Assessment, ...]:
        params = {**self._scope(user_id), "select": ASSESSMENT_COLUMNS,
                  "completed_at": "not.is.null", "order": "completed_at.asc,id.asc"}
        return tuple(read_assessment(row) for row in self._rows("assessment_sessions", params))

    def get_report_assessment(self, user_id: UUID, id: UUID, *, by_session: bool = False) -> Assessment | None:
        field = "id" if by_session else "report_id"
        response = self._request("GET", "assessment_sessions", params={
            **self._scope(user_id), field: f"eq.{id}", "completed_at": "not.is.null",
            "select": ASSESSMENT_COLUMNS, "limit": 1,
        })
        self._require_success(response)
        rows = row_array(response_json(response))
        if not rows:
            return None
        assessment = read_assessment(rows[0])
        if (assessment.session_id if by_session else assessment.report_id) != id:
            raise RepositoryUnavailableError
        return assessment

    def list_report_assessments(self, user_id: UUID, anchor: Assessment, limit: int) -> tuple[Assessment, ...]:
        completed = anchor.completed_at.isoformat()
        params = {
            **self._scope(user_id), "select": ASSESSMENT_COLUMNS, "order": "completed_at.desc,id.desc",
            "completed_at": f"lte.{completed}",
            "or": f"(completed_at.lt.{completed},and(completed_at.eq.{completed},id.lt.{anchor.session_id}))",
        }
        return tuple(read_assessment(row) for row in self._rows("assessment_sessions", params, limit=limit))

    def list_report_injuries(self, user_id: UUID, limit: int) -> tuple[InjuryRecord, ...]:
        params = {**self._scope(user_id), "select": ",".join(InjuryRecord.model_fields), "order": "injury_date.desc,id.desc"}
        return tuple(read_record(InjuryRecord, row) for row in self._rows("injury_history", params, limit=limit))

    def list_report_pain(
        self, user_id: UUID, since: datetime, through: datetime, limit: int,
    ) -> tuple[PainRecord, ...]:
        params = {
            **self._scope(user_id), "select": ",".join(PainRecord.model_fields), "order": "recorded_at.desc,id.asc",
            "and": f"(recorded_at.gte.{since.isoformat()},recorded_at.lte.{through.isoformat()})",
        }
        return tuple(read_record(PainRecord, row) for row in self._rows("pain_logs", params, limit=limit))

    def list_report_alerts(self, user_id: UUID, through: datetime, limit: int) -> tuple[Alert, ...]:
        params = {
            **self._scope(user_id), "select": ALERT_COLUMNS, "order": "safety_status.desc,created_at.desc,id.desc",
            "acknowledged_at": "is.null", "created_at": f"lte.{through.isoformat()}",
        }
        return tuple(read_record(Alert, row) for row in self._rows("safety_alerts", params, limit=limit))

    def add_practice(self, user_id: UUID, record: PracticeLog) -> PracticeLog | None:
        filters = self._scope(user_id)
        if record.plan_id is not None:
            return None
        response = self._request(
            "POST", "progress_records", write_longitudinal=True,
            json={"user_id": str(user_id), **record.model_dump(mode="json")},
        )
        if response.status_code == 409:
            code = error_code(response)
            if code == "23505":
                existing = self._one(PracticeLog, "progress_records", {**filters, "id": f"eq.{record.id}"})
                if existing == record:
                    return existing
                raise DuplicateRecordError("This practice record ID is already in use.")
        self._require_success(response)
        return record

    def list_practice(self, user_id: UUID) -> tuple[PracticeLog, ...]:
        return self._list(PracticeLog, "progress_records", user_id, "recorded_at.asc,id.asc")

    def list_plan_practice(self, user_id: UUID) -> tuple[PracticeLog, ...]:
        owner = str(user_id)
        fields = ",".join(PracticeLog.model_fields)
        params = {
            **self._scope(user_id), "plan_id": "not.is.null", "order": "recorded_at.asc,id.asc",
            "select": (
                f"{fields},user_id,practice_plans!inner(id,user_id,created_at,"
                "recommendations!inner(user_id,movement,safety_status,created_at,"
                "assessment_sessions!inner(user_id,analysis_id,observation_status,safety_status,"
                "allowed_movements,completed_at)))"
            ),
        }
        records = []
        for row in self._rows("progress_records", params):
            # Embedded relationships follow the composite owner-scoped FKs.
            # Independently validate every level before counting historical adherence.
            if row.get("user_id") != owner:
                continue
            plan = row.get("practice_plans")
            recommendation = plan.get("recommendations") if isinstance(plan, dict) else None
            assessment = recommendation.get("assessment_sessions") if isinstance(recommendation, dict) else None
            if not all(isinstance(item, dict) and item.get("user_id") == owner
                       for item in (plan, recommendation, assessment)):
                continue
            record = read_record(PracticeLog, row)
            allowed = assessment.get("allowed_movements")
            if (record.plan_id is None or str(record.plan_id) != plan.get("id") or record.movement is None
                    or record.movement != recommendation.get("movement") or not isinstance(allowed, list)
                    or record.movement not in allowed or assessment.get("observation_status") != "measured"
                    or recommendation.get("safety_status") not in ("eligible", "caution")
                    or recommendation["safety_status"] != assessment.get("safety_status")):
                continue
            try:
                analysis_id = UUID(assessment["analysis_id"])
                chain_times = tuple(datetime.fromisoformat(value) for value in (
                    assessment["completed_at"], recommendation["created_at"], plan["created_at"],
                ))
            except (KeyError, TypeError, ValueError, AttributeError):
                continue
            if analysis_id.int and all(value.utcoffset() is not None for value in chain_times) and (
                chain_times[0] <= chain_times[1] <= chain_times[2] <= record.recorded_at
            ):
                records.append(record)
        return tuple(records)

    def add_alerts(self, user_id: UUID, records: tuple[Alert, ...]) -> None:
        self._scope(user_id)
        if records:
            response = self._request(
                "POST", "safety_alerts", write_longitudinal=True, params={"on_conflict": "id"},
                json=[{"user_id": str(user_id), **alert_row(record)} for record in records],
                headers={"Prefer": "resolution=ignore-duplicates"},
            )
            self._require_success(response)

    def list_alerts(self, user_id: UUID) -> tuple[Alert, ...]:
        return self._list(Alert, "safety_alerts", user_id, "created_at.desc,id.asc", ALERT_COLUMNS)

    def acknowledge_alert(self, user_id: UUID, alert_id: UUID, at: datetime) -> Alert | None:
        params = {**self._scope(user_id), "id": f"eq.{alert_id}", "select": ALERT_COLUMNS}
        response = self._request(
            "PATCH", "safety_alerts", write_longitudinal=True, params={**params, "acknowledged_at": "is.null"},
            json={"acknowledged_at": at.isoformat()}, headers={"Prefer": "return=representation"},
        )
        self._require_success(response)
        rows = row_array(response_json(response))
        if not rows:
            response = self._request("GET", "safety_alerts", params=params)
            self._require_success(response)
            rows = row_array(response_json(response))
        return read_record(Alert, rows[0]) if rows else None
