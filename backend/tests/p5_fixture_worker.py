"""Private R4 fixture worker for disposable integration tests only."""
import json
from collections.abc import Callable
from contextlib import AbstractContextManager, contextmanager
from datetime import UTC, datetime
from pathlib import Path
from uuid import UUID, uuid4

from app.personalization.assessment_authority import CaptureAuthority
from app.personalization.squat_publication import PublicationConnection, SquatPublicationReceipt, publish_squat

Publisher = Callable[[], AbstractContextManager[PublicationConnection]]


def prepare_fixture(owner: UUID, issued: CaptureAuthority, case: str) -> Callable[[Publisher], SquatPublicationReceipt]:
    """Use only a verified worker owner and server-issued authority. Retry the same job."""
    capture = CaptureAuthority.model_validate(issued.model_dump())
    now = datetime.now(UTC)
    if now >= capture.expires_at or case not in ("trusted", "abstained", "low_confidence", "missing_findings"):
        raise ValueError("Expired authority or unsupported synthetic case.")
    path = Path(__file__).resolve().parents[2] / "docs/examples/p2-squat-handoff.json"
    fixture = json.loads(path.read_text(encoding="utf-8"))
    result = {
        **fixture["seed"]["analysis"], **fixture["cases"][case].get("analysis_patch", {}),
        "user_id": owner, "session_id": capture.session_id, "attempt_id": capture.attempt_id,
        "safety_decision_id": capture.safety_decision_id, "analysis_id": uuid4(),
        "measured_at": now, "analyzed_at": now,
    }
    for finding in result["findings"] or ():
        finding["id"] = uuid4()

    def run(open_publisher: Publisher) -> SquatPublicationReceipt:
        if datetime.now(UTC) >= capture.expires_at:
            raise ValueError("Expired capture.")
        # R4 rechecks consent, revision and attempt under lock, including retries.
        with open_publisher() as connection:
            @contextmanager
            def borrowed():
                yield connection

            receipt = publish_squat(borrowed, owner, capture, result)
            if any(getattr(receipt, key) != result[key] for key in
                   ("session_id", "safety_decision_id", "attempt_id", "analysis_id", "data_mode")):
                raise ValueError("Publisher receipt does not match the issued attempt.")
            return receipt

    return run
