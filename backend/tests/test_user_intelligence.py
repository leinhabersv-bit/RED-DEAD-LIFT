import json
from datetime import UTC, datetime, timedelta
from pathlib import Path
from uuid import UUID, uuid4

import pytest
from fastapi.testclient import TestClient

from app.main import create_app
from app.personalization.repository import InMemoryUserIntelligenceRepository
from app.personalization.schemas import (
    Classification,
    Movement,
    MovementCandidate,
    PainCreate,
    PainRecord,
    ProfileCreate,
    SportDNAStatus,
)
from app.personalization.service import UserIntelligenceService
from app.personalization.sport_dna import SportDNA


@pytest.fixture
def synthetic():
    fixture = Path(__file__).parent / "fixtures" / "user_intelligence.json"
    return json.loads(fixture.read_text(encoding="utf-8"))


@pytest.fixture
def client():
    with TestClient(create_app()) as client:
        yield client


def assert_validation_error(response, field):
    assert response.status_code == 422
    assert response.json() == {
        "code": "validation_error",
        "message": f"Invalid request field '{field}'.",
    }


def test_profile_create_read_and_patch(client, synthetic):
    assert client.get("/api/profile").status_code == 404
    assert client.patch("/api/profile", json={"age": 27}).status_code == 404
    response = client.post("/api/profile", json=synthetic["profile"])
    assert response.status_code == 201
    created = response.json()
    UUID(created["id"])
    for field, value in synthetic["profile"].items():
        assert created[field] == value
    assert created["sport_dna"]["mapping_key"] == "badminton"
    assert client.post("/api/profile", json=synthetic["profile"]).status_code == 409
    assert client.get("/api/profile").json() == created

    response = client.patch("/api/profile", json={"primary_sport": "  Soccer  ", "age": 27})
    assert response.status_code == 200
    updated = response.json()
    assert updated["id"] == created["id"]
    assert updated["age"] == 27
    assert updated["primary_sport"] == "Soccer"
    assert updated["sport_dna"]["mapping_key"] == "football"
    assert updated["fitness_goals"] == created["fitness_goals"]
    assert client.get("/api/profile").json() == updated

    cleared = client.patch("/api/profile", json={"primary_sport": None}).json()
    assert cleared["primary_sport"] is None
    assert cleared["sport_dna"]["status"] == "no_sport_selected"
    non_athlete = client.patch("/api/profile", json={"classification": "non_athlete"}).json()
    assert non_athlete["sport_dna"]["mapping_key"] == "non_athlete"


@pytest.mark.parametrize("age", [-1, 0, 121, True, 26.0, "26"])
def test_profile_rejects_invalid_ages(client, synthetic, age):
    payload = {**synthetic["profile"], "age": age}
    assert_validation_error(client.post("/api/profile", json=payload), "body.age")


@pytest.mark.parametrize("field, value", [("age", None), ("training_days_per_week", 8), ("id", "manual")])
def test_profile_patch_rejects_invalid_fields_without_mutating_record(client, synthetic, field, value):
    created = client.post("/api/profile", json=synthetic["profile"]).json()
    assert_validation_error(client.patch("/api/profile", json={field: value}), f"body.{field}")
    assert client.get("/api/profile").json() == created


@pytest.mark.parametrize(
    "endpoint, fixture, field",
    [("profile", "profile", "activity_level"), ("injury-history", "injuries", "side"), ("pain", "pain", "onset")],
)
def test_missing_required_fields(client, synthetic, endpoint, fixture, field):
    payload = synthetic[fixture]
    if fixture == "injuries":
        payload = payload[0]
    del payload[field]
    assert_validation_error(client.post(f"/api/{endpoint}", json=payload), f"body.{field}")


def test_unsupported_sport_keeps_profile_usable(client, synthetic):
    payload = {**synthetic["profile"], "primary_sport": "Fencing"}
    response = client.post("/api/profile", json=payload)
    assert response.status_code == 201
    assert response.json()["primary_sport"] == "Fencing"
    assert response.json()["sport_dna"] == {
        "status": "unsupported_sport",
        "mapping_key": None,
        "candidates": [],
        "message": "The prototype has no screening candidates configured for this profile.",
    }


@pytest.mark.parametrize(
    "sport, expected_movements",
    [
        ("Football", (Movement.RUNNING, Movement.LUNGE)),
        ("basketball", (Movement.JUMP, Movement.SQUAT)),
        ("badminton", (Movement.LUNGE, Movement.JUMP)),
        ("running", (Movement.RUNNING, Movement.LUNGE)),
        ("cricket", (Movement.RUNNING, Movement.SQUAT)),
        ("weightlifting", (Movement.SQUAT, Movement.DEADLIFT)),
        ("general fitness", (Movement.SQUAT, Movement.LUNGE)),
    ],
)
def test_sport_dna_explains_each_configured_movement(sport, expected_movements):
    result = SportDNA().select(Classification.ATHLETE, sport)
    assert result.status is SportDNAStatus.MAPPED
    assert tuple(candidate.movement for candidate in result.candidates) == expected_movements
    assert all(candidate.explanation.strip() for candidate in result.candidates)


def test_sport_dna_supports_non_athletes_and_custom_configuration():
    result = SportDNA().select(Classification.NON_ATHLETE, "running")
    assert result.mapping_key == "non_athlete"
    assert [candidate.movement for candidate in result.candidates] == [Movement.SQUAT]

    candidate = MovementCandidate(movement=Movement.LUNGE, explanation="Samples a fencing stance.")
    custom = SportDNA({"Fencing": (candidate,)})
    assert custom.select(Classification.ATHLETE, " fencing ").candidates == (candidate,)
    assert custom.select(Classification.ATHLETE, "running").status is SportDNAStatus.UNSUPPORTED_SPORT


def test_injury_history_retains_and_individually_updates_multiple_injuries(client, synthetic):
    assert client.get("/api/injury-history").json() == []
    injuries = []
    for injury in synthetic["injuries"]:
        response = client.post("/api/injury-history", json=injury)
        assert response.status_code == 201
        record = response.json()
        UUID(record["id"])
        assert record == {**injury, "id": record["id"]}
        injuries.append(record)

    first, second = injuries
    assert first["id"] != second["id"]
    assert client.get("/api/injury-history").json() == injuries
    response = client.patch(
        f"/api/injury-history/{second['id']}",
        json={"recovery_status": "recovered", "professional_clearance_status": "cleared_with_restrictions"},
    )
    assert response.status_code == 200
    updated = response.json()
    assert updated == {**second, "recovery_status": "recovered", "professional_clearance_status": "cleared_with_restrictions"}
    assert client.get("/api/injury-history").json() == [first, updated]
    assert client.patch(f"/api/injury-history/{uuid4()}", json={}).status_code == 404
    assert_validation_error(client.patch("/api/injury-history/bad-id", json={}), "path.injury_id")


@pytest.mark.parametrize("injury_date", ["2024-02-30", "2024-02-12T00:00:00Z", "9999-01-01", 0])
def test_injury_validation_rejects_invalid_and_future_dates(client, synthetic, injury_date):
    payload = {**synthetic["injuries"][0], "injury_date": injury_date}
    assert_validation_error(client.post("/api/injury-history", json=payload), "body.injury_date")


@pytest.mark.parametrize("intensity", [-1, 11, "5", 5.0, 2.5, True])
def test_pain_rejects_invalid_intensities(client, synthetic, intensity):
    payload = {**synthetic["pain"], "intensity": intensity}
    assert_validation_error(client.post("/api/pain", json=payload), "body.intensity")


def test_pain_preserves_red_flag_answers_and_accepts_inclusive_limits(client, synthetic):
    payload = synthetic["pain"]
    before = datetime.now(UTC)
    for intensity in (0, 10):
        payload["intensity"] = intensity
        payload["red_flags"]["chest_pain"] = True
        response = client.post("/api/pain", json=payload)
        assert response.status_code == 201
        record = response.json()
        recorded_at = datetime.fromisoformat(record["recorded_at"])
        assert recorded_at.utcoffset() == UTC.utcoffset(recorded_at)
        assert before <= recorded_at <= datetime.now(UTC)
        UUID(record["id"])
        for field, value in payload.items():
            assert record[field] == value


def test_pain_requires_explicit_red_flag_answers_and_strict_booleans(client, synthetic):
    payload = synthetic["pain"]
    del payload["red_flags"]["difficulty_breathing"]
    response = client.post("/api/pain", json=payload)
    assert_validation_error(response, "body.red_flags.difficulty_breathing")
    payload["red_flags"]["difficulty_breathing"] = "false"
    response = client.post("/api/pain", json=payload)
    assert_validation_error(response, "body.red_flags.difficulty_breathing")
    assert client.get("/api/pain").json() == {"records": [], "body_map": {}}


def test_pain_map_groups_records_by_region_and_side_in_timestamp_order(client, synthetic):
    payload = synthetic["pain"]
    created = []
    for region, side in [("knee", "left"), ("knee", "right"), ("ankle", "bilateral"), ("knee", "left")]:
        response = client.post("/api/pain", json={**payload, "region": region, "side": side})
        assert response.status_code == 201
        created.append(response.json())

    first, right, bilateral, latest = created
    assert client.get("/api/pain").json() == {
        "records": list(reversed(created)),
        "body_map": {
            "knee": {"left": [latest["id"], first["id"]], "right": [right["id"]]},
            "ankle": {"bilateral": [bilateral["id"]]},
        },
    }


def test_service_keeps_users_separate_and_sorts_history_instead_of_write_order(synthetic):
    repository = InMemoryUserIntelligenceRepository()
    service = UserIntelligenceService(repository, SportDNA())
    one, other = uuid4(), uuid4()
    profile = ProfileCreate.model_validate(synthetic["profile"])
    assert service.create_profile(one, profile).id != service.create_profile(other, profile).id
    service.update_profile(one, {"age": 27})
    assert service.get_profile(other).age == 26

    data = PainCreate.model_validate(synthetic["pain"])
    now = datetime.now(UTC)
    newer = PainRecord(id=uuid4(), recorded_at=now, **data.model_dump())
    older = PainRecord(id=uuid4(), recorded_at=now - timedelta(days=1), **data.model_dump())
    repository.add_pain(one, newer)
    repository.add_pain(one, older)
    assert service.get_pain_history(one).records == (newer, older)
    assert service.get_pain_history(other).records == ()


def test_openapi_documents_feature_routes_and_error_shape(client):
    schema = client.get("/openapi.json").json()
    paths = schema["paths"]
    assert set(paths["/api/profile"]) == {"post", "get", "patch"}
    assert set(paths["/api/injury-history"]) == {"post", "get"}
    assert set(paths["/api/injury-history/{injury_id}"]) == {"patch"}
    assert set(paths["/api/pain"]) == {"post", "get"}
    error_schema = paths["/api/pain"]["post"]["responses"]["422"]["content"]["application/json"]["schema"]
    assert error_schema["$ref"] == "#/components/schemas/ApiError"
