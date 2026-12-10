"""Offline coverage for the shared provider boundary and read-only probes."""

import asyncio
from dataclasses import replace
from unittest.mock import AsyncMock

import httpx
from pydantic import SecretStr
import pytest

from backend.app.ai_providers import config as provider_config
from backend.app.ai_providers.config import ProviderConfiguration, ProviderConfigurationError, ProviderSettings
from backend.app.ai_providers.readiness import MAX_CATALOG_BYTES, check_catalog
from backend.app.ai_providers.reliability import (
    ProviderExecutor, ProviderFailure, ProviderObservation, ProviderResult,
)
from backend.app.ai_providers.safety import CoachingContext, optional_audio, select_guidance
from backend.mock_api.fixtures import adapter, load_fixture
from backend.scripts import verify_ai_providers

CANARY = "fixture-catalog-" + "private-value"
ADAPTION = ProviderSettings("adaption", True, SecretStr(CANARY), model_id="fixture-model")
ELEVENLABS = ProviderSettings("elevenlabs", True, SecretStr(CANARY), voice_id="fixture-voice")


def run(awaitable):
    return asyncio.run(awaitable)


def test_default_off_missing_and_mock_precedence():
    defaults = ProviderConfiguration.from_mapping({})
    assert not defaults.adaption.enabled and not defaults.elevenlabs.enabled
    configured = ProviderConfiguration.from_mapping({"ADAPTION_ENABLED": "1"})
    executor = ProviderExecutor()
    assert executor.availability(configured.adaption).state == "missing_credentials"
    assert executor.availability(ADAPTION).state == "unknown"
    mock = ProviderConfiguration.from_mapping({
        "SAFEMOVE_ENV": "development", "SAFEMOVE_ENABLE_MOCK": "1", "ADAPTION_ENABLED": "1",
        "ADAPTION_BASE_URL": "invalid", "ELEVENLABS_ENABLED": "1", "ELEVENLABS_API_KEY": CANARY,
    })
    assert mock.environment == "mock"
    assert not mock.adaption.enabled and not mock.elevenlabs.enabled
    assert mock.elevenlabs.api_key is None


@pytest.mark.parametrize("values,name", [
    ({"ADAPTION_ENABLED": "maybe"}, "ADAPTION_ENABLED"),
    ({"ADAPTION_ENABLED": "1", "ADAPTION_BASE_URL": "https://outside.invalid"}, "ADAPTION_BASE_URL"),
    ({"ADAPTION_ENABLED": "1", "ADAPTION_BASE_URL": "https://api.prod.adaptionlabs.ai@outside.invalid"},
     "ADAPTION_BASE_URL"),
    ({"ADAPTION_ENABLED": "1", "ADAPTION_TIMEOUT_SECONDS": "0"}, "ADAPTION_TIMEOUT_SECONDS"),
    ({"ADAPTION_ENABLED": "1", "ADAPTION_MAX_RETRIES": "3"}, "ADAPTION_MAX_RETRIES"),
    ({"ADAPTION_ENABLED": "1", "ADAPTION_MODEL_ID": "bad model"}, "ADAPTION_MODEL_ID"),
    ({"ADAPTION_ENABLED": "1", "ADAPTION_API_KEY": CANARY + "\ninvalid"}, "ADAPTION_API_KEY"),
    ({"SAFEMOVE_ENV": "production", "SAFEMOVE_ENABLE_MOCK": "1"}, "SAFEMOVE_ENABLE_MOCK"),
])
def test_configuration_errors_do_not_include_values(values, name):
    with pytest.raises(ProviderConfigurationError, match=name) as error:
        ProviderConfiguration.from_mapping(values)
    assert CANARY not in str(error.value)
    assert "outside.invalid" not in str(error.value)


def test_config_enabled_is_redacted_and_selects_proven_origins():
    config = ProviderConfiguration.from_mapping({
        "SAFEMOVE_ENV": "production", "ADAPTION_ENABLED": "true", "ADAPTION_API_KEY": CANARY,
        "ADAPTION_MODEL_ID": "fixture-model", "ADAPTION_ORGANIZATION_ID": "fixture-org",
        "ELEVENLABS_ENABLED": "true", "ELEVENLABS_API_KEY": CANARY, "ELEVENLABS_VOICE_ID": "fixture-voice",
    })
    assert config.adaption.origin == "https://api.prod.adaptionlabs.ai"
    assert config.adaption.organization_id == "fixture-org"
    assert config.elevenlabs.origin == "https://api.elevenlabs.io"
    assert config.elevenlabs.voice_id == "fixture-voice"
    assert CANARY not in repr(config)
    with pytest.raises(ProviderConfigurationError):
        replace(ADAPTION, max_retries=9)


def test_selected_configuration_uses_process_override_and_ignores_other_providers(tmp_path, monkeypatch):
    env_file = tmp_path / ".env"
    env_file.write_text(f"ADAPTION_ENABLED=0\nADAPTION_API_KEY={CANARY}\n", encoding="utf-8")
    monkeypatch.setattr(provider_config, "LOCAL_ENV", env_file)
    monkeypatch.setattr(provider_config.os, "environ", {
        "ADAPTION_ENABLED": "1", "ELEVENLABS_ENABLED": "1", "ELEVENLABS_BASE_URL": "invalid",
    })
    selected = provider_config.load_provider_configuration(only="adaption")
    assert selected.adaption.enabled and selected.adaption.api_key == SecretStr(CANARY)
    assert not selected.elevenlabs.enabled
    assert env_file.read_text(encoding="utf-8").startswith("ADAPTION_ENABLED=0\n")
    with pytest.raises(ProviderConfigurationError, match="ELEVENLABS_BASE_URL"):
        provider_config.load_provider_configuration()


@pytest.mark.parametrize("settings", [replace(ADAPTION, enabled=False), replace(ADAPTION, api_key=None)])
def test_disabled_or_missing_provider_never_calls_transport(settings):
    transport = httpx.MockTransport(lambda _: pytest.fail("Unexpected external call"))
    outcome = run(check_catalog(settings, ProviderExecutor(), transport=transport))
    assert outcome.observation.attempts == 0 and not outcome.ok


@pytest.mark.parametrize("settings,route,headers,body", [
    (
        replace(ADAPTION, organization_id="fixture-org"), "/api/v1/models",
        {"Authorization": f"Bearer {CANARY}", "X-Organization-Id": "fixture-org"},
        {"object": "list", "data": [{"id": "fixture-model"}]},
    ),
    (ELEVENLABS, "/v1/models", {"xi-api-key": CANARY}, [{"model_id": "fixture-model"}]),
])
def test_catalogs_use_verified_headers_and_validate_metadata(settings, route, headers, body):
    def send(request):
        assert str(request.url) == settings.origin + route
        assert request.method == "GET" and request.content == b""
        assert all(request.headers[name] == value for name, value in headers.items())
        return httpx.Response(200, json=body)

    executor = ProviderExecutor()
    result = run(check_catalog(settings, executor, transport=httpx.MockTransport(send)))
    assert result.ok and result.value.model_count == 1
    assert result.value.configured_model == ("listed" if settings.model_id else "unconfigured")
    assert executor.availability(settings).checked_at is not None
    assert executor.availability(settings).latency_ms >= 0


@pytest.mark.parametrize("response", [
    httpx.Response(200, json={"object": "list", "data": [{"id": 123}]}),
    httpx.Response(200, text="not JSON"),
    httpx.Response(200, content=b"x" * (MAX_CATALOG_BYTES + 1), headers={"Content-Type": "application/json"}),
    httpx.Response(200, content=b"[]", headers={"Content-Type": "application/json", "Content-Encoding": "synthetic"}),
])
def test_catalog_rejects_malformed_and_oversized_responses(response):
    result = run(check_catalog(ADAPTION, ProviderExecutor(), transport=httpx.MockTransport(lambda _: response)))
    assert result.observation.failure == ProviderFailure("invalid_response", 200)
    assert result.observation.attempts == 1


def test_redirect_never_forwards_credentials():
    def send(request):
        assert request.url.host == "api.prod.adaptionlabs.ai"
        return httpx.Response(302, headers={"Location": "https://outside.invalid"})

    result = run(check_catalog(ADAPTION, ProviderExecutor(), transport=httpx.MockTransport(send)))
    assert result.observation.failure.code == "request_rejected"
    assert result.observation.attempts == 1


@pytest.mark.parametrize("failure,code", [
    (httpx.ReadTimeout(CANARY), "timeout"), (httpx.ConnectError(CANARY), "network_error"),
])
def test_transport_failures_are_redacted_and_report_availability(caplog, failure, code):
    executor = ProviderExecutor()
    request = AsyncMock(side_effect=failure)
    caplog.set_level("INFO")
    result = run(executor.execute(ADAPTION, request, lambda _: "value"))
    assert request.await_count == 1
    assert executor.availability(ADAPTION).state == "degraded"
    assert result.observation.failure.code == code
    assert CANARY not in repr(result) and CANARY not in caplog.text


def test_total_attempt_deadline_and_cancellation():
    async def check():
        executor = ProviderExecutor()

        async def hangs():
            await asyncio.Event().wait()

        settings = replace(ADAPTION, timeout_seconds=1)
        result = await executor.execute(settings, hangs, lambda _: None)
        assert result.observation.failure.code == "timeout"
        operation = asyncio.create_task(executor.execute(settings, hangs, lambda _: None, replay_safe=True))
        await asyncio.sleep(0)
        operation.cancel()
        with pytest.raises(asyncio.CancelledError):
            await operation
        assert executor.availability(settings) == result.observation

    run(check())


def test_read_only_retry_bounded_and_respects_retry_after():
    executor = ProviderExecutor()
    limited = httpx.Response(429, headers={"Retry-After": "0"})
    ok = httpx.Response(200)
    request = AsyncMock(side_effect=[limited, ok])
    result = run(executor.execute(ADAPTION, request, lambda _: "done", replay_safe=True))
    assert result.value == "done" and result.observation.attempts == 2

    for headers in ({}, {"Retry-After": "99999999"}, {"Retry-After": "bad"}):
        request = AsyncMock(return_value=httpx.Response(429, headers=headers))
        result = run(ProviderExecutor().execute(ADAPTION, request, lambda _: None, replay_safe=True))
        assert result.observation.attempts == 1 and result.observation.failure.code == "rate_limited"
    request = AsyncMock(return_value=limited)
    result = run(executor.execute(replace(ADAPTION, max_retries=2), request, lambda _: None, replay_safe=True))
    assert result.observation.attempts == 3
    request.reset_mock()
    result = run(executor.execute(ADAPTION, request, lambda _: None))
    assert request.await_count == 1 and result.observation.attempts == 1


def context(status="eligible", analysis="movement/squat", movement="squat"):
    safety = adapter("SafetyDecision").validate_python(load_fixture(f"safety/{status}"))
    observation = adapter("AnalysisResponse").validate_python(load_fixture(analysis)) if analysis else None
    return CoachingContext(safety, observation, movement)


@pytest.mark.parametrize("ctx,expected", [
    (context("urgent"), "safety_hold"), (context("consult"), "safety_hold"),
    (context(analysis="movement/low_confidence"), "abstained"),
    (context(analysis=None), "assessment_unavailable"),
    (context(analysis="movement/deadlift"), "assessment_unavailable"),
    (context("caution", movement="deadlift"), "restricted"),
])
def test_deterministic_safety_blocks_providers_and_actionable_fallback(ctx, expected):
    choose = AsyncMock(side_effect=AssertionError("Provider must not be called"))
    decision = run(select_guidance(ctx, {"approved": "Visual guidance"}, fallback_id="approved", choose=choose))
    assert decision.gate == expected and decision.source == "blocked" and decision.value is None
    assert run(optional_audio(ctx, choose)) is None
    choose.assert_not_called()


def test_session_mismatch_blocks_provider_selection():
    ctx = context()
    ctx.safety.session_id = ctx.safety.id
    choose = AsyncMock(side_effect=AssertionError("Mismatched session sent to provider"))
    result = run(select_guidance(ctx, {"approved": "Reviewed guidance"}, fallback_id="approved", choose=choose))
    assert (result.source, result.gate, result.value) == ("blocked", "assessment_unavailable", None)
    choose.assert_not_called()


@pytest.mark.parametrize("code", ["timeout", "rate_limited", "authentication_failed", "invalid_response", "unavailable"])
def test_caution_only_exposes_reviewed_options_and_uses_deterministic_fallback(code):
    options = {"reviewed_caution": "Reviewed guidance for a permitted movement"}
    choose = AsyncMock(return_value=ProviderResult(None, ProviderObservation("degraded", failure=ProviderFailure(code))))
    result = run(select_guidance(context("caution"), options, fallback_id="reviewed_caution", choose=choose))
    choose.assert_awaited_once_with(("reviewed_caution",))
    assert (result.source, result.gate, result.value) == ("local_fallback", "allowed", options["reviewed_caution"])


def test_fallback_selection_accepts_only_approved_local_options():
    options = {"approved": "Reviewed local guidance"}
    assert run(select_guidance(context(), options)).source == "unavailable"
    failure = ProviderResult(None, ProviderObservation("unavailable", failure=ProviderFailure("unavailable")))
    choose = AsyncMock(return_value=failure)
    assert run(select_guidance(context(), options, fallback_id="approved", choose=choose)).source == "local_fallback"
    choose.assert_awaited_once_with(("approved",))
    choose.return_value = ProviderResult("invented", ProviderObservation("available"))
    assert run(select_guidance(context(), options, choose=choose)).source == "unavailable"
    choose.return_value = ProviderResult("approved", ProviderObservation("available"))
    assert run(select_guidance(context(), options, choose=choose)).value == options["approved"]
    assert run(optional_audio(context(), AsyncMock(return_value=failure))) is None
    assert run(optional_audio(context())) is None


def test_standalone_readiness_is_offline_by_default_and_redacted(monkeypatch, capsys):
    config = ProviderConfiguration("development", ADAPTION, ELEVENLABS)
    monkeypatch.setattr(verify_ai_providers, "load_provider_configuration", lambda: config)
    probe = AsyncMock(side_effect=AssertionError("Offline readiness attempted a request"))
    monkeypatch.setattr(verify_ai_providers, "check_catalog", probe)
    assert run(verify_ai_providers.run(live=False)) == 0
    assert capsys.readouterr().out == "Mode: offline configuration\nadaption: unknown\nelevenlabs: unknown\n"
    probe.assert_not_called()


@pytest.mark.parametrize("values,state,exit_code", [
    ({"ADAPTION_ENABLED": "1"}, "missing_credentials", 1),
    ({"SAFEMOVE_ENV": "mock", "ADAPTION_ENABLED": "1"}, "disabled", 0),
])
def test_selected_configuration_reports_missing_and_mock_without_io(values, state, exit_code, monkeypatch, capsys):
    monkeypatch.setattr(verify_ai_providers, "load_provider_configuration", lambda *, only:
                        ProviderConfiguration.from_mapping(values, only=only))
    probe = AsyncMock(side_effect=AssertionError("Offline readiness attempted a request"))
    monkeypatch.setattr(verify_ai_providers, "check_catalog", probe)
    assert run(verify_ai_providers.run(live=False, provider="adaption")) == exit_code
    assert capsys.readouterr().out == f"Mode: offline configuration\nadaption: {state}\n"
    probe.assert_not_called()


@pytest.mark.parametrize("status,model_ids,expected", [
    (200, ["second", "fixture-model", "second"], 'model IDs: ["fixture-model", "second"]'),
    (200, [], 'model IDs: []'),
    (200, [CANARY], "invalid_response (HTTP 200)"),
    (200, ["invalid\nidentifier"], "invalid_response (HTTP 200)"),
    (206, ["fixture-model"], "invalid_response (HTTP 206)"),
    (401, None, "Authentication rejected."),
    (403, None, "Catalog permission denied"),
    (429, None, "rate_limited (HTTP 429)"),
    (503, None, "unavailable (HTTP 503)"),
    (None, None, "No HTTP status available; HTTPS and authentication not verified."),
])
def test_selected_live_verifier_uses_one_simulated_get(status, model_ids, expected, monkeypatch, capsys):
    settings = replace(ADAPTION, max_retries=2, model_id="fixture-model" if model_ids else None)
    config = ProviderConfiguration("development", settings, ELEVENLABS)
    monkeypatch.setattr(verify_ai_providers, "load_provider_configuration", lambda *, only: config)
    requests = []

    def send(request):
        requests.append(request)
        if status is None:
            raise httpx.ReadTimeout(CANARY)
        if model_ids is None:
            return httpx.Response(status, text=CANARY, headers={"Retry-After": "0"})
        return httpx.Response(status, json={"object": "list", "data": [{"id": value} for value in model_ids]})

    async def probe(settings, executor):
        return await check_catalog(settings, executor, transport=httpx.MockTransport(send))

    monkeypatch.setattr(verify_ai_providers, "check_catalog", probe)
    succeeded = status == 200 and expected.startswith("model IDs:")
    assert run(verify_ai_providers.run(live=True, provider="adaption")) == (0 if succeeded else 1)
    assert len(requests) == 1
    request = requests[0]
    assert str(request.url) == "https://api.prod.adaptionlabs.ai/api/v1/models"
    assert request.method == "GET" and not request.content
    output = capsys.readouterr().out
    assert expected in output and CANARY not in output and "elevenlabs" not in output
    assert ("authenticated catalog accessible" in output) == succeeded
