import json
from datetime import UTC, datetime, timedelta
from pathlib import Path
from uuid import uuid4

import pytest
from fastapi.testclient import TestClient

from app.main import create_app
from app.personalization.data_access import get_current_user_id
from app.personalization.repository import InMemoryUserIntelligenceRepository, RepositoryUnavailableError
from app.personalization.safe_gate import SafetyRules
from app.personalization.schemas import Movement, MovementCandidate, PainRecord
from app.personalization.sport_dna import SportDNA


@pytest.fixture
def synthetic():
    return json.loads((Path(__file__).parent / "fixtures" / "user_intelligence.json").read_text())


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
def client(synthetic):
    with TestClient(create_app(repository=InMemoryUserIntelligenceRepository())) as test_client:
        assert test_client.post("/api/profile", json=synthetic["profile"]).status_code == 201
        yield test_client


def test_empty_intake_and_missing_profile_fail_closed(intake):
    with TestClient(create_app(repository=InMemoryUserIntelligenceRepository())) as client:
        assert "missing_profile" in client.post("/api/safety/check", json=intake).json()["reason_codes"]
        result = client.post("/api/screening/generate").json()
    assert result["safety"]["status"] == "consult"
    assert result["safety"]["allowed_movements"] == []
    assert all(not movement["selected"] for movement in result["movements"])


@pytest.mark.parametrize(("field", "code"), [
    ("injury_history_confirmed", "injury_history_unconfirmed"),
    ("has_current_symptoms", "missing_current_symptoms"),
    ("red_flags", "missing_red_flag_answers"),
    ("professional_clearance", "professional_clearance_unconfirmed"),
])
def test_missing_critical_fields(client, intake, field, code):
    del intake[field]
    result = client.post("/api/safety/check", json=intake).json()
    assert result["status"] == "consult"
    assert code in result["reason_codes"]
    assert set(result["restricted_movements"]) == set(Movement)


@pytest.mark.parametrize(("updates", "code"), [
    ({"has_current_symptoms": True}, "missing_current_symptoms"),
    ({"has_current_symptoms": True, "current_symptoms": [{"region": "wrist"}]}, "incomplete_symptom_details"),
    ({"current_symptoms": [{"region": "wrist", "intensity": 1, "progression": "unchanged"}]},
     "conflicting_current_symptoms"),
    ({"professional_clearance": {"status": "cleared_with_restrictions"}}, "missing_professional_restrictions"),
    ({"professional_clearance": {"status": "cleared", "restricted_movements": ["jump"]}},
     "conflicting_professional_clearance"),
])
def test_conflicting_or_incomplete_intake_blocks_screening(client, intake, updates, code):
    result = client.post("/api/screening/generate", json={**intake, **updates}).json()
    assert result["safety"]["status"] == "consult"
    assert code in result["safety"]["reason_codes"]
    assert not any(movement["selected"] for movement in result["movements"])


@pytest.mark.parametrize("flag", [
    "chest_pain", "difficulty_breathing", "fainting_or_loss_of_consciousness",
    "new_numbness_or_weakness", "unable_to_bear_weight",
])
def test_urgent_flag_precedes_missing_data_and_clearance(client, flag):
    intake = {"red_flags": {flag: True}, "professional_clearance": {"status": "cleared"}}
    result = client.post("/api/screening/generate", json=intake).json()
    assert result["safety"]["status"] == "urgent"
    assert result["safety"]["reason_codes"] == [f"red_flag_{flag}"]
    assert result["safety"]["escalation_message"]
    assert not any(movement["selected"] for movement in result["movements"])


def test_unresolved_injury_wins_over_global_clearance(client, synthetic, intake):
    assert client.post("/api/injury-history", json=synthetic["injuries"][1]).status_code == 201
    intake["professional_clearance"] = {"status": "cleared"}
    result = client.post("/api/screening/generate", json=intake).json()
    assert result["safety"]["status"] == "consult"
    assert "unresolved_injury" in result["safety"]["reason_codes"]
    assert all(not movement["selected"] for movement in result["movements"])


def test_recent_logged_red_flag_wins_over_negative_current_answer(client, synthetic, intake):
    pain = synthetic["pain"]
    pain["red_flags"] = {**intake["red_flags"], "chest_pain": True}
    assert client.post("/api/pain", json=pain).status_code == 201
    result = client.post("/api/safety/check", json=intake).json()
    assert result["status"] == "urgent"
    assert result["reason_codes"] == ["red_flag_chest_pain"]


def test_old_or_other_users_pain_is_excluded(synthetic, intake):
    repository = InMemoryUserIntelligenceRepository()
    app = create_app(repository=repository)
    pain = synthetic["pain"]
    pain["red_flags"] = {**intake["red_flags"], "chest_pain": True}
    now = datetime.now(UTC)
    repository.add_pain(uuid4(), PainRecord(id=uuid4(), recorded_at=now, **pain))
    repository.add_pain(get_current_user_id(), PainRecord(id=uuid4(), recorded_at=now - timedelta(days=2), **pain))
    with TestClient(app) as client:
        assert client.post("/api/profile", json=synthetic["profile"]).status_code == 201
        assert client.post("/api/safety/check", json=intake).json()["status"] == "eligible"


def test_aspg_explains_all_candidates_and_preserves_unloaded_hinge(client, intake):
    assert client.patch("/api/profile", json={"primary_sport": "weightlifting"}).status_code == 200
    result = client.post("/api/screening/generate", json=intake).json()
    assert result["safety"]["status"] == "eligible"
    assert {entry["movement"] for entry in result["movements"]} == set(Movement)
    assert all(entry["explanation"] for entry in result["movements"])
    selected = [entry for entry in result["movements"] if entry["selected"]]
    assert [entry["movement"] for entry in selected] == ["squat", "deadlift"]
    assert selected[1]["variant"] == "unloaded"


def test_aspg_applies_both_reported_professional_restrictions_and_current_pain(client, intake):
    assert client.patch("/api/profile", json={"primary_sport": "weightlifting"}).status_code == 200
    intake["has_current_symptoms"] = True
    intake["current_symptoms"] = [{"region": "wrist", "intensity": 1, "progression": "improving"}]
    intake["professional_clearance"] = {"status": "cleared_with_restrictions", "restricted_movements": ["squat"]}
    result = client.post("/api/screening/generate", json=intake).json()
    assert result["safety"]["status"] == "caution"
    assert result["safety"]["restricted_movements"] == ["squat", "running", "jump"]
    decisions = {entry["movement"]: entry for entry in result["movements"]}
    assert "professional_movement_restrictions" in decisions["squat"]["reason_codes"]
    assert "current_or_recent_pain" in decisions["running"]["reason_codes"]
    assert [entry["movement"] for entry in result["movements"] if entry["selected"]] == ["deadlift"]


def test_aspg_applies_recovering_injury_without_unrestricted_screening(client, synthetic, intake):
    injury = {**synthetic["injuries"][0], "recovery_status": "recovering"}
    assert client.post("/api/injury-history", json=injury).status_code == 201
    result = client.post("/api/screening/generate", json=intake).json()
    assert result["safety"]["status"] == "caution"
    assert "injury_still_recovering" in result["safety"]["reason_codes"]
    assert set(result["safety"]["restricted_movements"]) >= {"lunge", "jump"}
    assert not any(entry["selected"] for entry in result["movements"])


def test_injected_sport_candidates_and_ai_payload_cannot_override_gate(synthetic, intake):
    sport = SportDNA({"badminton": tuple(
        MovementCandidate(movement=movement, explanation="Proposed by an injected provider.")
        for movement in Movement
    )})
    app = create_app(repository=InMemoryUserIntelligenceRepository(), sport_dna=sport)
    with TestClient(app) as client:
        assert client.post("/api/profile", json=synthetic["profile"]).status_code == 201
        intake["professional_clearance"] = {"status": "not_cleared"}
        body = {"safety_override": "eligible", "allowed_movements": ["jump"], "ai_recommendation": "jump"}
        assert client.post("/api/screening/generate", json={**intake, **body}).status_code == 422
        result = client.post("/api/screening/generate", json=intake).json()
    assert result["safety"]["status"] == "consult"
    assert all(not movement["selected"] for movement in result["movements"])


def test_rules_can_be_configured_conservatively(synthetic, intake):
    app = create_app(repository=InMemoryUserIntelligenceRepository(), safety_rules=SafetyRules(consult_pain_intensity=2))
    with TestClient(app) as client:
        assert client.post("/api/profile", json=synthetic["profile"]).status_code == 201
        intake["has_current_symptoms"] = True
        intake["current_symptoms"] = [{"region": "wrist", "intensity": 2, "progression": "unchanged"}]
        result = client.post("/api/safety/check", json=intake).json()
    assert result["status"] == "consult"
    assert "pain_intensity_requires_review" in result["reason_codes"]


def test_data_outage_blocks_candidates_and_preserves_reported_urgent_escalation(intake):
    class UnavailableRepository(InMemoryUserIntelligenceRepository):
        def screening_history(self, user_id, since):
            raise RepositoryUnavailableError

    with TestClient(create_app(repository=UnavailableRepository())) as client:
        assert client.post("/api/screening/generate", json=intake).status_code == 503
        intake["red_flags"]["chest_pain"] = True
        result = client.post("/api/screening/generate", json=intake).json()
    assert result["safety"]["status"] == "urgent"
    assert all(not movement["selected"] for movement in result["movements"])
