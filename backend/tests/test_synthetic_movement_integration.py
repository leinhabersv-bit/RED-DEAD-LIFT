from concurrent.futures import ThreadPoolExecutor
from dataclasses import FrozenInstanceError, replace
from datetime import UTC, datetime, timedelta
from uuid import UUID, uuid4

import pytest
from fastapi.testclient import TestClient

from app.integrations.adaption.provider import MockCoachingProvider
from app.integrations.elevenlabs.provider import ElevenLabsSpeech
from app.main import create_app
from app.movement.evidence import AbstainedEvidence, MeasuredEvidence
from app.movement.synthetic_squat import SyntheticSquatAnalyzer
from app.personalization.assessment_evidence import AssessmentSafetyConflict, SquatAuthorization
from app.personalization.data_access import get_current_user_id
from app.personalization.service import RecordNotFoundError
from synthetic_movement_harness import (
    FIXTURE_CONFIDENCE, HANDOFF, SyntheticMovementRepository, fixture_frames,
)
from test_longitudinal import REASSESSMENT_ID, assessment, seed_historical_assessment, seed_pain

PROFILE = {
    "classification": "non_athlete", "age": 28, "activity_level": "moderate",
    "training_experience": "beginner", "training_days_per_week": 2, "fitness_goals": [],
}
COMPLETE = "/api/assessment/complete"


class UnreachableProvider(MockCoachingProvider):
    async def infer(self, *args, **kwargs):
        pytest.fail("The synthetic integration must not request provider guidance.")


def fixture_client(repository):
    return TestClient(create_app(repository, coaching_provider=UnreachableProvider(),
                                 speech_provider=ElevenLabsSpeech()))


def authorization(repository, *, consent=True, **updates):
    now = datetime.now(UTC)
    record = SquatAuthorization.model_validate({
        **HANDOFF["seed"]["authorization"], "session_id": uuid4(), "safety_decision_id": uuid4(),
        "created_at": now - timedelta(minutes=5), "expires_at": now + timedelta(minutes=5),
        **updates,
    })
    repository.authorize_fixture(record, consent=consent)
    return record


@pytest.mark.parametrize(("fixture", "acceptance", "status", "reason"), [
    ("complete_squat", "fixture_confidence", "measured", None),
    ("complete_squat", "require_confidence", "abstained", "uncalibrated_confidence"),
    ("missing_landmarks", "fixture_confidence", "abstained", "insufficient_observable_joints"),
])
def test_kernel_to_p2_receipt_and_guidance(fixture, acceptance, status, reason):
    repository = SyntheticMovementRepository(acceptance=acceptance)
    with fixture_client(repository) as client:
        assert client.post("/api/profile", json=PROFILE).status_code == 201
        auth = authorization(repository)
        attempt = repository.register_attempt(auth, fixture)
        evidence = repository.produce(auth.user_id, attempt)
        ref = repository.reference(evidence)
        assert evidence.capture.attempt_id == attempt and evidence.capture.owner_id == auth.user_id
        assert evidence.capture.safety_revision == auth.safety_revision
        assert evidence.capture.session_id == auth.session_id and evidence.capture.safety_decision_id == auth.safety_decision_id
        assert evidence.capture.measured_at <= evidence.analyzed_at
        assert evidence.analysis.confidence is None
        assert evidence.analysis.conditions.source == "synthetic_fixture"
        if fixture == "complete_squat":
            assert isinstance(evidence.analysis, MeasuredEvidence)
            phases = [(event.phase, event.timestamp_ms) for event in evidence.analysis.phases]
            assert phases == [("setup", 0), ("descent", 300), ("bottom", 600), ("ascent", 1000), ("completion", 1200)]
            assert evidence.analysis.conditions.tracking.coverage == 1
        else:
            assert isinstance(evidence.analysis, AbstainedEvidence)

        response = client.post(COMPLETE, json=ref.model_dump(mode="json"))
        assert response.status_code == 200, response.text
        result = response.json()["assessment"]
        observation, = result["movements"]
        assert result["analysis_id"] == str(evidence.analysis_id) and result["observation_status"] == status
        assert observation["abstention_reason"] == reason and observation["score"] is None
        assert observation["confidence"] == (FIXTURE_CONFIDENCE if status == "measured" else None)
        assert [row["value"] for row in observation["joint_metrics"]] == ([100, 160] if status == "measured" else [])
        guidance = client.post("/api/recommendations", json={
            **ref.model_dump(mode="json"),
            "analysis": {"confidence": 1, "findings": [{"code": "movement_instability", "confidence": 1}]},
        })
        assert guidance.status_code == 200 and guidance.json()["recommendations"] == []
        assert guidance.json()["decision"]["status"] == "insufficient_evidence"
        assert client.post("/api/movement/analyze", json={}).status_code == 404


@pytest.mark.parametrize(("state", "reason"), [
    ("stopped", "session_stopped"), ("revoked", "stale_safety"), ("withdrawn", "stale_safety"),
])
def test_stop_and_revocation_disable_published_and_pending_evidence(state, reason):
    repository = SyntheticMovementRepository()
    with fixture_client(repository) as client:
        assert client.post("/api/profile", json=PROFILE).status_code == 201
        auth = authorization(repository)
        published = repository.register_attempt(auth, "complete_squat")
        pending = repository.register_attempt(auth, "complete_squat")
        ref = repository.reference(repository.produce(auth.user_id, published))
        if state == "withdrawn":
            repository.withdraw_consent(auth.session_id)
        else:
            repository.set_state(auth.session_id, state)
        for attempt in (pending, published):
            with pytest.raises(AssessmentSafetyConflict, match=reason):
                repository.produce(auth.user_id, attempt)
        response = client.post(COMPLETE, json=ref.model_dump(mode="json"))
        assert response.status_code == 409 and response.json()["code"] == reason
        assert repository.list_assessments(auth.user_id) == ()


def test_expired_missing_consent_and_foreign_sessions_fail_closed():
    repository = SyntheticMovementRepository()
    with fixture_client(repository) as client:
        assert client.post("/api/profile", json=PROFILE).status_code == 201
        expired = authorization(repository, expires_at=datetime.now(UTC) - timedelta(seconds=1))
        with pytest.raises(AssessmentSafetyConflict, match="stale_safety"):
            repository.register_attempt(expired, "complete_squat")
        unconsented = authorization(repository, consent=False)
        with pytest.raises(AssessmentSafetyConflict, match="consent_required"):
            repository.register_attempt(unconsented, "complete_squat")
        auth = authorization(repository)
        for forged in (auth.model_copy(update={"session_id": uuid4()}), auth.model_copy(update={"data_mode": "real"})):
            with pytest.raises(RecordNotFoundError):
                repository.register_attempt(forged, "complete_squat")
        attempt = repository.register_attempt(auth, "complete_squat")
        with pytest.raises(RecordNotFoundError):
            repository.produce(UUID(int=77), attempt)
        evidence = repository.produce(auth.user_id, attempt)
        ref = repository.reference(evidence).model_dump(mode="json")
        for wrong in ({**ref, "safety_decision_id": str(uuid4())}, {**ref, "data_mode": "real"}):
            assert client.post(COMPLETE, json=wrong).status_code == 404
        client.app.dependency_overrides[get_current_user_id] = lambda: UUID(int=77)
        assert client.post(COMPLETE, json=ref).status_code == 404


def test_retry_identity_and_completion_receipt_are_stable_under_concurrency():
    repository = SyntheticMovementRepository()
    with fixture_client(repository) as client, ThreadPoolExecutor(max_workers=4) as pool:
        assert client.post("/api/profile", json=PROFILE).status_code == 201
        auth = authorization(repository)
        attempt = repository.register_attempt(auth, "complete_squat")
        rows = list(pool.map(lambda _: repository.produce(auth.user_id, attempt), range(4)))
        assert all(row is rows[0] for row in rows)
        with pytest.raises(FrozenInstanceError):
            rows[0].analysis_id = uuid4()
        with pytest.raises(RecordNotFoundError):
            repository.reference(replace(rows[0], analysis_id=uuid4()))
        reference = repository.reference(rows[0]).model_dump(mode="json")
        receipts = list(pool.map(lambda _: client.post(COMPLETE, json=reference), range(4)))
        assert all(response.status_code == 200 for response in receipts)
        assert {response.json()["report_id"] for response in receipts} == {receipts[0].json()["report_id"]}
        assert len(repository.list_assessments(auth.user_id)) == 1


@pytest.mark.parametrize("change", ["profile_revision", "stop", "consent", "expiry"])
def test_authority_is_rechecked_after_analysis(change):
    repository = SyntheticMovementRepository()
    with fixture_client(repository) as client:
        assert client.post("/api/profile", json=PROFILE).status_code == 201
        auth = authorization(repository)
        attempt = repository.register_attempt(auth, "complete_squat")

        class ChangesDuringAnalysis(SyntheticSquatAnalyzer):
            def analyze(self, capture, batch):
                result = super().analyze(capture, batch)
                if change == "profile_revision":
                    assert client.patch("/api/profile", json={"age": 29}).status_code == 200
                elif change == "stop":
                    repository.set_state(auth.session_id, "stopped")
                elif change == "consent":
                    repository.withdraw_consent(auth.session_id)
                else:
                    repository.expire_fixture(auth.session_id)
                return result

        reason = "session_stopped" if change == "stop" else "stale_safety"
        with pytest.raises(AssessmentSafetyConflict, match=reason):
            repository.produce(auth.user_id, attempt, analyzer=ChangesDuringAnalysis())
        assert repository._committed == {} and repository._squat_results == {}


def test_failed_publication_creates_no_reference_and_retry_can_publish(monkeypatch):
    repository = SyntheticMovementRepository()
    with fixture_client(repository) as client:
        assert client.post("/api/profile", json=PROFILE).status_code == 201
        auth = authorization(repository)
        attempt = repository.register_attempt(auth, "complete_squat")

        def fail_write(*_):
            raise RuntimeError("simulated fixture write failure")

        with monkeypatch.context() as patch:
            patch.setattr(repository, "seed_squat_evidence", fail_write)
            with pytest.raises(RuntimeError, match="simulated fixture write failure"):
                repository.produce(auth.user_id, attempt)
        assert repository._committed == {} and repository._squat_results == {}
        assert repository.produce(auth.user_id, attempt).analysis.outcome == "measured"


def test_late_revision_at_p2_completion_writes_no_observation_or_receipt(monkeypatch):
    repository = SyntheticMovementRepository(acceptance="fixture_confidence")
    with fixture_client(repository) as client:
        assert client.post("/api/profile", json=PROFILE).status_code == 201
        auth = authorization(repository)
        attempt = repository.register_attempt(auth, "complete_squat")
        reference = repository.reference(repository.produce(auth.user_id, attempt))
        complete = repository.complete_trusted_assessment

        def revise_then_complete(*args):
            repository.update_profile(auth.user_id, {"age": 29})
            return complete(*args)

        monkeypatch.setattr(repository, "complete_trusted_assessment", revise_then_complete)
        response = client.post(COMPLETE, json=reference.model_dump(mode="json"))
        assert response.status_code == 409 and response.json()["code"] == "stale_safety"
        assert repository.list_assessments(auth.user_id) == ()
        assert repository._report_sessions == {} and not any(repository._alerts.values())


def test_worsening_pain_blocks_fresh_squat_despite_historical_improvement():
    repository = SyntheticMovementRepository()
    with fixture_client(repository) as client:
        assert client.post("/api/profile", json=PROFILE).status_code == 201
        now = datetime.now(UTC) - timedelta(seconds=1)
        seed_historical_assessment(client, assessment(now))
        seed_historical_assessment(client, assessment(now, "reassessment", session_id=REASSESSMENT_ID, days_ago=0))
        seed_pain(repository, now)
        dashboard = client.get("/api/progress").json()
        assert dashboard["dual_verification"]["movement_improved_with_symptom_alert"] is True
        assert dashboard["alerts"]["highest_severity"] == "consult"
        # Seed current revision so this tests P2 screening, rather than the stale check.
        auth = authorization(repository, safety_revision=repository._safety_revisions[get_current_user_id()])
        with pytest.raises(AssessmentSafetyConflict, match="safety_paused"):
            repository.register_attempt(auth, "complete_squat")


@pytest.mark.parametrize("change", [{"data_mode": "real"}, {"movement": "jump"}, {"protocol": "unknown"}])
def test_squat_analyzer_rejects_unapproved_input_scope(change):
    repository = SyntheticMovementRepository()
    with fixture_client(repository) as client:
        assert client.post("/api/profile", json=PROFILE).status_code == 201
        auth = authorization(repository)
        attempt = repository.register_attempt(auth, "complete_squat")
        binding = repository._attempts[attempt].binding
        with pytest.raises(ValueError, match="synthetic squat protocol"):
            SyntheticSquatAnalyzer().analyze(replace(binding, **change), fixture_frames("complete_squat"))
