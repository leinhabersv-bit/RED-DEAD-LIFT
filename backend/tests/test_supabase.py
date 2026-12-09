"""Offline tests for Supabase configuration, credential scoping, and probes."""

import base64
import json
from pathlib import Path

from fastapi.testclient import TestClient
import httpx
import pytest

from backend.app.main import app
from backend.app.supabase_clients import privileged_client, user_client
from backend.app.supabase_config import (
    SupabaseConfigurationError,
    SupabaseSettings,
    load_supabase_settings,
)
from backend.mock_api.server import create_app
from backend.scripts.verify_supabase import main, verify

REF = "abcdefghijklmnopqrst"
PROJECT = f"https://{REF}.supabase.co"
DASHBOARD = f"https://supabase.com/dashboard/project/{REF}"
PUBLISHABLE = "sb_" + "publishable_" + "synthetic_fixture_public"
SECRET = "sb_" + "secret_" + "synthetic_fixture_private"


def jwt(role):
    payload = base64.urlsafe_b64encode(json.dumps({"role": role}).encode()).decode().rstrip("=")
    return "eyJhbGciOiJIUzI1NiJ9." + payload + ".syntheticsignature"


def settings(**overrides):
    return SupabaseSettings.from_mapping({
        "SUPABASE_URL": PROJECT,
        "SUPABASE_PUBLISHABLE_KEY": PUBLISHABLE,
        "SUPABASE_SECRET_KEY": SECRET,
        **overrides,
    })


def test_configuration_local_file_and_process_precedence(monkeypatch, tmp_path: Path):
    file = tmp_path / ".env"
    file.write_text(f"SUPABASE_URL={DASHBOARD}\nSUPABASE_PUBLISHABLE_KEY={PUBLISHABLE}\n")
    monkeypatch.setattr("backend.app.supabase_config.LOCAL_ENV", file)
    for name in ("SUPABASE_URL", "SUPABASE_PUBLISHABLE_KEY", "SUPABASE_SECRET_KEY",
                 "SUPABASE_ANON_KEY", "SUPABASE_SERVICE_ROLE_KEY"):
        monkeypatch.delenv(name, raising=False)
    assert load_supabase_settings().url == PROJECT
    assert load_supabase_settings().secret_key is None
    monkeypatch.setenv("SUPABASE_SECRET_KEY", SECRET)
    assert load_supabase_settings() == settings()
    assert SECRET not in repr(load_supabase_settings())


@pytest.mark.parametrize("url", [
    "http://abcdefghijklmnopqrst.supabase.co", PROJECT + "/rest/v1/",
    PROJECT + "@outside.invalid", PROJECT + ".outside.invalid", PROJECT + "?token=value",
    PROJECT + ":443", DASHBOARD + "/settings", "https://outside.invalid",
])
def test_invalid_project_origin_is_rejected_and_redacted(url):
    with pytest.raises(SupabaseConfigurationError, match="SUPABASE_URL") as exc:
        settings(SUPABASE_URL=url)
    assert url not in str(exc.value)


def test_missing_and_legacy_credentials():
    with pytest.raises(SupabaseConfigurationError, match="SUPABASE_URL is missing"):
        SupabaseSettings.from_mapping({})
    with pytest.raises(SupabaseConfigurationError, match="SUPABASE_PUBLISHABLE_KEY is missing"):
        settings(SUPABASE_PUBLISHABLE_KEY="")
    with pytest.raises(SupabaseConfigurationError, match="required for privileged"):
        with privileged_client(settings(SUPABASE_SECRET_KEY="")):
            pytest.fail("initialized without an explicit privileged credential")
    legacy = settings(
        SUPABASE_PUBLISHABLE_KEY="", SUPABASE_SECRET_KEY="",
        SUPABASE_ANON_KEY=jwt("anon"), SUPABASE_SERVICE_ROLE_KEY=jwt("service_role"),
    )
    assert legacy.publishable_key.get_secret_value() == jwt("anon")
    with pytest.raises(SupabaseConfigurationError, match="role") as exc:
        settings(SUPABASE_PUBLISHABLE_KEY=SECRET)
    assert SECRET not in str(exc.value)


def test_user_and_privileged_clients_send_distinct_credentials(monkeypatch):
    caller = jwt("authenticated")
    requests = []

    def respond(request):
        requests.append(request)
        return httpx.Response(200, json=[])

    original_client = httpx.Client

    def offline_client(**options):
        assert options["trust_env"] is False
        assert options["follow_redirects"] is False
        return original_client(**options, transport=httpx.MockTransport(respond))

    monkeypatch.setattr("backend.app.supabase_clients.httpx.Client", offline_client)
    with user_client(settings(), caller) as client:
        client.table("fixture_only").select("id").execute()
    with privileged_client(settings()) as client:
        client.table("fixture_only").select("id").execute()
        with pytest.raises(SupabaseConfigurationError, match="outside the configured origin"):
            client.options.httpx_client.get("https://outside.invalid/")
    public, private = requests
    assert public.url.path == private.url.path == "/rest/v1/fixture_only"
    assert public.headers["apikey"] == PUBLISHABLE
    assert public.headers["authorization"] == "Bearer " + caller
    assert private.headers["apikey"] == SECRET
    assert "authorization" not in private.headers
    for token in ("", SECRET, jwt("service_role")):
        with pytest.raises(SupabaseConfigurationError, match="user access JWT"):
            with user_client(settings(), token):
                pytest.fail("initialized a user client with a non-user credential")


def test_mock_and_existing_health_without_supabase(monkeypatch):
    monkeypatch.setenv("SAFEMOVE_ENV", "development")
    monkeypatch.setenv("SAFEMOVE_ENABLE_MOCK", "1")
    monkeypatch.setattr("backend.app.supabase_config.LOCAL_ENV", Path("fixture-missing.env"))
    for name in ("SUPABASE_URL", "SUPABASE_PUBLISHABLE_KEY", "SUPABASE_SECRET_KEY"):
        monkeypatch.delenv(name, raising=False)
    with TestClient(create_app(), base_url="http://127.0.0.1") as mock, TestClient(app) as real:
        assert mock.get("/health").headers["X-SafeMove-Mode"] == "mock"
        assert real.get("/health").status_code == 200


def test_live_probe_protocol_is_read_only_and_credentials_are_isolated():
    requests = []

    def respond(request):
        requests.append(request)
        return httpx.Response(200 if request.headers.get("apikey") else 401)

    result = verify(settings(SUPABASE_URL=DASHBOARD), transport=httpx.MockTransport(respond))
    assert result.succeeded
    assert [request.url.path for request in requests] == ["/auth/v1/health", "/auth/v1/health", "/rest/v1/"]
    assert [request.headers.get("apikey") for request in requests] == [None, PUBLISHABLE, SECRET]
    assert all(request.method == "GET" and request.url.host == f"{REF}.supabase.co" for request in requests)
    assert all("authorization" not in request.headers for request in requests)
    assert SECRET not in repr(result)


@pytest.mark.parametrize("exc,expected", [(httpx.ConnectError, "network_error"), (httpx.ReadTimeout, "timeout")])
def test_network_failure_and_timeout_redaction(exc, expected):
    def fail(request):
        raise exc("do not display " + SECRET, request=request)

    result = verify(settings(), transport=httpx.MockTransport(fail))
    assert result.network.outcome == expected
    assert result.publishable.outcome == result.secret.outcome == "skipped"
    assert SECRET not in repr(result)


def test_rejected_unavailable_and_redirect_probes():
    def respond(request):
        key = request.headers.get("apikey")
        if key == PUBLISHABLE:
            return httpx.Response(403)
        if key == SECRET:
            return httpx.Response(503)
        return httpx.Response(401)

    result = verify(settings(), transport=httpx.MockTransport(respond))
    assert (result.network.outcome, result.publishable.outcome, result.secret.outcome) == (
        "reachable", "rejected", "inconclusive",
    )

    def redirect(request):
        assert request.url.host == f"{REF}.supabase.co"
        return httpx.Response(302, headers={"Location": "https://outside.invalid"})

    assert verify(settings(), transport=httpx.MockTransport(redirect)).secret.outcome == "skipped"
    assert verify(settings(SUPABASE_SECRET_KEY=""), transport=httpx.MockTransport(respond)).secret.outcome == "skipped"


def test_cli_never_displays_response_bodies_or_key(monkeypatch, capsys):
    monkeypatch.setattr("backend.scripts.verify_supabase.load_supabase_settings", settings)
    monkeypatch.setattr(
        "backend.scripts.verify_supabase.verify",
        lambda config: verify(config, transport=httpx.MockTransport(lambda request: httpx.Response(401, text=SECRET))),
    )
    assert main() == 1
    output = capsys.readouterr().out
    assert "Publishable key: rejected (HTTP 401)" in output
    assert SECRET not in output
