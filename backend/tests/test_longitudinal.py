import json
from datetime import UTC, datetime, timedelta
from pathlib import Path
from uuid import UUID, uuid4

import httpx
import pytest
from fastapi.testclient import TestClient

from app.longitudinal.analysis import LongitudinalRules
from app.main import create_app
from app.personalization.data_access import SupabaseAccess, get_current_user_id
from app.personalization.repository import InMemoryUserIntelligenceRepository, RepositoryUnavailableError
from app.personalization.schemas import PainRecord


FIXTURE = json.loads(Path(__file__).with_name("fixtures").joinpath("synthetic_longitudinal.json").read_text())
FLAGS = dict.fromkeys((
    "chest_pain", "difficulty_breathing", "fainting_or_loss_of_consciousness",
    "new_numbness_or_weakness", "unable_to_bear_weight",
), False)
INTAKE = {
    "injury_history_confirmed": True, "has_current_symptoms": False,
    "professional_clearance": {"status": "not_required"}, "red_flags": FLAGS,
}
PROFILE = {
    "classification": "non_athlete", "age": 30, "activity_level": "moderate",
    "training_experience": "beginner", "training_days_per_week": 2, "fitness_goals": [],
}
BASELINE_ID = UUID(int=1)
REASSESSMENT_ID = UUID(int=2)


def assessment(now, name="baseline", *, session_id=BASELINE_ID, days_ago=14, **observation_changes):
    data = FIXTURE[name].copy()
    joint_metrics = [{"name": "knee_flexion", "side": "left", "unit": "degrees", "value": data.pop("degree_value")}]
    return {
        "session_id": str(session_id), "completed_at": (now - timedelta(days=days_ago)).isoformat(),
        "safety_intake": INTAKE,
        "movements": [{"movement": "squat", "conditions": FIXTURE["conditions"], "confidence": 0.95,
                       "joint_metrics": joint_metrics, **data, **observation_changes}],
    }


def pain_report(region, side, intensity, **changes):
    return {
        "region": region, "side": side, "intensity": intensity, "pain_type": "aching", "duration_minutes": 5,
        "onset": "gradual", "progression": "unchanged", "activity_related_symptoms": {"timing": "after_activity"},
        "red_flags": FLAGS, **changes,
    }


def seed_pain(repository, now):
    for series_number, series in enumerate(FIXTURE["symptom_series"], start=1):
        for report_number, (days_ago, intensity) in enumerate(zip(series["days_ago"], series["intensities"]), start=1):
            repository.add_pain(get_current_user_id(), PainRecord(
                id=UUID(int=100 * series_number + report_number), recorded_at=now - timedelta(days=days_ago),
                **pain_report(series["region"], series["side"], intensity),
            ))


@pytest.fixture
def context():
    repository = InMemoryUserIntelligenceRepository()
    app = create_app(repository)
    with TestClient(app) as client:
        assert client.post("/api/profile", json=PROFILE).status_code == 201
        yield app, client, repository, datetime.now(UTC) - timedelta(seconds=1)


def complete(client, payload):
    response = client.post("/api/assessment/complete", json=payload)
    assert response.status_code == 200, response.text
    return response.json()


def test_worsening_symptoms_survive_improved_high_movement_score(context):
    _, client, repository, now = context
    first = complete(client, assessment(now))
    assert first["assessment"]["safety_status"] == "eligible"
    assert first["comparisons"][0]["limitations"] == ["baseline_assessment_missing"]
    seed_pain(repository, now)
    second = complete(client, assessment(now, "reassessment", session_id=REASSESSMENT_ID, days_ago=0))
    delta = second["comparisons"][0]
    assert delta["status"] == "comparable"
    assert delta["score_difference"] == 29
    assert delta["joint_metric_differences"][0]["difference"] == 8
    assert delta["asymmetry_change"] == -6
    assert delta["repetition_consistency_change"] == 16
    assert second["dual_verification"]["movement_improved_with_symptom_alert"] is True
    assert second["alerts"]["highest_severity"] == "consult"
    assert any("reported_symptoms_worsening" in alert["reason_codes"] for alert in second["alerts"]["alerts"])
    dashboard = client.get("/api/progress").json()
    assert dashboard["assessment_count"] == 2
    assert dashboard["movement_trends"][0]["baseline_session_id"] == str(BASELINE_ID)
    assert [p["comparable_score"] for p in dashboard["movement_trends"][0]["points"]] == [62, 91]
    assert dashboard["dual_verification"] == second["dual_verification"]
    assert "Medical recovery requires professional assessment" in dashboard["interpretation"]


@pytest.mark.parametrize(("intensities", "reason"), [
    ((3, 2, 1), "reported_symptoms_persistent"),
    ((1, 1, 3), "reported_symptoms_worsening"),
])
def test_multi_day_symptoms_hold_practice_even_without_recent_pain(context, intensities, reason):
    _, client, repository, now = context
    for days_ago, intensity in zip((12, 7, 2), intensities):
        repository.add_pain(get_current_user_id(), PainRecord(
            id=uuid4(), recorded_at=now - timedelta(days=days_ago),
            **pain_report("knee", "left", intensity),
        ))
    safety = client.post("/api/safety/check", json=INTAKE).json()
    assert safety["status"] == "consult"
    assert safety["reason_codes"] == [reason]
    assert safety["allowed_movements"] == []
    data = {
        "safety_intake": INTAKE,
        "analysis": {
            "movement": "squat", "confidence": 0.98, "status": "ok",
            "findings": [{"code": "bilateral_asymmetry", "confidence": 0.99}],
        },
    }
    assert client.post("/api/recommendations", json=data).json()["recommendations"] == []
    assert client.post("/api/plan/generate", json=data).json()["plan"] is None


def test_symptom_alert_is_visible_during_alert_write_failure(context, monkeypatch):
    _, client, repository, now = context
    repository.add_pain(get_current_user_id(), PainRecord(
        id=uuid4(), recorded_at=now,
        **pain_report("knee", "left", 0, red_flags={**FLAGS, "chest_pain": True}),
    ))

    def fail_write(*args):
        raise RepositoryUnavailableError

    with monkeypatch.context() as patch:
        patch.setattr(repository, "add_alerts", fail_write)
        response = client.get("/api/alerts")
    assert response.status_code == 200
    assert response.json()["highest_severity"] == "urgent"
    alert = response.json()["alerts"][0]
    assert alert["reason_codes"] == ["red_flag_chest_pain"]
    assert repository.list_alerts(get_current_user_id()) == ()
    assert client.get("/api/alerts").json()["alerts"][0]["id"] == alert["id"]


def test_missing_assessments_and_invalid_query(context):
    _, client, _, _ = context
    response = client.get("/api/progress", params={
        "baseline_session_id": str(BASELINE_ID), "reassessment_session_id": str(REASSESSMENT_ID), "movement": "squat",
    })
    result = response.json()
    assert result["status"] == "insufficient_data"
    assert result["assessment_count"] == 0 and result["latest_assessment_at"] is None
    assert result["requested_comparison"]["limitations"] == ["baseline_assessment_missing", "reassessment_missing"]
    assert result["practice_adherence"]["completion_rate_percent"] is None
    assert client.get("/api/progress", params={"baseline_session_id": str(BASELINE_ID)}).status_code == 422


@pytest.mark.parametrize(("changes", "status", "reason"), [
    ({"conditions": {**FIXTURE["conditions"], "camera_view": "front"}}, "incompatible", "camera_view_mismatch"),
    ({"conditions": {**FIXTURE["conditions"], "protocol": "loaded_v1"}}, "incompatible", "protocol_mismatch"),
    ({"conditions": {**FIXTURE["conditions"], "scoring_version": "pose_v2"}}, "incompatible", "scoring_version_mismatch"),
    ({"conditions": None}, "insufficient_data", "measurement_conditions_missing"),
    ({"confidence": 0.55}, "insufficient_data", "confidence_below_threshold"),
    ({"confidence": None}, "insufficient_data", "confidence_missing"),
])
def test_comparison_flags_measurement_and_confidence_limitations(context, changes, status, reason):
    _, client, _, now = context
    complete(client, assessment(now))
    second = complete(client, assessment(now, "reassessment", session_id=REASSESSMENT_ID, days_ago=0, **changes))
    delta = second["comparisons"][0]
    assert delta["status"] == status and reason in delta["limitations"]
    assert delta["score_difference"] is None and delta["joint_metric_differences"] == []
    point = client.get("/api/progress").json()["movement_trends"][0]["points"][-1]
    assert point["comparable_score"] is None and point["score"] == 91


def test_pair_comparison_flags_different_movements_and_preserves_comparable_metrics(context):
    _, client, _, now = context
    complete(client, assessment(now))
    payload = assessment(now, "reassessment", session_id=REASSESSMENT_ID, days_ago=0, joint_metrics=[
        {"name": "knee_flexion", "side": "left", "unit": "radians", "value": 1.3},
    ])
    payload["movements"].append({"movement": "lunge", "conditions": FIXTURE["conditions"], "confidence": 0.9})
    delta = next(row for row in complete(client, payload)["comparisons"] if row["movement"] == "squat")
    assert delta["status"] == "partial" and delta["score_difference"] == 29
    assert delta["limitations"] == ["joint_metric_unit_mismatch"] and delta["joint_metric_differences"] == []
    result = client.get("/api/progress", params={
        "baseline_session_id": str(BASELINE_ID), "reassessment_session_id": str(REASSESSMENT_ID), "movement": "lunge",
    }).json()["requested_comparison"]
    assert result["status"] == "incompatible" and result["limitations"] == ["movement_mismatch"]


def test_assessment_retries_conflicts_and_owner_scope(context):
    app, client, _, now = context
    payload = assessment(now)
    payload["safety_intake"] = {**INTAKE, "red_flags": {**FLAGS, "chest_pain": True}}
    result = complete(client, payload)
    assert complete(client, payload) == result
    assert len(result["alerts"]["alerts"]) == 1
    payload["movements"][0]["score"] = 55
    response = client.post("/api/assessment/complete", json=payload)
    assert response.status_code == 409 and response.json()["code"] == "duplicate_record"
    assert client.get("/api/progress").json()["assessment_count"] == 1
    assert client.get("/api/progress").json()["assessments"][0]["assessment"]["movements"][0]["score"] == 62
    alert_id = result["alerts"]["alerts"][0]["id"]
    app.dependency_overrides[get_current_user_id] = lambda: UUID(int=99)
    assert client.get("/api/progress").json()["assessment_count"] == 0
    assert client.get("/api/alerts").json()["alerts"] == []
    assert client.post(f"/api/alerts/{alert_id}/acknowledge").status_code == 404


def test_pain_trends_use_distinct_days_configurable_thresholds_and_sides(context):
    _, client, repository, now = context
    assert client.get("/api/pain/trends").json()["status"] == "insufficient_data"
    seed_pain(repository, now)
    data = client.get("/api/pain/trends").json()
    assert data["professional_review_required"] is True
    assert {(row["region"], row["side"]): row["status"] for row in data["trends"]} == {
        (row["region"], row["side"]): row["status"] for row in FIXTURE["symptom_series"]
    }
    for minutes_ago in (10, 20):
        repository.add_pain(get_current_user_id(), PainRecord(
            id=uuid4(), recorded_at=now - timedelta(days=1, minutes=minutes_ago), **pain_report("wrist", "left", 4),
        ))
    config = LongitudinalRules(minimum_pain_days=4)
    custom = TestClient(create_app(repository, longitudinal_rules=config)).get("/api/pain/trends").json()
    assert custom["status"] == "insufficient_data"
    wrist = next(row for row in custom["trends"] if row["region"] == "wrist")
    assert wrist["points"][-1]["intensity"] == 0


def test_screening_pain_and_injury_alerts_acknowledgement_and_deduplication(context):
    _, client, _, _ = context
    injury = client.post("/api/injury-history", json={
        "region": "knee", "side": "left", "injury_type": "synthetic", "injury_date": "2024-01-01",
        "recovery_status": "ongoing", "professional_clearance_status": "not_cleared",
    })
    assert injury.status_code == 201
    pain = client.post("/api/pain", json=pain_report("knee", "left", 0, red_flags={**FLAGS, "chest_pain": True}))
    assert pain.status_code == 201
    direct = {**INTAKE, "red_flags": {**FLAGS, "unable_to_bear_weight": True}}
    assert client.post("/api/safety/check", json=direct).json()["status"] == "urgent"
    assert client.post("/api/screening/generate", json=direct).json()["safety"]["status"] == "urgent"
    feed = client.get("/api/alerts").json()
    assert feed == client.get("/api/alerts").json()
    assert feed["highest_severity"] == "urgent" and feed["unacknowledged_count"] == 3
    by_source = {row["source"]: row for row in feed["alerts"]}
    assert by_source["pain_report"]["reason_codes"] == ["red_flag_chest_pain"]
    assert by_source["screening"]["severity"] == "urgent"
    assert by_source["injury"]["reason_codes"] == ["injury_clearance_denied"]
    path = f'/api/alerts/{by_source["pain_report"]["id"]}/acknowledge'
    acknowledged = client.post(path).json()
    assert acknowledged["acknowledged_at"] and client.post(path).json() == acknowledged
    assert acknowledged["recommended_next_action"] == by_source["pain_report"]["recommended_next_action"]
    assert client.get("/api/alerts").json()["unacknowledged_count"] == 2


def test_practice_adherence_retries_and_missing_plans(context):
    _, client, _, now = context
    for index, percent in enumerate(FIXTURE["practice_completion_percent"], start=10):
        record = {"id": str(UUID(int=index)), "movement": "squat", "completion_percent": percent, "recorded_at": now.isoformat()}
        assert client.post("/api/progress", json=record).status_code == 200
        assert client.post("/api/progress", json=record).status_code == 200
        assert client.post("/api/progress", json={**record, "completion_percent": 20}).status_code == 409
    summary = client.get("/api/progress").json()["practice_adherence"]
    assert (summary["logged_sessions"], summary["completed_sessions"]) == (2, 1)
    assert summary["mean_completion_percent"] == 75 and summary["completion_rate_percent"] == 50
    assert client.post("/api/progress", json={**record, "id": str(uuid4()), "plan_id": str(uuid4())}).status_code == 404


def test_baseline_skips_legacy_observations_without_conditions(context):
    _, client, _, now = context
    complete(client, assessment(now, conditions=None))
    complete(client, assessment(now, "reassessment", session_id=REASSESSMENT_ID, days_ago=0))
    trend = client.get("/api/progress").json()["movement_trends"][0]
    assert trend["baseline_session_id"] == str(REASSESSMENT_ID)
    assert [row["comparable_score"] for row in trend["points"]] == [None, 91]


def test_supabase_uses_verified_owner_and_separate_server_credentials():
    owner = str(uuid4())
    stored_assessment = stored_alert = None

    def respond(request):
        nonlocal stored_assessment, stored_alert
        path = request.url.path
        if path == "/rest/v1/rpc/safemove_complete_assessment":
            assert request.headers["apikey"] == "sb_secret_test" and "Authorization" not in request.headers
            body = json.loads(request.content)
            assert body["owner_id"] == owner
            assert len(body["fingerprint"]) == 64
            stored_assessment = body["assessment"]
            alert = body["alert"]
            stored_alert = {**alert, "severity": alert["safety_status"], "recommended_next_action": alert["escalation_message"]}
            return httpx.Response(204)
        if path == "/rest/v1/safety_alerts" and request.method == "PATCH":
            assert request.headers["apikey"] == "sb_secret_test" and "Authorization" not in request.headers
            assert request.url.params["user_id"] == f"eq.{owner}"
            assert request.url.params["acknowledged_at"] == "is.null"
            stored_alert.update(json.loads(request.content))
            return httpx.Response(200, json=[stored_alert])
        assert request.headers["apikey"] == "sb_publishable_test"
        assert request.headers["Authorization"] == "Bearer caller"
        if path == "/auth/v1/user":
            return httpx.Response(200, json={"id": owner})
        if path == "/rest/v1/rpc/safemove_screening_history":
            return httpx.Response(200, json={"profile": None, "injuries": [], "recent_pain": []})
        assert request.url.params["user_id"] == f"eq.{owner}"
        if request.url.params.get("offset") not in (None, "0"):
            return httpx.Response(200, json=[])
        if path == "/rest/v1/assessment_sessions":
            movements = [{
                "movement": row["movement"], "score": row["score"],
                "observations": {k: v for k, v in row.items() if k not in ("movement", "score")},
            } for row in stored_assessment["movements"]]
            return httpx.Response(200, json=[{
                **stored_assessment, "id": stored_assessment["session_id"],
                "movement_results": movements, "completion_fingerprint": "stored",
            }])
        if path == "/rest/v1/safety_alerts":
            return httpx.Response(200, json=[stored_alert])
        assert path in ("/rest/v1/injury_history", "/rest/v1/pain_logs", "/rest/v1/progress_records")
        return httpx.Response(200, json=[])

    app = create_app(supabase=SupabaseAccess(
        "https://example.supabase.co", "sb_publishable_test", httpx.MockTransport(respond), write_key="sb_secret_test",
    ))
    with TestClient(app, headers={"Authorization": "Bearer caller"}) as client:
        result = complete(client, assessment(datetime.now(UTC), score=62.125))
        assert result["assessment"]["movements"][0]["score"] == 62.125
        assert client.get("/api/progress").json()["assessment_count"] == 1
        alert_id = result["alerts"]["alerts"][0]["id"]
        assert client.post(f"/api/alerts/{alert_id}/acknowledge").json()["acknowledged_at"]
