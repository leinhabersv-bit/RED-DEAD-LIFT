"""No external calls. Database checks require a new loopback P5 review cluster."""
import asyncio
from contextlib import asynccontextmanager
from dataclasses import replace
import json
import os
from uuid import uuid4

import httpx
from pydantic import SecretStr
import pytest

from app.ai_providers.config import ProviderSettings
from app.ai_providers.reserved import ReservedAdaptionExecutor
from app.integrations.adaption.provider import AdaptionCoachingProvider, CoachingInput
from app.integrations.transport import ProviderFailure

SETTINGS = ProviderSettings("adaption", True, SecretStr("fixture-only"), timeout_seconds=10,
                            organization_id="fixture-org", model_id="fixture-model")
OPTION = {"finding_code": "bilateral_asymmetry", "practice_id": "supported_shallow_squat"}
CONTEXT = CoachingInput.model_validate(dict(task="recommend", language="en", movement="squat", options=[OPTION]))


async def allowed(operation):
    return True


async def run(executor, key, send, settings=SETTINGS):
    return await executor.execute(settings, send, lambda response: response.text, billable_operation_id=key)


def test_closed_without_store_or_workspace(caplog):
    @asynccontextmanager
    async def offline():
        raise RuntimeError("private-connection-detail")
        yield

    async def request():
        pytest.fail("provider dispatch without reservation")

    worker = ReservedAdaptionExecutor(offline, allowed)
    for key, settings in [("", SETTINGS), ("a", replace(SETTINGS, organization_id=None)), ("b", SETTINGS)]:
        outcome = asyncio.run(run(worker, key, request, settings))
        assert not outcome.ok and "private-connection-detail" not in repr(outcome)
    assert "private-connection-detail" not in caplog.text


@pytest.fixture
def store():
    port = os.getenv("P5_DISPOSABLE_PORT")
    if not port:
        pytest.skip("requires an isolated P5 admission database")
    import psycopg

    params = dict(host="127.0.0.1", port=int(port), dbname="postgres", user="postgres",
                  options="-c statement_timeout=1500")

    @asynccontextmanager
    async def connect():
        async with await psycopg.AsyncConnection.connect(**params) as connection:
            await connection.execute("set local role safemove_provider_runner")
            yield connection

    name = "fixture_" + uuid4().hex
    with psycopg.connect(**params, autocommit=True) as bootstrap:
        assert bootstrap.execute("select current_setting('p5.disposable',true)").fetchone() == ("yes",)
        bootstrap.execute(f"create database {name} template p5_empty")
    params["dbname"] = name
    with psycopg.connect(**params, autocommit=True) as admin:
        admin.execute("""insert into safemove_provider.policy(provider,target,model,per_minute,concurrency,max_cost,ceiling)
                         values ('adaption','fixture-org','fixture-model',6,2,3,15)""")
        yield admin, connect


def drive(task):
    # psycopg async on Windows requires a selector event loop.
    return asyncio.run(task, loop_factory=asyncio.SelectorEventLoop)


def test_cross_worker_admission(store):
    admin, connect = store
    calls = []

    async def request():
        calls.append(1)
        return httpx.Response(200, text="ok")

    async def attempt(key, settings=SETTINGS):
        return await run(ReservedAdaptionExecutor(connect, allowed), key, request, settings)

    async def scenario():
        assert not (await attempt("disabled")).ok
        admin.execute("update safemove_provider.policy set enabled=true")
        for field in ("model_id", "organization_id"):
            assert not (await attempt(field, replace(SETTINGS, **{field: "wrong"}))).ok
        assert not calls
        results = await asyncio.gather(attempt("same"), attempt("same"))
        assert sum(result.ok for result in results) == 1
        assert not (await attempt("same")).ok
        admin.execute("update safemove_provider.policy set per_minute=1")
        assert not (await attempt("rate")).ok
        admin.execute("update safemove_provider.policy set per_minute=6, ceiling=6")
        assert (await attempt("last")).ok
        assert not (await attempt("over")).ok
        assert len(calls) == 2

    drive(scenario())
    assert admin.execute("select sum(reserved_cost) from safemove_provider.reservations").fetchone() == (6,)
    assert admin.execute("""select has_table_privilege('safemove_provider_runner',
        'safemove_provider.policy','update'), has_schema_privilege('authenticated','safemove_provider','usage')
        """).fetchone() == (False, False)


def test_inflight_kill_and_cancellation(store):
    admin, connect = store
    admin.execute("update safemove_provider.policy set enabled=true, concurrency=1")

    async def scenario():
        started, release = asyncio.Event(), asyncio.Event()

        async def held():
            started.set()
            await release.wait()
            return httpx.Response(200, text="discard")

        async def forbidden():
            pytest.fail("concurrent or ambiguous operation was admitted")

        def dispatch(key, send):
            return run(ReservedAdaptionExecutor(connect, allowed), key, send)

        first = asyncio.create_task(dispatch("first", held))
        await asyncio.wait_for(started.wait(), 5)
        assert not (await dispatch("parallel", forbidden)).ok
        admin.execute("update safemove_provider.policy set enabled=false")
        admin.execute("update safemove_provider.policy set enabled=true")
        release.set()
        assert (await first).value is None
        started.clear()
        release.clear()
        second = asyncio.create_task(dispatch("second", held))
        await asyncio.wait_for(started.wait(), 5)
        second.cancel()
        with pytest.raises(asyncio.CancelledError):
            await second
        assert not (await dispatch("second", forbidden)).ok
        assert not (await dispatch("new", forbidden)).ok

    drive(scenario())


def test_real_adapter_with_mock_transport(store):
    admin, connect = store
    admin.execute("update safemove_provider.policy set enabled=true")
    calls = []
    current = True

    async def authority(operation):
        return current

    def handler(request):
        nonlocal current
        assert str(request.url) == SETTINGS.origin + "/api/v1/chat/completions"
        assert request.method == "POST"
        body = json.loads(request.content)
        assert body["store"] is False
        assert json.loads(body["messages"][1]["content"]) == CONTEXT.model_dump(mode="json")
        calls.append(1)
        current = len(calls) == 1
        answer = json.dumps({"selections": [{**OPTION, "emphasis": "focus"}]})
        return httpx.Response(200, json={"model": SETTINGS.model_id, "choices": [
            {"finish_reason": "stop", "message": {"role": "assistant", "content": answer}}]})

    async def scenario():
        adapter = AdaptionCoachingProvider(SETTINGS, ReservedAdaptionExecutor(connect, authority),
                                           httpx.MockTransport(handler))
        result = await adapter.infer(CONTEXT, operation_id="approved")
        assert result.selections[0].practice_id == OPTION["practice_id"]
        for key in ("withdrawn-during-response", "already-withdrawn"):
            with pytest.raises(ProviderFailure):
                await adapter.infer(CONTEXT, operation_id=key)
        assert len(calls) == 2

    drive(scenario())


def test_kill_between_reservation_and_dispatch(store):
    admin, connect = store
    admin.execute("update safemove_provider.policy set enabled=true")
    checks = 0

    async def authority(operation):
        nonlocal checks
        checks += 1
        if checks == 2:
            admin.execute("update safemove_provider.policy set enabled=false")
        return True

    async def forbidden():
        pytest.fail("dispatch after kill switch")

    worker = ReservedAdaptionExecutor(connect, authority)
    result = drive(run(worker, "late-kill", forbidden))
    assert not result.ok and checks == 2
    assert admin.execute("""select count(*) from safemove_provider.reservations
                            where finished_at is not null""").fetchone() == (1,)


def test_ambiguous_transport_failure_survives_new_executor(store):
    admin, connect = store
    admin.execute("update safemove_provider.policy set enabled=true")
    attempts = []

    async def lost():
        attempts.append(1)
        raise httpx.ReadTimeout("fixture")

    async def scenario():
        for _ in range(2):
            result = await run(ReservedAdaptionExecutor(connect, allowed), "uncertain", lost)
            assert not result.ok
        assert len(attempts) == 1
        assert admin.execute("""select reserved_cost, finished_at
                                from safemove_provider.reservations""").fetchall() == [(3, None)]

    drive(scenario())
