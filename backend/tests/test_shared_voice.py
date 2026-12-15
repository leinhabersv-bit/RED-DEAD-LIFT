"""Offline-only P5 static cue and multi-worker voice acceptance."""
import asyncio
from dataclasses import replace
import json

import httpx
import pytest

from app.ai_providers.reliability import ProviderExecutor
from app.ai_providers.reserved import ReservedVoiceExecutor
from app.ai_providers.safety import CoachingContext, CoachingRevision
from app.ai_providers.voice import ApprovedVoiceLine, ElevenLabsVoice
from backend.mock_api.fixtures import adapter, load_fixture
from test_shared_adaption import SETTINGS, allowed, drive, store  # noqa: F401

VOICE = replace(SETTINGS, provider="elevenlabs", model_id="fixture_model", voice_id="fixture_voice",
                organization_id=None, max_retries=2)
LINE = ApprovedVoiceLine("Pause and review your safety check.", cacheable=True)
FRAME = bytes.fromhex("fff340c0") + bytes(100)
REVISION = CoachingRevision("reviewed", lambda: "reviewed")


def context():
    return CoachingContext(
        adapter("SafetyDecision").validate_python(load_fixture("safety/eligible")),
        adapter("AnalysisResponse").validate_python(load_fixture("movement/squat")), "squat",
    )


def service(executor, handler, settings=VOICE):
    return ElevenLabsVoice(settings, executor, {"pause": LINE}, allow_synthesis=True,
                           cache_static_audio=True, transport=httpx.MockTransport(handler))


def sound(body=FRAME):
    return httpx.Response(200, content=body, headers={"Content-Type": "audio/mpeg"})


@pytest.mark.parametrize("bad", [
    FRAME + b"trailing data", FRAME + FRAME[:-1], bytes.fromhex("fff350c0") + bytes(126),
])
def test_invalid_frame_sequence_is_withheld(bad):
    voice = service(ProviderExecutor(), lambda _: sound(bad))
    result = asyncio.run(voice.synthesize(context(), "pause", operation_id="fixture"))
    assert result.value is None and result.observation.failure.code == "invalid_response"


@pytest.fixture
def ledger(store):
    admin, connect = store
    admin.execute("""update safemove_provider.policy set enabled=true, provider='elevenlabs',
                     target='fixture_voice', model='fixture_model', concurrency=1, ceiling=6""")
    return admin, connect


def test_voice_requires_opt_in_current_revision_and_exact_catalog(ledger):
    admin, connect = ledger
    opted_in = False
    calls = []

    async def consent(operation):
        return opted_in

    def send(request):
        calls.append(request)
        return sound(FRAME * 2)

    def worker(settings=VOICE):
        return service(ReservedVoiceExecutor(connect, allowed, consent), send, settings)

    async def scenario():
        nonlocal opted_in
        voice = worker()
        ctx = context()
        assert not (await voice.synthesize(ctx, "pause", operation_id="no", revision=REVISION)).ok
        opted_in = True
        assert not (await voice.synthesize(ctx, "pause", operation_id="missing")).ok
        assert not (await voice.synthesize(ctx, "free form", operation_id="unknown", revision=REVISION)).ok
        for field in ("voice_id", "model_id"):
            other = worker(replace(VOICE, **{field: "other"}))
            assert not (await other.synthesize(ctx, "pause", operation_id=field, revision=REVISION)).ok
        assert not calls
        result = await voice.synthesize(ctx, "pause", operation_id="first", revision=REVISION)
        assert result.value == FRAME * 2
        assert not (await worker().synthesize(ctx, "pause", operation_id="first", revision=REVISION)).ok
        opted_in = False
        assert not (await voice.synthesize(ctx, "pause", operation_id="withdrawn", revision=REVISION)).ok
        opted_in = True
        assert (await voice.synthesize(ctx, "pause", operation_id="second", revision=REVISION)).ok
        assert not (await worker().synthesize(ctx, "pause", operation_id="over", revision=REVISION)).ok

    drive(scenario())
    assert len(calls) == 2
    for request in calls:
        assert request.method == "POST"
        assert str(request.url) == VOICE.origin + "/v1/text-to-speech/fixture_voice?output_format=mp3_22050_32"
        assert json.loads(request.content) == {"text": LINE.text, "model_id": VOICE.model_id}
    assert admin.execute("select sum(reserved_cost) from safemove_provider.reservations").fetchone() == (6,)


@pytest.mark.parametrize("change", ["withdraw", "safety", "kill", "cancel", "timeout"])
def test_inflight_speech_is_never_replayed(ledger, change):
    admin, connect = ledger
    calls = []
    active = True
    opted_in = True

    async def authority(operation):
        return active

    async def consent(operation):
        return opted_in

    async def scenario():
        nonlocal active, opted_in
        started, release = asyncio.Event(), asyncio.Event()

        async def held(request):
            calls.append(request)
            started.set()
            await release.wait()
            if change == "timeout":
                raise httpx.ReadTimeout("synthetic timeout")
            return sound()

        def attempt():
            voice = service(ReservedVoiceExecutor(connect, authority, consent), held)
            return voice.synthesize(context(), "pause", operation_id="turn", revision=REVISION)

        task = asyncio.create_task(attempt())
        await asyncio.wait_for(started.wait(), 5)
        if change == "cancel":
            task.cancel()
            with pytest.raises(asyncio.CancelledError):
                await task
        else:
            active = change != "safety"
            opted_in = change != "withdraw"
            if change == "kill":
                admin.execute("update safemove_provider.policy set enabled=false")
            release.set()
            assert (await task).value is None
        active = opted_in = True
        admin.execute("update safemove_provider.policy set enabled=true")
        assert not (await attempt()).ok
        assert len(calls) == 1

    drive(scenario())
    assert admin.execute("select finished_at is null from safemove_provider.reservations").fetchall() == [
        (change in ("cancel", "timeout"),)
    ]


def test_mandy_pacing_preserves_approved_copy_and_uses_supported_models_only():
    from backend.app.ai_providers.narration import narration_payload

    for model in ("eleven_multilingual_v2", "eleven_flash_v2_5", "eleven_turbo_v2_5"):
        payload = narration_payload(LINE.text, model)
        assert payload["text"] == LINE.text
        assert payload["voice_settings"]["speed"] == 0.95
        assert payload["voice_settings"]["style"] == 0
    assert narration_payload(LINE.text, "eleven_v3") == {"text": LINE.text, "model_id": "eleven_v3"}
