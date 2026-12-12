import os
from datetime import UTC, datetime, timedelta
from uuid import uuid4

import pytest

from app.personalization.assessment_evidence import AssessmentEvidence, SquatAuthorization, SquatResult
from app.personalization.data_access import get_current_user_id
from app.personalization.recommendation_schemas import AssessmentReference


def synthetic_squat(analysis, intake, *, owner=None, revision=1, state="active", session_id=None, **overrides):
    now = datetime.now(UTC)
    owner = owner or get_current_user_id()
    reference = AssessmentReference(
        session_id=session_id or uuid4(), safety_decision_id=uuid4(), analysis_id=uuid4(), data_mode="synthetic",
    )
    authorization = SquatAuthorization(
        user_id=owner, session_id=reference.session_id, safety_decision_id=reference.safety_decision_id,
        movement="squat", safety_revision=revision, data_mode="synthetic", state=state,
        created_at=now - timedelta(minutes=1), expires_at=now + timedelta(minutes=14), safety_intake=intake,
    )
    usable = analysis.get("status") == "ok" and analysis.get("confidence") is not None
    raw_findings = analysis.get("findings")
    result = SquatResult.model_validate({
        **reference.model_dump(), "user_id": owner, "movement": "squat", "view": "side",
        "measured_at": now - timedelta(seconds=1), "analyzed_at": now,
        "source": "synthetic_fixture", "model_version": "synthetic-pose-v1", "protocol": "bodyweight_v1",
        "scoring_version": "pose_v1", "outcome": "measured" if usable else "abstained",
        "abstention_reason": None if usable else "insufficient_landmarks", "confidence": analysis.get("confidence"),
        "score": None, "repetitions": analysis.get("reps") if usable else None, "joint_metrics": [],
        "findings": [{**row, "id": uuid4()} for row in raw_findings] if usable and raw_findings is not None else None,
        **overrides,
    })
    return reference.model_dump(mode="json"), AssessmentEvidence(
        authorization=authorization, current_revision=revision, analysis=result,
    )


def seed_squat(client, analysis, intake, **kwargs):
    repository = client.app.state.repository
    reference, evidence = synthetic_squat(analysis, intake, **kwargs)
    repository.seed_squat_evidence(evidence.authorization, evidence.analysis)
    return reference


@pytest.fixture(autouse=True)
def enable_synthetic_demo(monkeypatch):
    for name in tuple(os.environ):
        if name.startswith(("SUPABASE_", "ADAPTION_", "ELEVENLABS_")):
            monkeypatch.delenv(name)
    monkeypatch.setenv("SAFEMOVE_ENV", "development")
    monkeypatch.setenv("SAFEMOVE_ENABLE_MOCK", "1")
