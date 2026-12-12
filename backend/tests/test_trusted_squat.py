import json
from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, datetime, timedelta
from pathlib import Path
from uuid import UUID, uuid4

import pytest
from fastapi.testclient import TestClient
from pydantic import ValidationError

from app.integrations.adaption.provider import MockCoachingProvider
from app.main import create_app
from app.personalization.assessment_evidence import SquatAuthorization, SquatResult
from app.personalization.data_access import get_current_user_id
from conftest import seed_squat


FIXTURE = json.loads((Path(__file__).parents[2] / "docs/examples/p2-squat-handoff.json").read_text())
GUIDANCE_ROUTES = {
    "/api/recommendations": "recommendations", "/api/coach/session": "messages", "/api/plan/generate": "plan",
    "/api/coach/explain": "explanations", "/api/coach/recommend": "recommendations",
}
COMPLETE = "/api/assessment/complete"
PROFILE = {
    "classification": "non_athlete", "age": 28, "activity_level": "moderate", "training_experience": "beginner",
    "training_days_per_week": 2, "fitness_goals": [],
}


def seed_handoff(client, *, case="trusted", state="active", expired=False):
    now = datetime.now(UTC)
    expires = now - timedelta(minutes=1) if expired else now + timedelta(minutes=14)
    authorization = SquatAuthorization.model_validate({
        **FIXTURE["seed"]["authorization"], "created_at": expires - timedelta(minutes=15), "expires_at": expires,
        "state": state,
    })
    analysis = SquatResult.model_validate({
        **FIXTURE["seed"]["analysis"], **FIXTURE["cases"][case].get("analysis_patch", {}),
        "measured_at": authorization.created_at + timedelta(seconds=20),
        "analyzed_at": authorization.created_at + timedelta(seconds=25),
    })
    client.app.state.repository.seed_squat_evidence(authorization, analysis)
    return FIXTURE["request"]


class UnexpectedProvider(MockCoachingProvider):
    async def infer(self, context):
        pytest.fail("An ineligible request reached the provider.")


@pytest.mark.parametrize("case", ["trusted", "low_confidence", "missing_findings", "abstained"])
def test_handoff_fixture_matches_runtime(case):
    provider = MockCoachingProvider() if case == "trusted" else UnexpectedProvider()
    with TestClient(create_app(coaching_provider=provider)) as client:
        assert client.post("/api/profile", json=PROFILE).status_code == 201
        reference = seed_handoff(client, case=case)
        expected = FIXTURE["cases"][case]
        for path, field in GUIDANCE_ROUTES.items():
            response = client.post(path, json=reference)
            assert response.status_code == 200, response.text
            result = response.json()
            assert result["decision"]["status"] == expected["guidance_status"]
            assert result["decision"]["reason_code"] == expected["reason_code"]
            assert bool(result[field]) == (case == "trusted")
        response = client.post(COMPLETE, json=reference)
        assert response.status_code == 200, response.text
        assessment = response.json()["assessment"]
        assert assessment["analysis_id"] == reference["analysis_id"]
        assert assessment["observation_status"] == expected["observation_status"]
        observation, = assessment["movements"]
        assert observation["score"] == expected["score"]
        if case == "trusted":
            assert observation["joint_metrics"] == FIXTURE["seed"]["analysis"]["joint_metrics"]
        if case in ("abstained", "low_confidence"):
            assert observation["joint_metrics"] == [] and observation["conditions"] is None


def test_forged_mismatched_and_foreign_references_are_indistinguishable():
    with TestClient(create_app(coaching_provider=UnexpectedProvider())) as client:
        assert client.post("/api/profile", json=PROFILE).status_code == 201
        reference = seed_handoff(client)
        other = seed_squat(client, {"status": "ok", "confidence": 0.94}, FIXTURE["seed"]["authorization"]["safety_intake"])
        unavailable = FIXTURE["cases"]["foreign_or_forged"]
        for path in (*GUIDANCE_ROUTES, COMPLETE):
            expected = None
            for tampered in (
                {**reference, "session_id": str(uuid4())},
                {**reference, "analysis_id": str(uuid4())},
                {**reference, "analysis_id": other["analysis_id"]},
                {**reference, "safety_decision_id": other["safety_decision_id"]},
                {**reference, "data_mode": "real"},
            ):
                response = client.post(path, json=tampered)
                assert response.status_code == unavailable["http_status"]
                assert response.headers["cache-control"] == "private, no-store"
                expected = expected or response.json()
                assert response.json() == expected and expected["code"] == unavailable["code"]
            client.app.dependency_overrides[get_current_user_id] = lambda: UUID(int=77)
            assert client.post(path, json=reference).json() == expected
            client.app.dependency_overrides.clear()
        assert client.get("/api/progress").json()["assessment_count"] == 0


def test_replay_and_client_scores_are_insufficient_with_or_without_a_reference():
    intake = FIXTURE["seed"]["authorization"]["safety_intake"]
    raw = {"movement": "squat", "status": "ok", "confidence": 1,
           "findings": [{"code": "bilateral_asymmetry", "confidence": 1}]}
    with TestClient(create_app()) as client:
        assert client.post("/api/profile", json=PROFILE).status_code == 201
        reference = seed_handoff(client)
        replay = client.post("/api/recommendations", json={"analysis": raw, "safety_intake": intake}).json()
        assert replay["recommendations"] == [] and replay["decision"]["reason_code"] == "analysis_required"
        response = client.post("/api/recommendations", json={**reference, "analysis": raw}).json()
        finding, = response["recommendations"]
        assert finding["finding_code"] == "movement_control_deviation" and finding["confidence"] == 0.9
        missing = client.post("/api/recommendations", json={**reference, "analysis_id": None}).json()
        assert missing["decision"]["reason_code"] == "analysis_required" and not missing["recommendations"]
        finding_id = FIXTURE["seed"]["analysis"]["findings"][0]["id"]
        explanation = client.post("/api/coach/explain", json={**reference, "finding_id": finding_id}).json()
        assert len(explanation["explanations"]) == 1
        assert client.post("/api/coach/explain", json={**reference, "finding_id": str(uuid4())}).status_code == 404
        assert client.post(COMPLETE, json={**reference, "movements": [{"movement": "squat", "score": 100}]}).status_code == 422
        assert client.post(COMPLETE, json=reference).json()["assessment"]["movements"][0]["score"] == 82.5


@pytest.mark.parametrize("change", ["profile", "expired", "stopped"])
def test_stale_expired_and_stopped_sessions_never_authorize_work(change):
    with TestClient(create_app(coaching_provider=UnexpectedProvider())) as client:
        assert client.post("/api/profile", json=PROFILE).status_code == 201
        reference = seed_handoff(client, expired=change == "expired", state="stopped" if change == "stopped" else "active")
        if change == "profile":
            assert client.patch("/api/profile", json={"age": 29}).status_code == 200
        reason = "session_stopped" if change == "stopped" else FIXTURE["cases"]["stale_safety"]["reason_code"]
        for path, field in GUIDANCE_ROUTES.items():
            body = client.post(path, json=reference).json()
            assert body["decision"]["status"] == "blocked" and body["decision"]["reason_code"] == reason
            assert not body[field]
        response = client.post(COMPLETE, json=reference)
        assert response.status_code == FIXTURE["cases"]["stale_safety"]["completion_http_status"]
        assert response.json()["code"] == reason
        assert client.get("/api/progress").json()["assessment_count"] == 0


def test_safety_change_during_provider_call_discards_output():
    class RevisionChangingProvider(MockCoachingProvider):
        async def infer(self, context, **kwargs):
            client.app.state.repository.update_profile(get_current_user_id(), {"age": 29})
            return await super().infer(context, **kwargs)

    with TestClient(create_app(coaching_provider=RevisionChangingProvider())) as client:
        assert client.post("/api/profile", json=PROFILE).status_code == 201
        response = client.post("/api/coach/recommend", json=seed_handoff(client)).json()
        assert response["decision"]["reason_code"] == "stale_safety"
        assert response["recommendations"] == [] and response["explanations"] == []


def test_provider_overreach_uses_only_library_content():
    expected = FIXTURE["cases"]["provider_overreach"]

    class OverreachingProvider(MockCoachingProvider):
        async def infer(self, context, **kwargs):
            checked = await super().infer(context, **kwargs)
            selection, = checked.selections
            return checked.model_copy(update={"selections": (selection.model_copy(update={
                "practice_id": expected["suggested_practice_id"],
            }),)})

    with TestClient(create_app(coaching_provider=OverreachingProvider())) as client:
        assert client.post("/api/profile", json=PROFILE).status_code == 201
        body = client.post("/api/coach/recommend", json=seed_handoff(client)).json()
        assert body["source"] == expected["source"] and body["provider"]["reason"] == expected["provider_reason"]
        assert {item["practice_id"] for item in body["recommendations"]} == {"supported_shallow_squat"}
        assert {item["practice_id"] for item in body["explanations"]} == {"supported_shallow_squat"}


@pytest.mark.parametrize("patch", [
    {"source": "public_replay"}, {"source": "p1_session_capture"}, {"movement": "lunge"},
    {"view": "unknown"}, {"outcome": "abstained", "abstention_reason": "insufficient_landmarks"},
])
def test_result_boundary_rejects_inconsistent_provenance_or_measurements(patch):
    with pytest.raises(ValidationError):
        SquatResult.model_validate({**FIXTURE["seed"]["analysis"], **patch})


def test_completion_rechecks_revision_at_commit_and_concurrent_retries_share_receipt(monkeypatch):
    with TestClient(create_app()) as client:
        assert client.post("/api/profile", json=PROFILE).status_code == 201
        reference = seed_handoff(client)
        with ThreadPoolExecutor(max_workers=4) as pool:
            responses = list(pool.map(lambda _: client.post(COMPLETE, json=reference), range(4)))
        assert all(response.status_code == 200 for response in responses)
        assert all(response.json()["assessment"] == responses[0].json()["assessment"] for response in responses)
        report_id = responses[0].json()["report_id"]
        assert report_id != reference["session_id"]
        assert all(response.json()["report_id"] == report_id for response in responses)
        progress = client.get("/api/progress").json()
        assert progress["assessment_count"] == 1
        assert progress["assessments"][0]["assessment"]["report_id"] == report_id

        repository = client.app.state.repository
        original = repository.complete_trusted_assessment

        def update_at_commit(*args):
            repository.update_profile(get_current_user_id(), {"age": 29})
            return original(*args)

        monkeypatch.setattr(repository, "complete_trusted_assessment", update_at_commit)
        second = seed_squat(client, {"status": "ok", "confidence": 0.9}, FIXTURE["seed"]["authorization"]["safety_intake"])
        response = client.post(COMPLETE, json=second)
        assert response.status_code == 409 and response.json()["code"] == "stale_safety"
        assert client.get("/api/progress").json()["assessment_count"] == 1
