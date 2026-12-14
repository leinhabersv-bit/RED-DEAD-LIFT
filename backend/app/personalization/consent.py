from typing import Annotated, Literal

from pydantic import Field, UUID4

from ..schemas.contracts import DataMode
from .schemas import Schema, ShortText

ConsentRevision = Annotated[int, Field(strict=True, ge=0, le=9223372036854775807)]


class AssessmentConsent(Schema):
    """Explicit choice only. The database supplies identity and recording time."""

    request_id: UUID4
    expected_consent_revision: ConsentRevision
    status: Literal["granted", "withdrawn"]
    policy_version: ShortText
    scope: Literal["assessment"]
    data_mode: DataMode


class AssessmentConsentState(Schema):
    scope: Literal["assessment"]
    data_mode: DataMode
    policy_version: ShortText
    consent_revision: ConsentRevision
    status: Literal["unknown", "granted", "withdrawn"]
