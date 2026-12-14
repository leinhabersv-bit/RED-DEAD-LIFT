from fastapi.testclient import TestClient

from backend.app.main import create_app
from backend.app.personalization.data_access import SupabaseAccess
from backend.app.personalization.repository import InMemoryUserIntelligenceRepository


def test_info_reports_supabase_configured_when_attached(monkeypatch):
    monkeypatch.setenv("SAFEMOVE_ENABLE_MOCK", "1")
    in_memory = create_app(repository=InMemoryUserIntelligenceRepository())
    with TestClient(in_memory) as client:
        assert client.get("/api/info").json()["integrations"]["supabase"] == "pending"

    configured = create_app(supabase=SupabaseAccess("https://example.supabase.co", "sb_publishable_test"))
    with TestClient(configured) as client:
        assert client.get("/api/info").json()["integrations"]["supabase"] == "configured"


def test_cors_origins_env_extends_defaults_without_wildcard(monkeypatch):
    monkeypatch.setenv("SAFEMOVE_CORS_ORIGINS", "https://preview.example.com, * , https://app.example.com")
    app = create_app(enable_personalization=False)
    with TestClient(app) as client:
        ok = client.options(
            "/health",
            headers={"Origin": "https://preview.example.com", "Access-Control-Request-Method": "GET"},
        )
        assert ok.headers.get("access-control-allow-origin") == "https://preview.example.com"
        blocked = client.options(
            "/health",
            headers={"Origin": "https://unlisted.example.com", "Access-Control-Request-Method": "GET"},
        )
        assert blocked.headers.get("access-control-allow-origin") is None


def test_integrations_status_matches_contract_and_requires_auth(monkeypatch):
    monkeypatch.setenv("SAFEMOVE_ENABLE_MOCK", "0")
    unauth_app = create_app(supabase=SupabaseAccess("https://example.supabase.co", "sb_publishable_test"))
    with TestClient(unauth_app) as client:
        assert client.get("/api/integrations/status").status_code == 401

    monkeypatch.setenv("SAFEMOVE_ENABLE_MOCK", "1")
    app = create_app(repository=InMemoryUserIntelligenceRepository())
    with TestClient(app) as client:
        status_res = client.get("/api/integrations/status")
        assert status_res.status_code == 200
        body = status_res.json()
        assert body["data_mode"] in ("mock", "real")
        capabilities = {item["capability"] for item in body["capabilities"]}
        assert capabilities == {
            "coaching_explanation",
            "coaching_recommendation",
            "text_to_speech",
            "conversational_coaching",
        }
        for item in body["capabilities"]:
            assert set(item) == {
                "capability",
                "provider_name",
                "availability",
                "checked_at",
                "model_version",
                "failure",
            }
            assert item["availability"] in ("available", "unavailable", "degraded", "unknown")
