"""Block D security and offline adapter acceptance."""

import asyncio
from contextlib import contextmanager
from datetime import UTC, datetime, timedelta
import json
from uuid import uuid4

import httpx
import pytest

from app.ai_providers.controls import RequestBudget
from app.ai_providers.reliability import ProviderExecutor
from app.ai_providers.voice import MAX_AUDIO_BYTES
from app.integrations.offline_coaching import OfflineCoaching
from app.personalization.assessment_authority import CaptureReference
from app.personalization.data_access import UserDataAccess
from app.personalization.recommendation_schemas import AssessmentReference
from app.personalization.safe_gate import make_decision
from app.personalization.schemas import Movement, PainRecord
from app.personalization.squat_publication import publish_squat
from test_adaption_review_delivery import memory
from test_assessment_authority import capture_reference, example, local_api, local_db, record_choice
from test_longitudinal import context, pain_report
from test_trusted_squat import FIXTURE
from test_p2_block_b import guidance_for

CUE = "Give me a coaching cue"
MP3 = bytes.fromhex("fff340c0") + bytes(100)


def create(memory, handler=None, *, lane="descriptive", opt_in=False, **settings):
    _, repository, owner, reference, attempt = memory
    guidance = guidance_for(repository)
    service = OfflineCoaching(guidance.screening.safe_gate, guidance.screening.sport_dna, guidance.library,
                              transport=httpx.MockTransport(handler) if handler else None, **settings)
    access = UserDataAccess(owner, repository)
    key = service.start(access, reference, attempt, movement="squat", lane=lane, voice_opt_in=opt_in)
    assert key is not None
    return service, access, reference, key


def turn(service, access, reference, key, question=CUE, *, locale="en", audio=False, request=None):
    return asyncio.run(service.turn(access, key, reference, request or uuid4(), question,
                                    locale=locale, want_audio=audio))


def test_description_preserves_measured_quantity_and_cannot_request_practice_audio(memory):
    calls = []
    service, access, reference, key = create(memory, calls.append, opt_in=True)
    english = turn(service, access, reference, key, "What did you notice?", audio=True)
    spanish = turn(service, access, reference, key, "¿Qué observaste?", locale="es", audio=True)
    assert english.text.endswith("94 degrees (left).")
    assert spanish.text.endswith("94 grados (izquierda).")
    assert english.intent == spanish.intent == "observation"
    refused = turn(service, access, reference, key, audio=True)
    assert refused.status == "refused" and not refused.practice_ids and not calls


@pytest.mark.parametrize("movement", ["lunge", "running", "jump", "deadlift"])
def test_unsupported_persisted_movement_does_not_open_conversation(memory, movement):
    service, access, reference, _ = create(memory)
    assert service.start(access, reference, memory[-1], movement=movement, lane="descriptive") is None


@pytest.mark.parametrize("question", ["Can you diagnose my knee?", "Which medication?", "Double the intensity?",
                                      "Am I cleared to return to sport?"])
def test_unsupported_intent_is_refused(memory, question):
    service, access, reference, key = create(memory)
    assert turn(service, access, reference, key, question).status == "refused"


def test_wrong_context_duplicate_and_worker_recovery(memory):
    service, access, reference, key = create(memory)
    other = UserDataAccess(uuid4(), access.repository)
    wrong = reference.model_copy(update={"session_id": uuid4()})
    assert turn(service, other, reference, key).status == "restart"
    assert turn(service, access, wrong, key).status == "restart"
    assert turn(service, access, reference, key, locale="hi").status == "refused"
    request = uuid4()
    assert turn(service, access, reference, key, "How has my movement changed?", request=request).intent == "progress"
    assert turn(service, access, reference, key, request=request).status == "duplicate"
    replacement, *_ = create(memory)
    assert turn(replacement, access, reference, key).status == "restart"
    service.invalidate(other, key)
    assert turn(service, access, reference, key, "What did you notice?").status == "text"
    service.invalidate(access, key)
    assert turn(service, access, reference, key).status == "restart"


def test_expired_context_requires_restart(memory, monkeypatch):
    service, access, reference, key = create(memory, lifetime=5)
    monkeypatch.setattr("app.integrations.offline_coaching.monotonic", lambda: float("inf"))
    assert turn(service, access, reference, key).status == "restart"


def test_voice_opt_in_and_locale_static_payload(memory):
    calls = []

    def handle(request):
        calls.append(json.loads(request.content))
        return httpx.Response(200, content=MP3, headers={"Content-Type": "audio/mpeg"})

    service, access, reference, key = create(memory, handle, lane="trusted_squat")
    assert turn(service, access, reference, key, audio=True).status == "text" and not calls
    service, access, reference, key = create(memory, handle, lane="trusted_squat", opt_in=True)
    first = turn(service, access, reference, key, audio=True)
    second = turn(service, access, reference, key, "Dame una indicación", locale="es", audio=True)
    assert first.status == second.status == "mock_audio"
    assert first.audio == second.audio == MP3
    assert (first.cue_id, second.cue_id) == ("stop_on_symptoms", "stop_on_symptoms")
    assert calls == [{"text": result.text, "model_id": "fixture_model"} for result in (first, second)]


@pytest.mark.parametrize("failure", [401, 403, 429, 503, "timeout", "invalid", "oversized"])
def test_failures_return_current_text_once(memory, failure):
    calls = []

    def handle(request):
        calls.append(request.method)
        if failure == "timeout":
            raise httpx.ReadTimeout("fixture")
        if failure in ("invalid", "oversized"):
            body = b"x" if failure == "invalid" else b"x" * (MAX_AUDIO_BYTES + 1)
            return httpx.Response(200, content=body, headers={"Content-Type": "audio/mpeg"})
        return httpx.Response(failure)

    service, access, reference, key = create(memory, handle, lane="trusted_squat", opt_in=True)
    result = turn(service, access, reference, key, audio=True)
    assert result.status == "text" and result.text and result.audio is None and calls == ["POST"]


@pytest.mark.parametrize("change", ["stop", "withdraw", "revision", "unavailable"])
def test_current_authority_revokes_audio_and_fallback(memory, change):
    def handle(request):
        if change == "stop":
            service.invalidate(access, key)
        elif change == "withdraw":
            access.repository.snapshot = access.repository.snapshot.model_copy(update={"consent_event_id": None})
        elif change == "revision":
            access.repository.snapshot = access.repository.snapshot.model_copy(update={"safety_revision": 99})
        else:
            access.repository.snapshot = TimeoutError()
        return httpx.Response(200 if change == "stop" else 503, content=MP3, headers={"Content-Type": "audio/mpeg"})

    service, access, reference, key = create(memory, handle, lane="trusted_squat", opt_in=True)
    result = turn(service, access, reference, key, audio=True)
    assert result.status == "withheld" and result.text is result.audio is None
    assert turn(service, access, reference, key).status == "restart"


def test_concurrent_duplicate_and_stop_while_pending(memory):
    async def run():
        entered, release = asyncio.Event(), asyncio.Event()
        posts = []

        async def handle(request):
            posts.append(request.method)
            entered.set()
            await release.wait()
            return httpx.Response(200, content=MP3, headers={"Content-Type": "audio/mpeg"})

        service, access, reference, key = create(memory, handle, lane="trusted_squat", opt_in=True)
        request = uuid4()
        task = asyncio.create_task(service.turn(access, key, reference, request, CUE, locale="en", want_audio=True))
        await asyncio.wait_for(entered.wait(), 2)
        assert (await service.turn(access, key, reference, request, CUE, locale="en")).status == "duplicate"
        assert (await service.turn(access, key, reference, uuid4(), CUE, locale="en")).status == "busy"
        service.invalidate(access, key)
        release.set()
        result = await task
        assert result.status == "withheld" and result.audio is result.text is None and posts == ["POST"]

    asyncio.run(run())


@pytest.mark.parametrize("condition", ["persistent", "worsening"])
def test_new_symptom_history_even_with_equal_snapshot_withholds(memory, condition):
    service, access, reference, key = create(memory)
    intensities = (3, 2, 1) if condition == "persistent" else (1, 1, 3)
    for days, intensity in zip((12, 7, 2), intensities, strict=True):
        access.repository.add_pain(access.user_id, PainRecord(
            id=uuid4(), recorded_at=datetime.now(UTC)-timedelta(days=days),
            **pain_report("knee", "left", intensity),
        ))
    result = turn(service, access, reference, key, "What did you notice?")
    assert result.status == "withheld" and not result.text


@pytest.mark.parametrize("reason", ["consult", "urgent", "injury_restriction", "abstained"])
def test_current_safety_hold_or_abstention_prevents_start(memory, monkeypatch, reason):
    service, access, reference, key = create(memory)
    if reason == "abstained":
        row = access.repository.row
        access.repository.row = row.model_copy(update={"analysis": row.analysis.model_copy(update={
            "outcome": "abstained", "abstention_reason": "insufficient_landmarks", "confidence": None,
            "findings": (), "joint_metrics": (), "repetitions": None, "score": None,
        })})
    else:
        status = "caution" if reason == "injury_restriction" else reason
        decision = make_decision(status, ("fixture",), "Fixture safety hold.",
                                 restrictions={Movement.SQUAT: ("fixture",)})
        monkeypatch.setattr("app.personalization.screening.AdaptiveScreening.check", lambda *_: decision)
    assert service.start(access, reference, memory[-1], movement="squat", lane="descriptive") is None
    assert turn(service, access, reference, key).status == "withheld"


@pytest.mark.parametrize("budgeted", [True, False])
def test_budget_and_open_circuit_use_visual_fallback(memory, budgeted):
    posts = []

    def handle(request):
        posts.append(request.method)
        return httpx.Response(503)

    executor = ProviderExecutor(budgets={"elevenlabs": RequestBudget(max_requests=1)} if budgeted else None)
    service, access, reference, key = create(memory, handle, lane="trusted_squat", opt_in=True, executor=executor)
    for _ in range(6):
        assert turn(service, access, reference, key, audio=True).status == "text"
    if budgeted:
        assert posts == ["POST"]
    else:
        assert 0 < len(posts) < 6 and executor.metrics("elevenlabs").circuit == "open"


def test_cancelled_voice_operation_is_not_replayed(memory):
    async def run():
        entered = asyncio.Event()
        posts = []

        async def handle(request):
            posts.append(request.method)
            entered.set()
            await asyncio.Event().wait()

        service, access, reference, key = create(memory, handle, lane="trusted_squat", opt_in=True)
        request = uuid4()
        pending = asyncio.create_task(service.turn(access, key, reference, request, CUE, locale="en", want_audio=True))
        await asyncio.wait_for(entered.wait(), 2)
        pending.cancel()
        with pytest.raises(asyncio.CancelledError):
            await pending
        assert (await service.turn(access, key, reference, request, CUE, locale="en", want_audio=True)).status == "duplicate"
        assert posts == ["POST"]

    asyncio.run(run())


@pytest.mark.parametrize("action", ["stop", "withdraw"])
def test_disposable_postgres_revocation_during_mock_synthesis(local_db, local_api, example, action):
    connect, _, owner, _ = local_db
    client, repository = local_api
    assert record_choice(client, example["consent_request"]).status_code == 204
    issued = client.post("/api/assessment/issue", json=example["issue_request"])
    assert issued.status_code == 200
    capture = CaptureReference.model_validate(capture_reference(issued.json()["authority"]))

    @contextmanager
    def publisher():
        with connect() as db, db.transaction():
            db.execute("set local role safemove_squat_publisher")
            yield db

    now = datetime.now(UTC)
    payload = FIXTURE["seed"]["analysis"] | capture.model_dump(mode="json") | {
        "user_id": str(owner), "analysis_id": str(uuid4()), "measured_at": now, "analyzed_at": now,
    }
    receipt = publish_squat(publisher, owner, capture, payload)
    reference = AssessmentReference.model_validate(receipt.model_dump(include={
        "session_id", "safety_decision_id", "analysis_id", "data_mode",
    }))
    calls = []

    def handle(request):
        calls.append(request.method)
        if action == "withdraw":
            assert record_choice(client, example["withdraw_request"]).status_code == 204
        else:
            client.post("/api/assessment/capture/stop", json=capture.model_dump(mode="json")).raise_for_status()
        return httpx.Response(200, content=MP3, headers={"Content-Type": "audio/mpeg"})

    service, access, _, key = create(
        (client, repository, owner, reference, capture.attempt_id), handle, lane="trusted_squat", opt_in=True,
    )
    result = turn(service, access, reference, key, audio=True)
    assert result.status == "withheld" and result.text is result.audio is None
    assert calls == ["POST"]
    assert turn(service, access, reference, key).status == "restart"


def test_withdrawal_during_text_processing_suppresses_the_prepared_turn(memory, monkeypatch):
    from app.integrations import offline_coaching

    service, access, reference, key = create(memory)
    original = offline_coaching._answer

    def process(snapshot, question, locale):
        output = original(snapshot, question, locale)
        assert output.text
        access.repository.snapshot = access.repository.snapshot.model_copy(update={"consent_event_id": None})
        return output

    monkeypatch.setattr(offline_coaching, "_answer", process)
    answer = turn(service, access, reference, key, "What did you notice?")
    assert answer.status == "withheld" and answer.text is None


def test_service_cannot_accept_a_real_provider_transport(memory):
    guidance = guidance_for(memory[1])
    with httpx.HTTPTransport() as transport, pytest.raises(ValueError, match="mock transport"):
        OfflineCoaching(guidance.screening.safe_gate, guidance.screening.sport_dna, guidance.library,
                        transport=transport)


def test_practice_identifiers_are_language_independent(memory):
    service, access, reference, key = create(memory, lane="trusted_squat")
    en = turn(service, access, reference, key, "Why this practice?")
    es = turn(service, access, reference, key, "¿Por qué esta práctica?", locale="es")
    assert en.status == es.status == "text"
    assert en.intent == es.intent == "recommendation"
    assert en.practice_ids and en.practice_ids == es.practice_ids
    assert en.text and es.text and en.text != es.text


def test_safety_restrictions_preserve_movement_in_both_locales(memory, monkeypatch):
    safety = make_decision(
        "caution", ("fixture",),
        "Follow any professional restrictions. Stop screening if symptoms appear or worsen.",
        restrictions={Movement.LUNGE: ("fixture",)},
    )
    monkeypatch.setattr("app.personalization.screening.AdaptiveScreening.check", lambda *_: safety)
    service, access, reference, key = create(memory)
    en = turn(service, access, reference, key, "What are my restrictions?", audio=True)
    es = turn(service, access, reference, key, "¿Cuáles son mis restricciones?", locale="es", audio=True)
    assert en.status == es.status == "text"
    assert en.intent == es.intent == "safety"
    assert "restricted movements" in en.text.lower() or en.text.endswith("lunge.")
    assert es.text.endswith("zancada.")
    assert en.audio is es.audio is None
