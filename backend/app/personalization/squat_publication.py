"""Private publication port for the trusted synthetic squat producer."""

from collections.abc import Callable, Mapping
from contextlib import AbstractContextManager
from typing import Literal, Protocol
from uuid import UUID

from pydantic import AwareDatetime

from .assessment_authority import CaptureReference
from .assessment_evidence import SquatResult
from .recommendation_schemas import AssessmentReference


class SyntheticSquatPublication(SquatResult):
    attempt_id: UUID
    data_mode: Literal["synthetic"]
    source: Literal["synthetic_fixture"]
    protocol: Literal["bodyweight_v1"]


class SquatPublicationReceipt(AssessmentReference):
    attempt_id: UUID
    analysis_id: UUID
    data_mode: Literal["synthetic"]
    receipt_id: UUID
    published_at: AwareDatetime


class PublicationCursor(Protocol):
    def fetchone(self) -> tuple[object] | None: ...


class PublicationConnection(Protocol):
    def execute(self, query: str, params: tuple[UUID, str], /) -> PublicationCursor: ...


def publish_squat(
    open_publisher: Callable[[], AbstractContextManager[PublicationConnection]],
    owner_id: UUID,
    capture: CaptureReference,
    result: Mapping[str, object],
) -> SquatPublicationReceipt:
    """Publish P1 output under the verified owner and issued capture reference.

    The connection context commits on successful exit and uses only the
    publisher role. The producer retains the validated payload for retries.
    """
    publication = SyntheticSquatPublication.model_validate(result)
    capture_fields = set(CaptureReference.model_fields)
    if (
        publication.user_id != owner_id
        or publication.model_dump(include=capture_fields) != capture.model_dump(include=capture_fields)
    ):
        raise ValueError("The trusted result does not match the issued capture.")

    with open_publisher() as connection:
        row = connection.execute(
            "select safemove_evidence.publish_synthetic_squat(%s, %s::jsonb)",
            (owner_id, publication.model_dump_json()),
        ).fetchone()
        if row is None:
            raise RuntimeError("The publisher returned no receipt.")
        receipt = SquatPublicationReceipt.model_validate(row[0])
    return receipt
