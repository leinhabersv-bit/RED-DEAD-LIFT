"""Independent security tests for the repository-owned Block C delivery path."""

from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
from datetime import UTC, datetime, timedelta
from inspect import signature
from uuid import uuid4

import pytest

from app.integrations.adaption.evidence_review import ReplayResponse
from app.integrations.adaption.review_delivery import deliver_replay
from app.personalization.assessment_authority import CaptureReference, IssuanceSnapshot
from app.personalization.data_access import UserDataAccess, get_current_user_id
from app.personalization.recommendation_schemas import AssessmentReference
from app.personalization.schemas import PainRecord
from app.personalization.squat_publication import publish_squat
from test_adaption_block_c import trusted_sample
from test_assessment_authority import capture_reference, example, local_api, local_db, record_choice
from test_longitudinal import INTAKE, context, pain_report
from test_p2_block_b import guidance_for
from test_trusted_squat import FIXTURE

VALID = '{"locale":"en","citations":["fact-1"]}'


class Replay:
    def __init__(self, reply, during=lambda: None):
        self.reply = reply
        self.during = during
        self.calls = 0

    def replay(self, case_id):
        self.calls += 1
        self.during()
        return ReplayResponse(self.reply)


class MemoryRepository:
    def __init__(self, repository, evidence):
        self.repository = repository
        analysis = evidence.analysis
        metric = FIXTURE["seed"]["analysis"]["joint_metrics"][0]
        self.row = evidence.model_copy(update={"analysis": analysis.model_copy(update={
            "view": "side", "joint_metrics": (type(analysis).model_validate(
                analysis.model_dump() | {"joint_metrics": [metric]},
            ).joint_metrics[0],),
        })})
        self.snapshot = IssuanceSnapshot(safety_revision=evidence.current_revision, consent_event_id=1)
        self.lookups = []

    def get_issuance_snapshot(self, owner):
        self.lookups.append(owner)
        if isinstance(self.snapshot, Exception):
            raise self.snapshot
        return self.snapshot

    def get_assessment_evidence(self, owner, reference):
        self.lookups.append((owner, reference))
        return self.row

    def __getattr__(self, name):
        return getattr(self.repository, name)


@pytest.fixture
def memory(context):
    _, client, repository, now = context
    request, authority = trusted_sample(client, repository, now)
    reference = request.assessment_reference()
    owner = get_current_user_id()
    repo = MemoryRepository(repository, repository.get_assessment_evidence(owner, reference))
    return client, repo, owner, reference, authority.attempt_id


def run(repository, owner, reference, attempt, replay, *, lane="descriptive"):
    guidance = guidance_for(repository)
    return deliver_replay(UserDataAccess(owner, repository), guidance.screening.safe_gate,
                          guidance.screening.sport_dna, guidance.library,
                          reference, attempt, lane, "en", replay, "fixture")


def assert_withheld(result):
    assert result.disposition == "withheld" and not result.text


def test_current_unchanged_repository_evidence_allows_description(memory):
    _, repo, owner, reference, attempt = memory
    result = run(repo, owner, reference, attempt, Replay(VALID))
    assert result.disposition == "mock_replay" and "knee flexion" in result.text[0]
    assert result.calibrated_confidence is None
    assert result.coaching_authorized is result.practice_authorized is result.assessment_authorized is False
    assert all(lookup in (owner, (owner, reference)) for lookup in repo.lookups)


@pytest.mark.parametrize("reply", [VALID, "malformed"])
def test_cached_pre_withdrawal_authority_is_never_read(memory, reply):
    _, repo, owner, reference, attempt = memory
    cached = repo.snapshot
    assert cached.consent_event_id == 1

    def withdraw():
        repo.snapshot = cached.model_copy(update={"consent_event_id": None})

    replay = Replay(reply, withdraw)
    assert_withheld(run(repo, owner, reference, attempt, replay))
    assert replay.calls == 1
    assert_withheld(run(repo, owner, reference, attempt, replay))
    assert replay.calls == 1


def test_no_caller_authority_callback_parameter():
    parameters = signature(deliver_replay).parameters
    assert "read_current" not in parameters and "authority" not in parameters
    with pytest.raises(TypeError, match="unexpected keyword"):
        deliver_replay(read_current=lambda: None)


@pytest.mark.parametrize("change", ["stop", "revision", "expire", "evidence", "timeout", "missing", "malformed", "pain",
    "persistent", "worsening", "provenance"])
def test_changes_withhold_prepared_text(memory, change):
    client, repo, owner, reference, attempt = memory

    def mutate():
        if change in ("stop", "expire"):
            update = {"state": "stopped"} if change == "stop" else {"expires_at": datetime.now(UTC)-timedelta(seconds=1)}
            repo.row = repo.row.model_copy(update={"authorization": repo.row.authorization.model_copy(update=update)})
        elif change == "revision":
            repo.snapshot = repo.snapshot.model_copy(update={"safety_revision": repo.snapshot.safety_revision + 1})
        elif change == "evidence":
            repo.row = repo.row.model_copy(update={"analysis": None})
        elif change == "provenance":
            no_longer_original = repo.row.analysis.model_copy(update={"model_version": "different_fixture"})
            repo.row = repo.row.model_copy(update={"analysis": no_longer_original})
        elif change in ("persistent", "worsening"):
            intensities = (3, 2, 1) if change == "persistent" else (1, 1, 3)
            for days, intensity in zip((12, 7, 2), intensities, strict=True):
                repo.add_pain(owner, PainRecord(
                    id=uuid4(), recorded_at=datetime.now(UTC)-timedelta(days=days),
                    **pain_report("knee", "left", intensity),
                ))
        elif change == "timeout":
            repo.snapshot = TimeoutError()
        elif change == "missing":
            repo.snapshot = None
        elif change == "malformed":
            repo.snapshot = {"consent_event_id": 1, "safety_revision": "invalid"}
        else:
            assert client.post("/api/pain", json=pain_report("knee", "left", 1, red_flags={
                **INTAKE["red_flags"], "unable_to_bear_weight": True,
            })).status_code == 201

    replay = Replay(VALID, mutate)
    assert_withheld(run(repo, owner, reference, attempt, replay))
    assert replay.calls == 1


@pytest.mark.parametrize("field", ["owner", "session_id", "safety_decision_id", "analysis_id", "attempt"])
def test_substituted_repository_evidence_is_withheld(memory, field):
    _, repo, owner, reference, attempt = memory
    if field == "owner":
        owner = uuid4()
    elif field == "attempt":
        attempt = uuid4()
    else:
        reference = reference.model_copy(update={field: uuid4()})
    replay = Replay(VALID)
    assert_withheld(run(repo, owner, reference, attempt, replay))
    assert replay.calls == 0


@pytest.mark.parametrize("reply", [VALID, "malformed"])
@pytest.mark.parametrize("action", ["withdraw", "stop"])
def test_disposable_postgres_concurrent_revocation(local_db, local_api, example, reply, action):
    connect, _, owner, other = local_db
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
    assert_withheld(run(repository, other, reference, capture.attempt_id, Replay(VALID)))
    assert run(repository, owner, reference, capture.attempt_id, Replay(VALID)).disposition == "mock_replay"
    def revoke_current():
        if action == "withdraw":
            return record_choice(client, example["withdraw_request"])
        return client.post("/api/assessment/capture/stop", json=capture.model_dump(mode="json"))

    with ThreadPoolExecutor(max_workers=1) as pool:
        replay = Replay(reply, lambda: pool.submit(revoke_current).result(timeout=5).raise_for_status())
        assert_withheld(run(repository, owner, reference, capture.attempt_id, replay))
    assert replay.calls == 1
    assert_withheld(run(repository, owner, reference, capture.attempt_id, replay))
    assert replay.calls == 1
