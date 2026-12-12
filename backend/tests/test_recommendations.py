import json
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from app.main import create_app
from app.personalization.recommendation_schemas import FindingCode, PracticeLibrary
from app.personalization.repository import InMemoryUserIntelligenceRepository, RepositoryUnavailableError
from app.personalization.schemas import Movement
from conftest import seed_squat


FIXTURES = Path(__file__).parent / "fixtures"
ANALYSES = json.loads((FIXTURES / "synthetic_movement_analysis.json").read_text())["analyses"]
ENDPOINTS = {
    "/api/recommendations": ("recommendations", []),
    "/api/coach/session": ("messages", []),
    "/api/plan/generate": ("plan", None),
}


@pytest.fixture
def intake():
    return {
        "injury_history_confirmed": True,
        "has_current_symptoms": False,
        "red_flags": {
            "chest_pain": False,
            "difficulty_breathing": False,
            "fainting_or_loss_of_consciousness": False,
            "new_numbness_or_weakness": False,
            "unable_to_bear_weight": False,
        },
        "professional_clearance": {"status": "not_required"},
    }


@pytest.fixture
def user_data():
    return json.loads((FIXTURES / "user_intelligence.json").read_text())


@pytest.fixture
def client(user_data):
    with TestClient(create_app(repository=InMemoryUserIntelligenceRepository())) as client:
        assert client.post("/api/profile", json=user_data["profile"]).status_code == 201
        yield client


def post_guidance(client, analysis, intake, *, revision=1, reference=None):
    if reference is None:
        reference = seed_squat(client, analysis, intake, revision=revision) if analysis else {"safety_intake": intake}
    responses = []
    for endpoint in ENDPOINTS:
        response = client.post(endpoint, json=reference)
        assert response.status_code == 200, response.text
        responses.append(response.json())
    assert responses[0]["decision"] == responses[1]["decision"] == responses[2]["decision"]
    assert responses[0]["safety"] == responses[1]["safety"] == responses[2]["safety"]
    return responses


def assert_no_guidance(results, reason_code, safety_status="eligible"):
    assert results[0]["safety"]["status"] == safety_status
    assert results[0]["decision"]["reason_code"] == reason_code
    for response, (field, empty) in zip(results, ENDPOINTS.values(), strict=True):
        assert response[field] == empty


def test_synthetic_fixtures_cover_all_movements_and_findings():
    assert {analysis["movement"] for analysis in ANALYSES} == set(Movement)
    assert {finding["code"] for analysis in ANALYSES for finding in analysis["findings"]} == set(FindingCode)


def test_squat_produces_consistent_explainable_guidance(client, intake):
    analysis = ANALYSES[0]
    result = post_guidance(client, analysis, intake)
    recommendations, coach, plan = result
    findings = sorted(finding["code"] for finding in analysis["findings"])
    assert recommendations["decision"]["status"] == "available"
    assert [entry["finding_code"] for entry in recommendations["recommendations"]] == findings
    assert [entry["finding_code"] for entry in coach["messages"]] == findings
    for recommendation, message in zip(recommendations["recommendations"], coach["messages"], strict=True):
        assert recommendation["observation"] == message["observation"]
        assert recommendation["confidence"] == message["confidence"]
        assert recommendation["reason"] and recommendation["practice_name"]
        assert message["focus"] and message["practice_cue"] and message["stop_conditions"] and message["limitations"]
    assert plan["plan"]["movement"] == analysis["movement"]
    activity, = plan["plan"]["activities"]
    assert activity["finding_codes"] == findings
    assert activity["practice_id"] == recommendations["recommendations"][0]["practice_id"]
    assert activity["name"] and activity["objective"] and activity["instructions"]
    assert any(activity["suggested_amount"].values())
    assert activity["rest_guidance"] and activity["progression_conditions"] and activity["safety_restrictions"]
    reversed_analysis = {**analysis, "findings": list(reversed(analysis["findings"]))}
    assert result == post_guidance(client, reversed_analysis, intake)


def test_sport_context_comes_from_current_profile(client, intake):
    squat = ANALYSES[0]
    result = post_guidance(client, squat, intake)[0]
    assert result["decision"]["sport_context"] is None
    assert client.patch("/api/profile", json={"primary_sport": "weightlifting"}).status_code == 200
    result = post_guidance(client, squat, intake, revision=2)[0]
    assert result["decision"]["sport_context"]["mapping_key"] == "weightlifting"
    assert result["recommendations"]


@pytest.mark.parametrize(("changes", "reason"), [
    ({"status": None}, "analysis_unavailable"),
    ({"status": "low_confidence"}, "analysis_unavailable"),
    ({"confidence": None}, "analysis_unavailable"),
    ({"confidence": 0.79}, "assessment_confidence_too_low"),
    ({"findings": None}, "no_findings"),
    ({"findings": []}, "no_findings"),
])
def test_low_confidence_and_missing_analysis_fields_abstain(client, intake, changes, reason):
    assert_no_guidance(post_guidance(client, {**ANALYSES[0], **changes}, intake), reason)


def test_missing_analysis_and_missing_intake_are_safe(client, intake):
    assert_no_guidance(post_guidance(client, None, intake), "analysis_required")
    assert_no_guidance(post_guidance(client, ANALYSES[0], {}), "safety_paused", "consult")


def test_mixed_unknown_and_low_confidence_findings_do_not_leak_into_guidance(client, intake):
    analysis = {**ANALYSES[0], "confidence": 0.80, "findings": [
        {"code": "future_finding", "confidence": 1},
        {"code": "movement_instability"},
        {"code": "bilateral_asymmetry", "confidence": 0.99},
        {"code": "bilateral_asymmetry", "confidence": 0.54},
        {"code": "movement_control_deviation", "confidence": 0.83},
    ]}
    recommendations, coach, plan = post_guidance(client, analysis, intake)
    assert recommendations["decision"]["excluded_findings"] == [
        {"code": "bilateral_asymmetry", "reason_code": "low_finding_confidence"},
        {"code": "future_finding", "reason_code": "unknown_finding"},
        {"code": "movement_instability", "reason_code": "missing_finding_confidence"},
    ]
    assert [r["confidence"] for r in recommendations["recommendations"]] == [0.80]
    assert [m["finding_code"] for m in coach["messages"]] == ["movement_control_deviation"]
    assert plan["plan"]["activities"][0]["finding_codes"] == ["movement_control_deviation"]


@pytest.mark.parametrize(("findings", "rep_count", "exclusion"), [
    ([{"code": "future_finding", "confidence": 0.90}], 3, "unknown_finding"),
    ([{"code": "movement_deterioration", "confidence": 0.90}], None, "insufficient_repetitions"),
    ([{"code": "repetition_inconsistency", "confidence": 0.90}], 1, "insufficient_repetitions"),
    ([{"code": "movement_instability", "confidence": 0.65}], 3, "low_finding_confidence"),
])
def test_no_accepted_finding_returns_no_plan(client, intake, findings, rep_count, exclusion):
    analysis = {**ANALYSES[0], "findings": findings, "reps": rep_count,
                "forecast": {"findings": ANALYSES[0]["findings"]}}
    results = post_guidance(client, analysis, intake)
    assert_no_guidance(results, "no_supported_findings")
    assert results[0]["decision"]["excluded_findings"][0]["reason_code"] == exclusion


def test_stored_injury_and_pain_override_high_confidence(client, intake, user_data):
    assessment = ANALYSES[0]
    reference = seed_squat(client, assessment, intake)
    assert post_guidance(client, assessment, intake, reference=reference)[2]["plan"]
    assert client.post("/api/injury-history", json=user_data["injuries"][1]).status_code == 201
    results = post_guidance(client, assessment, intake, reference=reference)
    assert_no_guidance(results, "safety_paused", "consult")
    assert "unresolved_injury" in results[0]["safety"]["reason_codes"]
    pain = {**user_data["pain"], "red_flags": {**intake["red_flags"], "chest_pain": True}}
    assert client.post("/api/pain", json=pain).status_code == 201
    results = post_guidance(client, assessment, intake, reference=reference)
    assert_no_guidance(results, "safety_paused", "urgent")
    assert results[0]["safety"]["reason_codes"] == ["red_flag_chest_pain"]
    assert results[0]["safety"]["escalation_message"]


def test_caution_filters_assessed_movements_and_library_contraindications(client, intake):
    intake.update(has_current_symptoms=True, current_symptoms=[
        {"region": "wrist", "intensity": 1, "progression": "unchanged"},
    ])
    results = post_guidance(client, ANALYSES[0], intake)
    assert "squat" in results[0]["safety"]["allowed_movements"]
    assert_no_guidance(results, "practice_unavailable", "caution")
    assert {entry["reason_code"] for entry in results[0]["decision"]["excluded_findings"]} == {"practice_contraindicated"}
    clearance = {**intake, "has_current_symptoms": False, "current_symptoms": [], "professional_clearance": {
        "status": "cleared_with_restrictions", "restricted_movements": ["jump"],
    }}
    plan = post_guidance(client, ANALYSES[0], clearance)[2]["plan"]
    assert plan["activities"][0]["progression_conditions"] == ["Repeat SAFE-GATE before considering any progression."]


def test_professional_restriction_blocks_squat(client, intake):
    intake["professional_clearance"] = {"status": "cleared_with_restrictions", "restricted_movements": ["squat"]}
    results = post_guidance(client, ANALYSES[0], intake)
    assert "squat" not in results[0]["safety"]["allowed_movements"]
    assert_no_guidance(results, "movement_restricted", "caution")


def test_practice_library_is_configurable(intake, user_data):
    library = PracticeLibrary(version="synthetic-empty-test", practices=())
    with TestClient(create_app(repository=InMemoryUserIntelligenceRepository(), practice_library=library)) as client:
        assert client.post("/api/profile", json=user_data["profile"]).status_code == 201
        results = post_guidance(client, ANALYSES[0], intake)
    assert_no_guidance(results, "practice_unavailable")
    assert results[0]["decision"]["practice_library_version"] == library.version
    assert {entry["reason_code"] for entry in results[0]["decision"]["excluded_findings"]} == {"no_matching_practice"}


def test_data_outage_and_current_urgent_flag(intake):
    class UnavailableRepository(InMemoryUserIntelligenceRepository):
        def screening_history(self, user_id, since):
            raise RepositoryUnavailableError

    with TestClient(create_app(repository=UnavailableRepository())) as client:
        for endpoint in ENDPOINTS:
            response = client.post(endpoint, json={"analysis": ANALYSES[0], "safety_intake": intake})
            assert response.status_code == 503
        intake["red_flags"]["unable_to_bear_weight"] = True
        assert_no_guidance(post_guidance(client, None, intake), "safety_paused", "urgent")


@pytest.mark.parametrize("confidence", [True, "0.9", -0.1, 1.1])
def test_malformed_confidence_returns_validation_error(client, intake, confidence):
    body = {"analysis": {**ANALYSES[0], "confidence": confidence}, "safety_intake": intake}
    response = client.post("/api/recommendations", json=body)
    assert response.status_code == 422
    assert response.json()["code"] == "validation_error"


def test_client_cannot_supply_safety_decision(client, intake):
    body = {"analysis": ANALYSES[0], "safety_intake": intake, "safety": {"status": "eligible"}}
    for endpoint in ENDPOINTS:
        assert client.post(endpoint, json=body).status_code == 422
