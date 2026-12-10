import json
from pathlib import Path
from uuid import uuid4

import httpx
import pytest
from fastapi.testclient import TestClient
from jwt import encode

from app.main import create_app
from app.personalization.data_access import SupabaseAccess
from app.personalization.supabase_repository import SupabaseUserIntelligenceRepository


def test_supabase_requires_verified_identity_and_scopes_profile_injuries_and_screening():
    owner, stranger, anonymous = (str(uuid4()) for _ in range(3))
    tokens = {"owner": owner, "stranger": stranger, "anonymous": anonymous}
    fixtures = json.loads((Path(__file__).parent / "fixtures" / "user_intelligence.json").read_text())
    profile = {**fixtures["profile"], "id": str(uuid4()), "user_id": owner}
    injury = {**fixtures["injuries"][0], "id": str(uuid4()), "user_id": owner}
    calls = []

    def respond(request):
        token = request.headers["Authorization"].removeprefix("Bearer ")
        user_id = tokens.get(token)
        assert request.headers["apikey"] == "sb_publishable_test"
        calls.append((request.url.path, token))
        if request.url.path == "/auth/v1/user":
            if user_id is None:
                return httpx.Response(401)
            return httpx.Response(200, json={"id": user_id, "is_anonymous": token == "anonymous"})
        assert token in ("owner", "stranger")
        if request.url.path == "/rest/v1/rpc/safemove_screening_history":
            assert set(json.loads(request.content)) == {"since"}
            history = {"profile": None, "injuries": [], "recent_pain": []}
            if user_id == owner:
                history.update(profile=profile, injuries=[injury])
            return httpx.Response(200, json=history)
        assert request.url.params["user_id"] == f"eq.{user_id}"
        if request.url.path == "/rest/v1/user_profiles":
            return httpx.Response(200, json=[profile] if user_id == owner else [])
        if request.url.path == "/rest/v1/injury_history":
            assert request.method == "PATCH"
            assert request.url.params["id"] == f"eq.{injury['id']}"
            assert json.loads(request.content) == {"recovery_status": "ongoing"}
            return httpx.Response(200, json=[])
        raise AssertionError(request.url)

    app = create_app(supabase=SupabaseAccess(
        "https://example.supabase.co", "sb_publishable_test", httpx.MockTransport(respond),
    ))
    headers = {token: {"Authorization": f"Bearer {token}"} for token in ("owner", "stranger", "anonymous", "invalid")}
    with TestClient(app) as client:
        assert client.get("/api/profile").status_code == 401
        assert calls == []
        assert client.get("/api/profile", headers=headers["invalid"]).status_code == 401
        assert client.get("/api/profile", headers=headers["anonymous"]).status_code == 403
        assert client.get("/api/profile", headers=headers["owner"]).json()["id"] == profile["id"]
        assert client.get("/api/profile", headers=headers["stranger"]).status_code == 404
        response = client.patch(
            f"/api/injury-history/{injury['id']}", headers=headers["stranger"], json={"recovery_status": "ongoing"},
        )
        assert response.status_code == 404
        stranger_result = client.post("/api/safety/check", headers=headers["stranger"]).json()
        owner_result = client.post("/api/safety/check", headers=headers["owner"]).json()
        assert "missing_profile" in stranger_result["reason_codes"]
        assert "missing_profile" not in owner_result["reason_codes"]
        assert client.post(
            "/api/safety/check", headers=headers["stranger"], json={"user_id": owner},
        ).status_code == 422


@pytest.mark.parametrize("environment", [None, "production"])
def test_unconfigured_auth_keeps_shared_demo_private(environment, monkeypatch):
    if environment is None:
        monkeypatch.delenv("SAFEMOVE_ENV")
    else:
        monkeypatch.setenv("SAFEMOVE_ENV", environment)
    with TestClient(create_app()) as client:
        assert client.get("/health").status_code == 200
        response = client.get("/api/pain")
        assert response.status_code == 503
        assert response.headers["Cache-Control"] == "private, no-store"
        assert response.json()["code"] == "data_unavailable"


@pytest.mark.parametrize("reply", ["auth_invalid_identity", "auth_timeout", "rest_invalid_json", "rest_invalid_row"])
def test_failed_auth_or_unusable_supabase_response_returns_a_private_503(reply):
    owner = str(uuid4())

    def respond(request):
        if request.url.path == "/auth/v1/user":
            if reply == "auth_timeout":
                raise httpx.ReadTimeout("Synthetic timeout", request=request)
            return httpx.Response(200, json={"id": 123 if reply == "auth_invalid_identity" else owner})
        if reply == "rest_invalid_json":
            return httpx.Response(200, content=b"synthetic non-JSON payload")
        return httpx.Response(200, json=[{"age": "synthetic invalid field"}])

    app = create_app(supabase=SupabaseAccess(
        "https://example.supabase.co", "sb_publishable_test", httpx.MockTransport(respond),
    ))
    with TestClient(app, headers={"Authorization": "Bearer fixture"}) as client:
        response = client.get("/api/profile")
    assert response.status_code == 503
    assert response.headers["Cache-Control"] == "private, no-store"
    assert response.json() == {"code": "data_unavailable", "message": "SafeMove data is temporarily unavailable."}


def test_inserts_use_verified_owner_and_database_generated_ids_and_timestamps():
    owner = str(uuid4())
    fixtures = json.loads((Path(__file__).parent / "fixtures" / "user_intelligence.json").read_text())
    db_profile_id, db_pain_id = (str(uuid4()) for _ in range(2))
    recorded_at = "2026-12-09T12:00:00Z"
    profile_created = False

    def respond(request):
        nonlocal profile_created
        if request.url.path == "/auth/v1/user":
            return httpx.Response(200, json={"id": owner})
        assert request.headers["Prefer"] == "return=representation"
        body = json.loads(request.content)
        assert body.pop("user_id") == owner
        assert "id" not in body and "recorded_at" not in body
        if request.url.path == "/rest/v1/user_profiles":
            if profile_created:
                return httpx.Response(409, json={"code": "23505"})
            profile_created = True
            return httpx.Response(201, json=[{**body, "id": db_profile_id}])
        assert request.url.path == "/rest/v1/pain_logs"
        return httpx.Response(201, json=[{**body, "id": db_pain_id, "recorded_at": recorded_at}])

    app = create_app(supabase=SupabaseAccess(
        "https://example.supabase.co", "sb_publishable_test", httpx.MockTransport(respond),
    ))
    with TestClient(app, headers={"Authorization": "Bearer owner"}) as client:
        assert client.post("/api/profile", json=fixtures["profile"]).json()["id"] == db_profile_id
        assert client.post("/api/profile", json=fixtures["profile"]).status_code == 409
        record = client.post("/api/pain", json=fixtures["pain"]).json()
        assert record["id"] == db_pain_id
        assert record["recorded_at"] == recorded_at


def test_supabase_repository_rejects_mismatched_identity_before_any_request():
    def unexpected_request(request):
        pytest.fail(f"No data request expected for an identity mismatch: {request.url.path}")

    with httpx.Client(transport=httpx.MockTransport(unexpected_request)) as client:
        repository = SupabaseUserIntelligenceRepository(client, uuid4())
        with pytest.raises(PermissionError):
            repository.get_profile(uuid4())


@pytest.mark.parametrize("key", [
    "sb_secret_test",
    encode({"role": "service_role"}, "a-key-long-enough-for-a-test-token", algorithm="HS256"),
])
def test_configuration_rejects_privileged_api_keys(key):
    with pytest.raises(ValueError, match="publishable"):
        SupabaseAccess("https://example.supabase.co", key)
