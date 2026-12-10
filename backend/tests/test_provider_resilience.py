"""Deterministic failure simulation across the shared provider boundary."""

import asyncio
from dataclasses import replace
import socket
import ssl
from unittest.mock import AsyncMock

import httpx
from pydantic import SecretStr
import pytest

from backend.app.ai_providers.config import ProviderConfiguration, ProviderSettings
from backend.app.ai_providers.controls import RequestBudget
from backend.app.ai_providers.readiness import MAX_CATALOG_BYTES, check_catalog
from backend.app.ai_providers.reliability import ProviderExecutor, ProviderObservation, ProviderResult
from backend.app.ai_providers.safety import (
    CoachingContext, CoachingRevision, ProviderSelection, optional_audio, select_guidance,
)
from backend.app.ai_providers.voice import ApprovedVoiceLine, ElevenLabsVoice
from backend.mock_api.fixtures import adapter, load_fixture

CANARY = "resilience-fixture-" + "private-value"
ADAPTION = ProviderSettings("adaption", True, SecretStr(CANARY))
ELEVENLABS = ProviderSettings("elevenlabs", True, SecretStr(CANARY), max_retries=2,
                              model_id="fixture_model", voice_id="fixture_voice")
OPTIONS = {"pause": "Reviewed visual cue"}
MP3 = bytes.fromhex("fff340c0") + bytes(100)


class Clock:
    now = 0.0

    def __call__(self):
        return self.now


@pytest.fixture(autouse=True)
def forbid_live_transport(monkeypatch):
    async def forbidden(*_):
        pytest.fail("Expected in-memory provider transport")

    monkeypatch.setattr(httpx.AsyncHTTPTransport, "handle_async_request", forbidden)


def context():
    return CoachingContext(
        adapter("SafetyDecision").validate_python(load_fixture("safety/eligible")),
        adapter("AnalysisResponse").validate_python(load_fixture("movement/squat")),
        "squat",
    )


@pytest.mark.parametrize("case,status,code", [
    ("invalid key", 401, "authentication_failed"), ("expired key", 401, "authentication_failed"),
    ("revoked key", 401, "authentication_failed"), ("insufficient permissions", 403, "authentication_failed"),
    ("rate limit", 429, "rate_limited"), ("server error", 500, "unavailable"),
    ("bad gateway", 502, "unavailable"), ("service outage", 503, "unavailable"),
    ("gateway timeout", 504, "unavailable"),
])
def test_http_failures_are_sanitized(case, status, code, caplog):
    caplog.set_level("INFO")
    executor = ProviderExecutor()
    transport = httpx.MockTransport(lambda _: httpx.Response(status, text=f"{case} {CANARY}"))
    result = asyncio.run(check_catalog(replace(ADAPTION, max_retries=0), executor, transport=transport))
    assert result.observation.failure.code == code and result.observation.failure.http_status == status
    assert CANARY not in repr(result) and CANARY not in caplog.text
    metrics = executor.metrics("adaption")
    assert metrics.counters["failures"] == 1 and metrics.counters["rate_limits"] == (status == 429)
    assert metrics.circuit == ("open" if status in {401, 403} else "closed")


@pytest.mark.parametrize("error,code", [
    (socket.gaierror(socket.EAI_NONAME, CANARY), "network_error"),
    (ConnectionRefusedError(CANARY), "network_error"),
    (ssl.SSLCertVerificationError(CANARY), "network_error"),
    (httpx.ReadTimeout(CANARY), "timeout"),
])
def test_transport_failure_metrics_are_bounded_and_redacted(error, code, caplog):
    def send(request):
        if isinstance(error, httpx.TimeoutException):
            raise error
        raise httpx.ConnectError(CANARY, request=request) from error

    caplog.set_level("INFO")
    executor = ProviderExecutor()
    result = asyncio.run(check_catalog(replace(ADAPTION, max_retries=0), executor, transport=httpx.MockTransport(send)))
    metrics = executor.metrics("adaption")
    assert result.observation.failure.code == code
    assert metrics.counters["attempts"] == metrics.counters["failures"] == metrics.latency_samples == 1
    assert metrics.counters["timeouts"] == (code == "timeout")
    assert CANARY not in repr(metrics) and CANARY not in caplog.text


@pytest.mark.parametrize("body", [b"{broken", b'{"object":"list","data":[{}]}', b" " * (MAX_CATALOG_BYTES + 1)])
def test_catalog_rejects_bad_json_schema_and_size(body):
    response = httpx.Response(200, content=body, headers={"Content-Type": "application/json"})
    result = asyncio.run(check_catalog(ADAPTION, ProviderExecutor(), transport=httpx.MockTransport(lambda _: response)))
    assert result.observation.failure.code == "invalid_response" and result.value is None


def test_two_provider_outages_recover_independently_with_one_half_open_probe():
    async def exercise():
        clock = Clock()
        executor = ProviderExecutor(clock=clock)
        fail = AsyncMock(return_value=httpx.Response(503))
        success = AsyncMock(return_value=httpx.Response(200))
        for _ in range(3):
            result = await executor.execute(ADAPTION, fail, lambda _: None)
            assert result.observation.failure.http_status == 503
            assert (await executor.execute(ELEVENLABS, success, lambda _: "ok")).ok
        assert executor.metrics("adaption").circuit == "open"
        assert executor.metrics("elevenlabs").circuit == "closed"
        for _ in range(3):
            await executor.execute(ELEVENLABS, fail, lambda _: None)
        for settings in (ADAPTION, ELEVENLABS):
            assert (await executor.execute(settings, fail, lambda _: None)).observation.failure.code == "circuit_open"
        assert fail.await_count == 6

        clock.now = 30
        entered = asyncio.Event()
        release = asyncio.Event()

        async def recovering():
            entered.set()
            await release.wait()
            return httpx.Response(200)

        probe = asyncio.create_task(executor.execute(ADAPTION, recovering, lambda _: "recovered"))
        await entered.wait()
        assert executor.metrics("adaption").circuit == "half_open"
        assert (await executor.execute(ADAPTION, fail, lambda _: None)).observation.failure.code == "circuit_open"
        release.set()
        assert (await probe).ok
        assert executor.metrics("adaption").circuit == "closed"
        failed_probe = await executor.execute(ELEVENLABS, fail, lambda _: None, replay_safe=True)
        assert failed_probe.observation.attempts == 1 and executor.metrics("elevenlabs").circuit == "open"
        clock.now = 60
        assert (await executor.execute(ELEVENLABS, success, lambda _: "recovered")).ok
        assert executor.metrics("elevenlabs").circuit == "closed"

    asyncio.run(exercise())


def test_late_success_cannot_close_new_open_circuit_and_cancelled_probe_reopens():
    async def exercise():
        clock = Clock()
        executor = ProviderExecutor(clock=clock)
        entered = asyncio.Event()
        release = asyncio.Event()

        async def late_success():
            entered.set()
            await release.wait()
            return httpx.Response(200)

        old = asyncio.create_task(executor.execute(ADAPTION, late_success, lambda _: "old"))
        await entered.wait()
        await executor.execute(ADAPTION, AsyncMock(return_value=httpx.Response(401)), lambda _: None)
        release.set()
        await old
        assert executor.metrics("adaption").circuit == "open"

        entered.clear()
        release.clear()
        clock.now = 30
        probe = asyncio.create_task(executor.execute(ADAPTION, late_success, lambda _: "ignored"))
        await entered.wait()
        probe.cancel()
        with pytest.raises(asyncio.CancelledError):
            await probe
        assert executor.metrics("adaption").circuit == "open"
        assert executor.metrics("adaption").counters["cancellations"] == 1

    asyncio.run(exercise())


def test_budgets_are_per_provider_and_hold_reservations_across_timeouts_and_windows():
    async def exercise():
        clock = Clock()
        budget = RequestBudget(max_requests=1, window_seconds=10)
        executor = ProviderExecutor(clock=clock, budgets={"elevenlabs": budget})
        timeout = AsyncMock(side_effect=httpx.ReadTimeout(CANARY))
        ok = AsyncMock(return_value=httpx.Response(200))
        first = await executor.execute(ELEVENLABS, timeout, lambda _: None, billable_operation_id="operation_a", replay_safe=True)
        assert first.observation.attempts == 1 and first.observation.failure.code == "timeout"
        assert (await executor.execute(ELEVENLABS, ok, lambda _: None, billable_operation_id="operation_a")).observation.failure.code == "duplicate_operation"
        assert (await executor.execute(ELEVENLABS, ok, lambda _: None, billable_operation_id="operation_b")).observation.failure.code == "budget_rejected"
        assert (await executor.execute(ADAPTION, ok, lambda _: None, billable_operation_id="operation_a")).ok
        clock.now = 10
        assert (await executor.execute(ELEVENLABS, ok, lambda _: None, billable_operation_id="operation_b")).ok
        clock.now = 900
        assert (await executor.execute(ELEVENLABS, ok, lambda _: None, billable_operation_id="operation_a")).ok
        timeout.assert_awaited_once()
        metrics = executor.metrics("elevenlabs")
        assert metrics.counters["duplicate_operation"] == metrics.counters["budget_rejected"] == 1
        assert metrics.counters["attempts"] == 3 and metrics.counters["successes"] == 2

    asyncio.run(exercise())


def test_concurrent_duplicate_and_late_audio_after_cancellation_remain_suppressed():
    async def exercise():
        entered = asyncio.Event()

        async def send(_):
            entered.set()
            try:
                await asyncio.Event().wait()
            except asyncio.CancelledError:
                return httpx.Response(200, content=MP3, headers={"Content-Type": "audio/mpeg"})

        executor = ProviderExecutor()
        transport = httpx.MockTransport(send)
        voices = [ElevenLabsVoice(ELEVENLABS, executor, {"pause": ApprovedVoiceLine("Pause.")},
                                  allow_synthesis=True, transport=transport) for _ in range(2)]
        ctx = context()
        task = asyncio.create_task(voices[0].synthesize(ctx, "pause", operation_id="first"))
        await entered.wait()
        duplicate = await voices[1].synthesize(ctx, "pause", operation_id="first")
        other = await voices[1].synthesize(ctx, "pause", operation_id="second")
        assert duplicate.observation.failure.code == "duplicate_operation"
        assert other.observation.failure.code == "budget_rejected"
        task.cancel()
        with pytest.raises(asyncio.CancelledError):
            await task
        assert (await voices[0].synthesize(ctx, "pause", operation_id="first")).observation.failure.code == "duplicate_operation"
        metrics = executor.metrics("elevenlabs")
        assert metrics.counters["attempts"] == metrics.counters["cancellations"] == 1
        assert metrics.counters["successes"] == 0

    asyncio.run(exercise())


@pytest.mark.parametrize("change", ["consult", "urgent", "persistent pain", "worsening pain", "low confidence", "stale", "cue withdrawn"])
def test_updated_authoritative_context_suppresses_pending_guidance_and_audio(change):
    async def exercise():
        ctx = context()
        generation = "revision_one"
        revision = CoachingRevision(generation, lambda: generation)

        def update():
            nonlocal generation
            if change in {"consult", "urgent"}:
                ctx.safety.status = change
            elif change == "low confidence":
                ctx.analysis.outcome = "abstained"
            else:
                # P2 invalidates the prior authorization as soon as the new information arrives.
                generation = "revision_two"

        async def select(_):
            update()
            return ProviderResult(ProviderSelection("pause", "revision_one"), ProviderObservation("available"))

        selection = await select_guidance(ctx, OPTIONS, fallback_id="pause", choose=select, revision=revision)
        assert selection.source == "blocked" and selection.value is None

        ctx = context()
        generation = "revision_one"

        def send(_):
            update()
            return httpx.Response(200, content=MP3, headers={"Content-Type": "audio/mpeg"})

        voice = ElevenLabsVoice(ELEVENLABS, ProviderExecutor(), {"pause": ApprovedVoiceLine("Pause.")},
                                allow_synthesis=True, transport=httpx.MockTransport(send))
        audio = await voice.synthesize(ctx, "pause", operation_id="pending_audio", revision=revision)
        assert audio.value is None

    asyncio.run(exercise())


def test_wrong_assessment_selection_uses_current_visual_fallback_and_counts_no_audio():
    async def exercise():
        executor = ProviderExecutor()
        revision = CoachingRevision("current", lambda: "current")
        ctx = context()
        choose = AsyncMock(return_value=ProviderResult(ProviderSelection("pause", "wrong"), ProviderObservation("available")))
        visual = await select_guidance(ctx, OPTIONS, fallback_id="pause", choose=choose, revision=revision, executor=executor)
        assert visual.source == "local_fallback" and visual.value == OPTIONS["pause"]
        assert await optional_audio(ctx, revision=revision, executor=executor) is None
        assert executor.metrics("adaption").counters["fallbacks"] == 1
        assert executor.metrics("elevenlabs").counters["fallbacks"] == 1

    asyncio.run(exercise())


def test_simultaneous_outage_preserves_visual_coaching():
    async def exercise():
        executor = ProviderExecutor()
        transport = httpx.MockTransport(lambda _: httpx.Response(503))
        voice = ElevenLabsVoice(ELEVENLABS, executor, {"pause": ApprovedVoiceLine("Pause.")},
                                allow_synthesis=True, transport=transport)
        ctx = context()
        outage = AsyncMock(return_value=httpx.Response(503))

        async def choose(_):
            return await executor.execute(ADAPTION, outage, lambda _: "pause")

        for i in range(4):
            guidance, audio = await asyncio.gather(
                select_guidance(ctx, OPTIONS, fallback_id="pause", choose=choose, executor=executor),
                optional_audio(ctx, lambda: voice.synthesize(ctx, "pause", operation_id=f"cue_{i}"), executor=executor),
            )
            assert guidance.source == "local_fallback" and guidance.value == OPTIONS["pause"] and audio is None
        for provider in ("adaption", "elevenlabs"):
            snapshot = executor.metrics(provider)
            assert snapshot.circuit == "open"
            assert snapshot.counters["attempts"] == 3 and snapshot.counters["fallbacks"] == 4

    asyncio.run(exercise())


@pytest.mark.parametrize("settings,code", [
    (replace(ADAPTION, api_key=None), "missing_credentials"),
    (ProviderConfiguration.from_mapping({"SAFEMOVE_ENV": "mock", "ADAPTION_ENABLED": "1"}).adaption, "disabled"),
])
def test_config_fallback_uses_no_credential_or_remote_attempt(settings, code):
    executor = ProviderExecutor()
    request = AsyncMock(side_effect=AssertionError("Request should stay offline"))
    result = asyncio.run(executor.execute(settings, request, lambda _: None))
    assert result.observation.failure.code == code and executor.metrics("adaption").counters["attempts"] == 0
    request.assert_not_called()
