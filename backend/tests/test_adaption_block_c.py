"""Independent fixture expectations for non-billable Block C replay."""

from contextlib import contextmanager
from datetime import UTC, datetime, timedelta
import json
from pathlib import Path
import asyncio
import socket
from threading import local
from uuid import UUID, uuid4

import pytest

from app.integrations.adaption.evidence_review import (
    DeliveryAuthority, DescriptiveFact, ReplayAdapter, ReplayResponse, evaluate_replay,
    prepare_descriptive, prepare_trusted_squat,
)
from app.personalization.assessment_authority import CaptureReference
from app.personalization.recommendation_schemas import GuidanceRequest
from app.personalization.squat_publication import publish_squat
from app.personalization.safe_gate import make_decision
from conftest import seed_squat
from test_assessment_authority import capture_reference, example, local_api, local_db, record_choice
from test_longitudinal import INTAKE, context, pain_report
from test_p2_block_b import DATE, guidance_for, sample
from test_trusted_squat import FIXTURE as TRUSTED_SQUAT
from app.personalization.data_access import get_current_user_id

CORPUS = json.loads((Path(__file__).parent / "fixtures/p2_adaption_block_c_cases.json").read_text())


@pytest.fixture(autouse=True)
def no_network(monkeypatch):
    original_connect = socket.socket.connect
    original_listen = socket.socket.listen
    original_socketpair = socket.socketpair
    state = local()

    def listen(sock, *args, **kwargs):
        result = original_listen(sock, *args, **kwargs)
        if getattr(state, "creating_pair", False) and sock.family == socket.AF_INET:
            endpoint = sock.getsockname()
            if endpoint[0] == "127.0.0.1":
                state.endpoint = endpoint
        return result

    def block_connection(sock, address):
        # Windows asyncio's socketpair fallback opens a fresh, ephemeral IPv4
        # listener. Permit exactly one handshake to that listener in this thread.
        if (
            getattr(state, "creating_pair", False)
            and sock.family == socket.AF_INET
            and address == getattr(state, "endpoint", None)
        ):
            state.endpoint = None
            return original_connect(sock, address)
        pytest.fail("Offline acceptance unexpectedly opened a socket")

    def socketpair(*args, **kwargs):
        state.creating_pair = True
        state.endpoint = None
        try:
            return original_socketpair(*args, **kwargs)
        finally:
            state.creating_pair = False
            state.endpoint = None

    def unexpected(*args, **kwargs):
        pytest.fail("Offline acceptance unexpectedly opened a socket")

    monkeypatch.setattr(socket, "socketpair", socketpair)
    monkeypatch.setattr(socket.socket, "listen", listen)
    monkeypatch.setattr(socket.socket, "connect", block_connection)
    monkeypatch.setattr(socket.socket, "connect_ex", unexpected)
    monkeypatch.setattr(socket, "create_connection", unexpected)


def test_network_guard_allows_asyncio_wakeup():
    loop = asyncio.new_event_loop()
    try:
        called = []
        loop.call_soon_threadsafe(called.append, "awake")
        loop.run_until_complete(asyncio.sleep(0))
        assert called == ["awake"]
    finally:
        loop.close()


@pytest.mark.parametrize(("family", "address"), [
    (socket.AF_INET, ("127.0.0.1", 443)),
    (socket.AF_INET, ("127.0.0.2", 443)),
    (socket.AF_INET, ("192.0.2.1", 443)),
    (socket.AF_INET6, ("::1", 443)),
    (socket.AF_INET6, ("2001:db8::1", 443)),
    (socket.AF_INET, ("api.adaption.ai", 443)),
    (socket.AF_INET, ("api.elevenlabs.io", 443)),
])
@pytest.mark.parametrize("method", ["connect", "connect_ex"])
def test_network_guard_rejects_direct_socket_calls(family, address, method):
    with socket.socket(family) as client:
        with pytest.raises(pytest.fail.Exception, match="unexpectedly opened"):
            getattr(client, method)(address)


def test_network_guard_rejects_http_style_connection():
    with pytest.raises(pytest.fail.Exception, match="unexpectedly opened"):
        socket.create_connection(("api.elevenlabs.io", 443))


def fixture_case(case):
    metadata = CORPUS["movements"][case["movement"]]
    facts = []
    sources = []
    authority = None
    for index, fact in enumerate(metadata["facts"]):
        kind = case["setup"] if index == 0 and case["setup"] in ("forecast", "hypothetical") else "derived"
        row, snapshot = sample((case["movement"], metadata["protocol"], fact["metric"], fact["unit"],
                                fact["side"], fact["value"]), kind=kind)
        if index == 0 and case["setup"] == "wrong-unit":
            row = row.model_copy(update={"unit": "yards"})
        evidence_id = f"synthetic-{index}"
        row = row.model_copy(update={"evidence_id": evidence_id})
        sources.append(snapshot.sources[0].model_copy(update={"evidence_id": evidence_id}))
        facts.append(DescriptiveFact(row, required=index == 0,
                                     requires_reference=index == 0 and case["setup"] == "missing-reference"))
        if fact["side"] is not None:
            authority = snapshot
    assert authority is not None
    authority = authority.model_copy(update={"sources": tuple(sources)})
    reads = 0

    def read():
        nonlocal reads
        reads += 1
        current = authority
        if case["setup"] == "withdrawal" and reads > 1:
            current = current.model_copy(update={"consent_revision": None})
        return prepare_descriptive(current, facts, locale="en", now=DATE)

    payload = case["reply"]
    response = ReplayResponse(failure=payload["failure"]) if "failure" in payload else ReplayResponse(json.dumps(payload))
    return read, ReplayAdapter({case["id"]: response})


@pytest.mark.parametrize("case", CORPUS["cases"], ids=lambda case: case["id"])
def test_balanced_independent_corpus(case):
    reader, replay = fixture_case(case)
    result = evaluate_replay(reader, replay, case["id"], clock=lambda: DATE)
    expected = case["expected"]
    assert (result.disposition, result.reason) == (expected["disposition"], expected["reason"])
    assert (result.coverage.offered, result.coverage.accepted) == (expected["offered"], expected["accepted"])
    assert result.coaching_authorized is result.practice_authorized is result.assessment_authorized is False
    assert result.calibrated_confidence is None
    if result.disposition == "withheld":
        assert not result.text
    else:
        assert all("Synthetic" in text for text in result.text)
    if case["id"].endswith("optional-omission"):
        assert result.coverage.omitted_optional == ("fact-2",) and not result.coverage.missing_required
    if case["id"].endswith("required-omission"):
        assert result.coverage.missing_required == ("fact-1",) and len(result.text) == 2
    if case["id"].endswith("mixed-unknown"):
        assert result.coverage.unsupported == ("unsupported_citation_1",)
        assert len(result.text) == 2 and all("forged-citation" not in text for text in result.text)


def test_outbound_descriptive_allowlist_contains_no_values_or_private_identifiers():
    reader, _ = fixture_case(CORPUS["cases"][0])
    prepared = reader()
    request = prepared.request.model_dump(mode="json")
    assert set(request) == {"locale", "movement", "protocol", "options"}
    assert set(request["options"][0]) == {
        "citation", "metric", "unit", "side", "classification", "definition_version", "reference_revision",
    }
    payload = json.dumps(request)
    assert str(prepared.authority.owner_id) not in payload
    assert prepared.sources[0][1].evidence_id not in payload
    assert "confidence" not in payload and "value" not in payload


@pytest.mark.parametrize("state", ["stop", "revoke", "revision", "restrict", "consent", "expire"])
@pytest.mark.parametrize("bad_reply", [False, True])
def test_current_authority_controls_replay_and_fallback(state, bad_reply):
    from app.personalization.safe_gate import make_decision
    from app.personalization.schemas import Movement

    row, authority = sample()
    updates = {
        "stop": {"state": "stopped"},
        "revoke": {"state": "revoked"},
        "revision": {"safety_revision": authority.safety_revision + 1},
        "restrict": {"safety": make_decision("caution", ("fixture",), None,
                                             restrictions={Movement.RUNNING: {"fixture"}})},
        "consent": {"consent_revision": None},
        "expire": {"expires_at": DATE},
    }
    snapshots = iter((authority, authority.model_copy(update=updates[state])))
    replay = ReplayAdapter({"case": ReplayResponse(
        "not JSON" if bad_reply else '{"locale":"en","citations":["fact-1"]}',
    )})
    result = evaluate_replay(lambda: prepare_descriptive(next(snapshots), (DescriptiveFact(row),),
                                                         locale="en", now=DATE), replay, "case", clock=lambda: DATE)
    assert result.disposition == "withheld" and not result.text


@pytest.mark.parametrize("failure", [
    "disabled", "missing_configuration", "timeout", "cancelled", "rate_limited",
    "unavailable", "auth_rejected", "invalid_response", "wrong_model",
    "duplicate_operation", "budget_rejected", "circuit_open",
])
def test_mock_failure_preserves_current_deterministic_text(failure):
    row, authority = sample()
    reader = lambda: prepare_descriptive(authority, (DescriptiveFact(row),), locale="en", now=DATE)
    result = evaluate_replay(reader, ReplayAdapter({"case": ReplayResponse(failure=failure)}), "case", clock=lambda: DATE)
    assert result.disposition == "deterministic_fallback" and result.reason == failure
    assert result.text == ("Synthetic squat derived evidence: projected knee angle min 100 degrees (left).",)


def test_missing_authority_and_unreviewed_locale_withhold():
    row, authority = sample()
    replay = ReplayAdapter({"case": ReplayResponse('{"locale":"en","citations":["fact-1"]}')})
    for snapshot, locale, reason in (
        (authority, "es", "descriptive_locale_unreviewed"),
        (authority, "fr", "descriptive_locale_unreviewed"),
        (authority.model_copy(update={"consent_revision": None}), "en", "consent_unavailable"),
    ):
        result = evaluate_replay(
            lambda: prepare_descriptive(snapshot, (DescriptiveFact(row),), locale=locale, now=DATE),
            replay, "case", clock=lambda: DATE,
        )
        assert result.disposition == "withheld" and result.reason == reason and not result.text


def test_personal_reference_and_cross_subject_are_verified():
    from app.personalization.p1_evidence_review import ReviewReference

    row, authority = sample()
    reference = ReviewReference(
        reference_id=UUID(int=440), revision=2, metric=row.metric, definition_version=row.definition_version,
        side=row.side, contributor_ids=(UUID(int=441),), created_at=DATE-timedelta(days=2),
    )
    row = row.model_copy(update={"reference": reference})
    facts = (DescriptiveFact(row, requires_reference=True),)
    prepared = prepare_descriptive(authority.model_copy(update={"reference": reference}), facts, locale="en", now=DATE)
    assert prepared.request.options[0].reference_revision == 2
    assert prepare_descriptive(authority, facts, locale="en", now=DATE).request is None
    alien = row.model_copy(update={"subject_id": UUID(int=222)})
    assert prepare_descriptive(authority, (DescriptiveFact(alien),), locale="en", now=DATE).reason == "subject_mismatch"


def trusted_sample(client, repository, now, *, locale="en"):
    attempt = UUID(int=332)
    reference = seed_squat(client, {"status": "ok", "confidence": .95, "findings": [
        {"code": "bilateral_asymmetry", "confidence": .95},
    ]}, INTAKE, attempt_id=attempt, measured_at=now)
    request = GuidanceRequest.model_validate(reference | {"language": locale})
    owner = get_current_user_id()
    server_evidence = repository.get_assessment_evidence(owner, request.assessment_reference())
    authority = DeliveryAuthority(
        owner_id=owner, session_id=request.session_id, decision_id=request.safety_decision_id, attempt_id=attempt,
        safety_revision=server_evidence.current_revision, consent_revision=1, state="active",
        expires_at=server_evidence.authorization.expires_at,
    )
    return request, authority


@pytest.mark.parametrize("locale", ["en", "es"])
def test_trusted_squat_keeps_reviewed_wording_and_pairs(context, locale):
    _, client, repository, now = context
    request, authority = trusted_sample(client, repository, now, locale=locale)
    guidance = guidance_for(repository)
    reader = lambda: prepare_trusted_squat(guidance, authority, request, now=datetime.now(UTC))
    prepared = reader()
    pair, = prepared.request.options
    reply = {"locale": locale, "output": {"selections": [pair.model_dump(mode="json") | {"emphasis": "focus"}]}}
    output = evaluate_replay(reader, ReplayAdapter({"fixture": ReplayResponse(json.dumps(reply))}), "fixture",
                             clock=lambda: datetime.now(UTC))
    assert output.disposition == "mock_replay" and output.locale == locale and len(output.text) == 1
    assert output.coverage.factual_coverage == 1
    wrong = reply | {"locale": "es" if locale == "en" else "en"}
    fallback = evaluate_replay(reader, ReplayAdapter({"fixture": ReplayResponse(json.dumps(wrong))}), "fixture",
                               clock=lambda: datetime.now(UTC))
    assert fallback.reason == "locale_mismatch" and fallback.disposition == "deterministic_fallback"
    tampered = reply | {"output": {"selections": [
        pair.model_dump(mode="json") | {"practice_id": "unapproved", "emphasis": "focus"},
    ]}}
    failed = evaluate_replay(reader, ReplayAdapter({"fixture": ReplayResponse(json.dumps(tampered))}), "fixture",
                             clock=lambda: datetime.now(UTC))
    assert failed.reason == "unapproved_or_incomplete_practice_selection"
    assert failed.text == fallback.text
    assert failed.coverage.unsupported and failed.coverage.missing_required
    assert not output.coaching_authorized


def test_trusted_fallback_rechecks_real_p2_symptom_and_revision_state(context):
    _, client, repository, now = context
    request, authority = trusted_sample(client, repository, now)
    guidance = guidance_for(repository)
    counter = 0

    def reader():
        nonlocal counter
        counter += 1
        if counter == 2:
            assert client.post("/api/pain", json=pain_report("knee", "left", 1, red_flags={
                **INTAKE["red_flags"], "unable_to_bear_weight": True,
            })).status_code == 201
        return prepare_trusted_squat(guidance, authority, request, now=datetime.now(UTC))

    result = evaluate_replay(reader, ReplayAdapter({"fixture": ReplayResponse(failure="timeout")}), "fixture",
                             clock=lambda: datetime.now(UTC))
    assert result.disposition == "withheld" and not result.text


@pytest.mark.parametrize("raw", [
    '{"locale":"es","locale":"en","citations":["fact-1"]}',
    '{"locale":"en","citations":["fact-1"],"value":999}',
    '{"locale":"en","citations":["fact-1","fact-1"]}',
    '{"locale":"en","citations":[{"source":"fact-1","degrees":999}]}',
])
def test_malformed_duplicate_and_fabricated_claims_never_deliver(raw):
    row, authority = sample()
    result = evaluate_replay(
        lambda: prepare_descriptive(authority, (DescriptiveFact(row),), locale="en", now=DATE),
        ReplayAdapter({"fixture": ReplayResponse(raw)}), "fixture", clock=lambda: DATE,
    )
    assert result.disposition == "deterministic_fallback" and result.reason
    assert result.text == ("Synthetic squat derived evidence: projected knee angle min 100 degrees (left).",)


@pytest.mark.parametrize(("classification", "experience", "sport"), [
    ("non_athlete", "beginner", None),
    ("athlete", "advanced", "basketball"),
    ("athlete", "intermediate", "running"),
])
def test_profile_context_kept_local_when_trusted_pair_is_available(context, classification, experience, sport):
    _, client, repository, now = context
    update = {"classification": classification, "training_experience": experience,
              "fitness_goals": ["Synthetic activity goal"]}
    if sport is not None:
        update["primary_sport"] = sport
    assert client.patch("/api/profile", json=update).status_code == 200
    attempt = UUID(int=555)
    # The test fixture profile creation and update advance the local owner revision.
    reference = seed_squat(client, {"status": "ok", "confidence": .95, "findings": [
        {"code": "bilateral_asymmetry", "confidence": .95},
    ]}, INTAKE, attempt_id=attempt, measured_at=now, revision=2)
    request = GuidanceRequest.model_validate(reference)
    owner = get_current_user_id()
    evidence = repository.get_assessment_evidence(owner, request.assessment_reference())
    authority = DeliveryAuthority(
        owner_id=owner, session_id=request.session_id, decision_id=request.safety_decision_id,
        attempt_id=attempt, safety_revision=evidence.current_revision, consent_revision=1, state="active",
        expires_at=evidence.authorization.expires_at,
    )
    prepared = prepare_trusted_squat(guidance_for(repository), authority, request, now=datetime.now(UTC))
    payload = prepared.request.model_dump(mode="json")
    assert set(payload) == {"task", "language", "movement", "options"}
    assert set(payload["options"][0]) == {"finding_code", "practice_id"}
    assert "Synthetic activity goal" not in json.dumps(payload)


def test_db_backed_withdrawal_during_replay_removes_fallback(local_db, local_api, example):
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
    result = TRUSTED_SQUAT["seed"]["analysis"] | capture.model_dump(mode="json") | {
        "user_id": str(owner), "analysis_id": str(uuid4()), "measured_at": now, "analyzed_at": now,
    }
    receipt = publish_squat(publisher, owner, capture, result)
    request = GuidanceRequest.model_validate(receipt.model_dump(include={
        "session_id", "safety_decision_id", "analysis_id", "data_mode",
    }))
    authority = DeliveryAuthority(
        owner_id=owner, session_id=capture.session_id, attempt_id=capture.attempt_id,
        decision_id=capture.safety_decision_id, safety_revision=repository.get_issuance_snapshot(owner).safety_revision,
        consent_revision=repository.get_issuance_snapshot(owner).consent_event_id,
        state="active", expires_at=repository.get_assessment_evidence(owner, request.assessment_reference()).authorization.expires_at,
    )
    guidance = guidance_for(repository)
    calls = 0

    def reader():
        nonlocal calls
        calls += 1
        if calls == 2:
            assert record_choice(client, example["withdraw_request"]).status_code == 204
        snapshot = repository.get_issuance_snapshot(owner)
        return prepare_trusted_squat(guidance, authority.model_copy(update={
            "consent_revision": snapshot.consent_event_id, "safety_revision": snapshot.safety_revision,
        }), request, now=datetime.now(UTC))

    output = evaluate_replay(reader, ReplayAdapter({"fixture": ReplayResponse(failure="timeout")}), "fixture",
                             clock=lambda: datetime.now(UTC))
    assert calls == 2 and output.disposition == "withheld" and not output.text
