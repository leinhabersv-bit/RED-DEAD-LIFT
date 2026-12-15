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


def test_public_info_explains_missing_accounts_without_claiming_provider_readiness():
    with TestClient(create_app(enable_personalization=False)) as client:
        response = client.get("/api/info")
        assert response.headers["cache-control"] == "no-store"
        assert response.json()["integrations"] == dict.fromkeys(
            ["supabase", "elevenlabs", "adaption_ai"], "unconfigured"
        )
        for provider in response.json()["provider_status"].values():
            assert provider["reason"] == "account_service_required"


def test_production_account_service_does_not_default_to_mock_ai(monkeypatch):
    monkeypatch.setenv("VERCEL_ENV", "production")
    monkeypatch.setenv("ADAPTION_ENABLED", "0")
    monkeypatch.delenv("ADAPTION_MODE", raising=False)
    monkeypatch.delenv("SAFEMOVE_ENABLE_MOCK", raising=False)
    with TestClient(create_app(supabase=SupabaseAccess("https://example.supabase.co", "sb_publishable_test"))) as client:
        info = client.get("/api/info").json()
        assert info["integrations"]["adaption_ai"] == "unconfigured"
        assert info["provider_status"]["adaption_ai"]["reason"] == "disabled"
