"""Exercise the ElevenLabs boundaries with synthetic fixtures and no sockets."""

import asyncio
from dataclasses import replace
import json
from unittest.mock import AsyncMock

import httpx
from pydantic import SecretStr
import pytest

from backend.app.ai_providers.config import ProviderConfiguration, ProviderConfigurationError, ProviderSettings
from backend.app.ai_providers.readiness import check_catalog, check_voice_catalog
from backend.app.ai_providers.reliability import ProviderExecutor, ProviderFailure
from backend.app.ai_providers.safety import CoachingContext, optional_audio, select_guidance
from backend.app.ai_providers.voice import (
    MAX_AUDIO_BYTES, MAX_TEXT_CHARS, ApprovedVoiceLine, ElevenLabsVoice,
)
from backend.mock_api.fixtures import adapter, load_fixture
from backend.scripts import verify_ai_providers

CANARY = "voice-test-" + "private-header-value"
TEXT = "Pause between repetitions."
SETTINGS = ProviderSettings("elevenlabs", True, SecretStr(CANARY), max_retries=2,
                            model_id="fixture_model", voice_id="fixture_voice")
MP3_FRAME = bytes.fromhex("fff340c0") + bytes(100)


def context(status="eligible", movement="squat", scenario="squat"):
    return CoachingContext(
        adapter("SafetyDecision").validate_python(load_fixture(f"safety/{status}")),
        adapter("AnalysisResponse").validate_python(load_fixture(f"movement/{scenario}")),
        movement,
    )


def service(send, *, settings=SETTINGS, cache=False, authorized=True, zero_retention=False):
    return ElevenLabsVoice(
        settings, ProviderExecutor(), {"pause": ApprovedVoiceLine(TEXT, cacheable=True)},
        allow_synthesis=authorized, cache_static_audio=cache, zero_retention=zero_retention,
        transport=httpx.MockTransport(send),
    )


def sound(body=MP3_FRAME, media_type="audio/mpeg"):
    return httpx.Response(200, content=body, headers={"Content-Type": media_type})


@pytest.mark.parametrize("name", ["MODEL", "VOICE"])
@pytest.mark.parametrize("value", ["../path", "bad?query", "two words", "bad%20id", CANARY])
def test_invalid_settings_do_not_echo_values(name, value):
    with pytest.raises(ProviderConfigurationError) as exc:
        ProviderConfiguration.from_mapping({
            "ELEVENLABS_ENABLED": "1", "ELEVENLABS_API_KEY": CANARY, f"ELEVENLABS_{name}_ID": value,
        })
    assert value not in str(exc.value) and CANARY not in str(exc.value)


@pytest.mark.parametrize("text", ["", " ", "new\nline", "x" * (MAX_TEXT_CHARS + 1), "invalid\ud800"])
def test_approved_speech_requires_bounded_printable_text(text):
    with pytest.raises(ValueError, match="printable characters"):
        ApprovedVoiceLine(text)


@pytest.mark.parametrize("case,state", [
    ("missing", "missing_credentials"), ("disabled", "disabled"), ("mock", "disabled"),
    ("missing_voice", "unavailable"), ("missing_model", "unavailable"), ("no_approval", "disabled"),
])
def test_voice_preflight_keeps_disabled_credentials_and_mocks_offline(case, state):
    settings = {
        "missing": replace(SETTINGS, api_key=None), "disabled": replace(SETTINGS, enabled=False),
        "mock": ProviderConfiguration.from_mapping({
            "SAFEMOVE_ENV": "mock", "ELEVENLABS_API_KEY": CANARY, "ELEVENLABS_ENABLED": "1",
        }).elevenlabs,
        "missing_model": replace(SETTINGS, model_id=None), "missing_voice": replace(SETTINGS, voice_id=None),
    }.get(case, SETTINGS)
    voice = service(lambda _: pytest.fail("Unexpected provider request"), settings=settings, authorized=case != "no_approval")
    outcome = asyncio.run(voice.synthesize(context(), "pause", operation_id="fixture_operation"))
    assert outcome.value is None and not outcome.ok
    assert outcome.observation.state == state and outcome.observation.attempts == 0


@pytest.mark.parametrize("voices,more,expected", [
    ([{"voice_id": "fixture_voice", "name": CANARY}], False, "listed"),
    ([], True, "not_seen"), ([], False, "not_listed"),
    ([{"voice_id": "bad/name"}], False, None),
    ([{"voice_id": CANARY}], False, None),
    ([], "true", None),
])
def test_voice_catalog_filters_by_configured_id_and_keeps_one_page(voices, more, expected):
    def send(request):
        assert request.method == "GET" and not request.content
        assert request.url.host == "api.elevenlabs.io" and request.url.path == "/v2/voices"
        assert request.headers["xi-api-key"] == CANARY
        assert dict(request.url.params) == {"voice_ids": "fixture_voice", "page_size": "10", "include_total_count": "false"}
        return httpx.Response(200, json={"voices": voices, "has_more": more, "next_page_token": CANARY})

    result = asyncio.run(check_voice_catalog(SETTINGS, ProviderExecutor(), transport=httpx.MockTransport(send)))
    assert result.observation.attempts == 1 and CANARY not in repr(result)
    if expected is None:
        assert result.observation.failure == ProviderFailure("invalid_response", 200)
    else:
        assert result.value.configured_voice == expected and result.value.has_more == more


@pytest.mark.parametrize("status,expected", [(401, "authentication_failed"), (403, "authentication_failed"), (429, "rate_limited")])
def test_voice_catalog_never_retries_or_exposes_provider_error(status, expected, caplog):
    caplog.set_level("INFO")
    result = asyncio.run(check_voice_catalog(SETTINGS, ProviderExecutor(), transport=httpx.MockTransport(
        lambda _: httpx.Response(status, content=CANARY, headers={"Retry-After": "0"}),
    )))
    assert result.observation.attempts == 1
    assert result.observation.failure.code == expected and result.observation.failure.http_status == status
    assert CANARY not in repr(result) and CANARY not in caplog.text


@pytest.mark.parametrize("model", [
    {"model_id": "fixture_model", "can_do_text_to_speech": True},
    {"model_id": "fixture_model", "can_do_text_to_speech": False},
    {"model_id": "fixture_model", "can_do_text_to_speech": "true"},
    {"model_id": "bad/path"}, {"model_id": CANARY},
])
def test_model_catalog_validates_id_and_tts_capability(model):
    def send(request):
        assert request.method == "GET" and not request.content and request.url.path == "/v1/models"
        return httpx.Response(200, json=[model])

    result = asyncio.run(check_catalog(SETTINGS, ProviderExecutor(), transport=httpx.MockTransport(send)))
    capability = model.get("can_do_text_to_speech")
    if type(capability) is bool:
        assert result.value.configured_model == "listed" and result.value.configured_model_supports_tts is capability
    else:
        assert result.observation.failure == ProviderFailure("invalid_response", 200)


@pytest.mark.parametrize("catalog,path", [("models", "/v1/models"), ("voices", "/v2/voices")])
def test_cli_sends_one_selected_metadata_get(catalog, path, monkeypatch, capsys):
    config = ProviderConfiguration("development", ProviderSettings("adaption", True, SecretStr(CANARY)), SETTINGS)
    monkeypatch.setattr(verify_ai_providers, "load_provider_configuration", lambda *, only: config)
    paths = []

    def send(request):
        paths.append(request.url.path)
        assert request.method == "GET" and not request.content
        return httpx.Response(429, content=CANARY, headers={"Retry-After": "0"})

    async def models(settings, executor):
        return await check_catalog(settings, executor, transport=httpx.MockTransport(send))

    async def voices(settings, executor):
        return await check_voice_catalog(settings, executor, transport=httpx.MockTransport(send))

    monkeypatch.setattr(verify_ai_providers, "check_catalog", models)
    monkeypatch.setattr(verify_ai_providers, "check_voice_catalog", voices)
    assert asyncio.run(verify_ai_providers.run(live=True, provider="elevenlabs", catalog=catalog)) == 1
    report = capsys.readouterr().out
    assert paths == [path] and "HTTP 429" in report and CANARY not in report


def test_cli_voices_refuses_to_run_for_any_other_provider(capsys):
    assert asyncio.run(verify_ai_providers.run(live=True, catalog="voices")) == 2
    assert "requires --provider elevenlabs" in capsys.readouterr().out


def test_synthesis_sends_only_approved_speech_and_suppresses_duplicate_operations():
    requests = []

    def send(request):
        requests.append(request)
        assert str(request.url) == "https://api.elevenlabs.io/v1/text-to-speech/fixture_voice?output_format=mp3_22050_32&enable_logging=false"
        assert request.method == "POST" and request.headers["xi-api-key"] == CANARY
        assert json.loads(request.content) == {"text": TEXT, "model_id": "fixture_model"}
        return sound()

    async def exercise():
        voice = service(send, zero_retention=True)
        result = await voice.synthesize(context(), "pause", operation_id="fixture_operation")
        assert result.ok and result.value == MP3_FRAME and result.observation.latency_ms >= 0
        duplicate = await voice.synthesize(context(), "pause", operation_id="fixture_operation")
        assert duplicate.value is None and duplicate.observation.attempts == 0

    asyncio.run(exercise())
    assert len(requests) == 1


@pytest.mark.parametrize("response,code,status", [
    (lambda: sound(b""), "invalid_response", 200),
    (lambda: sound(MP3_FRAME[:12]), "invalid_response", 200),
    (lambda: sound(MP3_FRAME, "audio/wav"), "invalid_response", 200),
    (lambda: sound(MP3_FRAME, "application/json"), "invalid_response", 200),
    (lambda: sound(MP3_FRAME + bytes(MAX_AUDIO_BYTES)), "invalid_response", 200),
    (lambda: httpx.Response(401, content=CANARY, extensions={"reason_phrase": CANARY.encode()}), "authentication_failed", 401),
    (lambda: httpx.Response(403, content=CANARY), "authentication_failed", 403),
    (lambda: httpx.Response(429, headers={"Retry-After": "0"}), "rate_limited", 429),
    (lambda: httpx.Response(503, content=CANARY), "unavailable", 503),
    (lambda: httpx.Response(302, headers={"Location": "https://outside.invalid"}), "request_rejected", 302),
])
def test_synthesis_failures_are_sanitized_and_never_replayed(response, code, status, caplog):
    send = AsyncMock(side_effect=lambda _: response())
    caplog.set_level("INFO")

    async def exercise():
        voice = service(send)
        failed = await voice.synthesize(context(), "pause", operation_id="fixture_operation")
        assert failed.value is None and failed.observation.attempts == 1
        assert failed.observation.failure.code == code and failed.observation.failure.http_status == status
        duplicate = await voice.synthesize(context(), "pause", operation_id="fixture_operation")
        assert duplicate.value is None and duplicate.observation.attempts == 0
        assert CANARY not in repr(failed)

    asyncio.run(exercise())
    send.assert_awaited_once()
    assert CANARY not in caplog.text and TEXT not in caplog.text


def test_timeout_cancellation_and_concurrency_leave_no_replay():
    async def exercise():
        entered = asyncio.Event()

        async def hang(_):
            entered.set()
            await asyncio.Event().wait()

        send = AsyncMock(side_effect=hang)
        voice = service(send, settings=replace(SETTINGS, timeout_seconds=1))
        ctx = context()
        in_flight = asyncio.create_task(voice.synthesize(ctx, "pause", operation_id="cancelled"))
        await entered.wait()
        for duplicate in ("cancelled", "other"):
            idle = await voice.synthesize(ctx, "pause", operation_id=duplicate)
            assert idle.observation.attempts == 0
        in_flight.cancel()
        with pytest.raises(asyncio.CancelledError):
            await in_flight
        idle = await voice.synthesize(ctx, "pause", operation_id="cancelled")
        assert idle.observation.attempts == 0
        deadline = await voice.synthesize(ctx, "pause", operation_id="timeout")
        assert deadline.observation.failure == ProviderFailure("timeout")
        idle = await voice.synthesize(ctx, "pause", operation_id="timeout")
        assert idle.observation.attempts == 0 and send.await_count == 2

    asyncio.run(exercise())


def test_cache_is_opt_in_and_safety_gate_runs_before_serving_cached_audio():
    async def exercise():
        send = AsyncMock(side_effect=lambda _: sound())
        voice = service(send, cache=True)
        allowed = context()
        assert (await voice.synthesize(allowed, "pause", operation_id="first")).ok
        cached = await voice.synthesize(allowed, "pause", operation_id="second")
        assert cached.value == MP3_FRAME and cached.observation.attempts == 0
        for denied in (context("urgent"), context("consult"), context("caution", "deadlift"),
                       context(scenario="low_confidence")):
            assert (await voice.synthesize(denied, "pause", operation_id="denied")).value is None
        assert (await voice.synthesize(allowed, "unknown", operation_id="unapproved")).value is None
        send.assert_awaited_once()
        uncached = service(send)
        for operation in ("once", "twice"):
            assert (await uncached.synthesize(allowed, "pause", operation_id=operation)).observation.attempts == 1
        assert send.await_count == 3

    asyncio.run(exercise())


def test_visual_guidance_is_available_when_audio_fails():
    async def exercise():
        ctx = context()
        visual = await select_guidance(ctx, {"pause": "Reviewed visual guidance"}, fallback_id="pause")
        voice = service(lambda _: httpx.Response(503))
        audio = await optional_audio(ctx, lambda: voice.synthesize(ctx, "pause", operation_id="visual_fallback"))
        assert visual.source == "local_fallback" and visual.value == "Reviewed visual guidance" and audio is None

    asyncio.run(exercise())


def test_oversized_audio_closes_the_stream_without_reading_the_remainder():
    class OversizedStream(httpx.AsyncByteStream):
        closed = False

        async def __aiter__(self):
            yield MP3_FRAME
            yield bytes(MAX_AUDIO_BYTES)
            pytest.fail("Oversized stream was not abandoned")

        async def aclose(self):
            self.closed = True

    stream = OversizedStream()
    voice = service(lambda _: httpx.Response(200, stream=stream, headers={"Content-Type": "audio/mpeg"}))
    result = asyncio.run(voice.synthesize(context(), "pause", operation_id="bounded"))
    assert stream.closed and result.observation.failure == ProviderFailure("invalid_response", 200)


def test_safety_change_discards_in_flight_audio():
    ctx = context()

    def send(_):
        ctx.safety.status = "urgent"
        return sound()

    voice = service(send, cache=True)
    result = asyncio.run(voice.synthesize(ctx, "pause", operation_id="updated_safety"))
    assert result.value is None
