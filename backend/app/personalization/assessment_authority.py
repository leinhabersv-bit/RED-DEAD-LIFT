from typing import Literal
from uuid import UUID

from pydantic import AwareDatetime

from .assessment_evidence import SafetyRevision
from .schemas import Schema
from .screening_schemas import SafetyDecision, SafetyIntake


CaptureAction = Literal["stop", "cancel", "revoke"]


class AssessmentIssue(Schema):
    movement: Literal["squat"]
    variant: Literal["unloaded"]
    protocol: Literal["bodyweight_v1"]
    data_mode: Literal["synthetic"]
    safety_intake: SafetyIntake


class CaptureReference(Schema):
    session_id: UUID
    safety_decision_id: UUID
    attempt_id: UUID
    movement: Literal["squat"]
    protocol: Literal["bodyweight_v1"]
    data_mode: Literal["synthetic"]


class CaptureAuthority(CaptureReference):
    variant: Literal["unloaded"]
    provenance: Literal["synthetic_fixture"]
    expires_at: AwareDatetime


class AssessmentIssuance(Schema):
    safety: SafetyDecision
    authority: CaptureAuthority | None


class IssuanceSnapshot(Schema):
    safety_revision: SafetyRevision
    consent_event_id: int | None
