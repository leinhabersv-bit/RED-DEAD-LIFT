"""Verify the private publisher on disposable loopback PostgreSQL with psycopg 3."""

import json
import os
import time
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
from datetime import UTC, datetime, timedelta
from uuid import UUID, uuid4

import pytest
from pydantic import ValidationError

from app.personalization.assessment_authority import CaptureReference
from app.personalization.assessment_evidence import AssessmentEvidence
from app.personalization.squat_publication import publish_squat
from test_trusted_squat import FIXTURE


PUBLISH = "select safemove_evidence.publish_synthetic_squat(%s,%s::jsonb)"
TABLE = "safemove_evidence.squat_analyses"
RECEIPTS = "safemove_evidence.squat_publication_receipts"
@pytest.fixture
def db():
    if not os.getenv("R4_LOCAL_PORT"):
        pytest.skip("requires disposable local PostgreSQL")
    import psycopg

    def connect(*, autocommit=True):
        return psycopg.connect(
            host="127.0.0.1", port=int(os.environ["R4_LOCAL_PORT"]), user="postgres", dbname="postgres",
            autocommit=autocommit, options="-c statement_timeout=6000",
        )

    return connect


def record_consent(caller, status):
    revision = caller.execute("""select (public.safemove_assessment_consent_state('synthetic')
                              ->>'consent_revision')::bigint""").fetchone()[0]
    caller.execute("""select public.safemove_record_assessment_consent(
                   %s,%s,%s,'assessment-v1','assessment','synthetic')""", (uuid4(), revision, status))


@pytest.fixture
def issuance(db):
    owner, other = uuid4(), uuid4()
    with db() as admin, db() as consent, db() as service:
        admin.execute("insert into auth.users(id) values (%s),(%s)", (owner, other))
        try:
            admin.execute(
                """insert into public.user_profiles
                   (user_id,classification,age,activity_level,training_experience,training_days_per_week)
                   select id,'non_athlete',28,'moderate','beginner',2 from auth.users where id in (%s,%s)""",
                (owner, other),
            )
            consent.execute("set role authenticated")
            consent.execute("select set_config('request.jwt.claims',%s,false)", (json.dumps({
                "sub": str(owner), "is_anonymous": False,
            }),))
            record_consent(consent, "granted")
            service.execute("set role service_role")
            intake = FIXTURE["seed"]["authorization"]["safety_intake"]
            issued = service.execute(
                """select public.safemove_issue_squat_assessment(%s,1,
                   (public.safemove_assessment_issuance_snapshot(%s)->>'consent_event_id')::bigint,
                   %s::jsonb,'{"status":"eligible","allowed_movements":["squat"]}')""",
                (owner, owner, json.dumps(intake)),
            ).fetchone()[0]
            capture = CaptureReference.model_validate({key: issued[key] for key in CaptureReference.model_fields})
            result = {
                **FIXTURE["seed"]["analysis"], **capture.model_dump(mode="json"),
                "user_id": str(owner), "analysis_id": str(uuid4()),
                "measured_at": datetime.now(UTC).isoformat(), "analyzed_at": datetime.now(UTC).isoformat(),
            }
            yield owner, other, capture, result, consent, service
        finally:
            admin.execute("delete from public.assessment_sessions where user_id in (%s,%s)", (owner, other))
            admin.execute("delete from auth.users where id in (%s,%s)", (owner, other))


@pytest.fixture
def publisher(db):
    @contextmanager
    def open_publisher():
        with db(autocommit=False) as connection:
            connection.execute("set local role safemove_squat_publisher")
            yield connection

    return open_publisher


def call(connection, owner, result):
    return connection.execute(PUBLISH, (owner, json.dumps(result))).fetchone()[0]


def assert_denied(error, code, message):
    assert error.value.sqlstate == code
    assert error.value.diag.message_primary == message


def wait_for_block(admin, pid):
    deadline = time.monotonic() + 3
    while not admin.execute("select pg_blocking_pids(%s)", (pid,)).fetchone()[0]:
        assert time.monotonic() < deadline, "the second database connection never blocked"
        time.sleep(.01)


@pytest.mark.parametrize("case", ["trusted", "abstained"])
def test_publication_retry_and_completion(db, issuance, publisher, case):
    import psycopg

    owner, other, capture, result, _, service = issuance
    result.update(FIXTURE["cases"][case].get("analysis_patch", {}))
    receipt = publish_squat(publisher, owner, capture, result)
    assert publish_squat(publisher, owner, capture, dict(reversed(list(result.items())))) == receipt
    with pytest.raises(psycopg.Error) as conflict:
        publish_squat(publisher, owner, capture, {**result, "model_version": "different-pose-v1"})
    assert_denied(conflict, "PT409", "publication_conflict")
    with pytest.raises(psycopg.Error) as conflict:
        publish_squat(publisher, owner, capture, {**result, "analysis_id": str(uuid4())})
    assert_denied(conflict, "PT409", "publication_conflict")

    reference = {key: str(getattr(receipt, key)) for key in
                 ("session_id", "analysis_id", "safety_decision_id", "data_mode")}
    read = "select public.safemove_squat_evidence(%s,%s::jsonb)"
    evidence = AssessmentEvidence.model_validate(service.execute(read, (owner, json.dumps(reference))).fetchone()[0])
    assert service.execute(read, (other, json.dumps(reference))).fetchone() == (None,)
    assert evidence.analysis is not None
    assert evidence.analysis.outcome == result["outcome"]
    observation = evidence.analysis.for_assessment()
    expected = FIXTURE["cases"][case]
    assert observation.score == expected["score"]
    assessment = {
        **reference, "completed_at": datetime.now(UTC).isoformat(), "observation_status": expected["observation_status"],
        "safety_status": "eligible", "safety_reason_codes": ["prototype_criteria_met"], "allowed_movements": ["squat"],
        "movements": [observation.model_dump(mode="json")],
    }
    complete = "select public.safemove_complete_trusted_squat(%s,%s::jsonb,%s::jsonb,'r4-fixture',null)"
    saved = """select report_id,completed_at,observation_status,analysis_id from public.assessment_sessions where id=%s"""
    service.execute(complete, (owner, json.dumps(reference), json.dumps(assessment)))
    first = service.execute(saved, (receipt.session_id,)).fetchone()
    assert first[0] != receipt.session_id and first[2:] == (expected["observation_status"], receipt.analysis_id)
    assert service.execute("select score from public.movement_results where session_id=%s",
                           (receipt.session_id,)).fetchone() == (expected["score"],)
    assessment["completed_at"] = (datetime.now(UTC) + timedelta(seconds=1)).isoformat()
    service.execute(complete, (owner, json.dumps(reference), json.dumps(assessment)))
    assert service.execute(saved, (receipt.session_id,)).fetchone() == first
    assert publish_squat(publisher, owner, capture, result) == receipt
    with db() as admin:
        assert admin.execute(f"select count(*) from {TABLE} where attempt_id=%s", (capture.attempt_id,)).fetchone() == (1,)
        assert admin.execute(f"select count(*) from {RECEIPTS} where analysis_id=%s", (receipt.analysis_id,)).fetchone() == (1,)


def test_publication_privileges_and_foreign_denial(db, issuance, publisher):
    import psycopg

    owner, other, capture, result, _, service = issuance
    for role in ("anon", "authenticated", "service_role"):
        with db() as connection:
            connection.execute(f"set role {role}")
            with pytest.raises(psycopg.errors.InsufficientPrivilege):
                call(connection, owner, result)
    with pytest.raises(psycopg.errors.InsufficientPrivilege):
        service.execute(f"insert into {TABLE} default values")
    for foreign_result in (result, {**result, "user_id": str(other)}):
        with pytest.raises(psycopg.Error) as denied, publisher() as connection:
            call(connection, other, foreign_result)
        assert_denied(denied, "PT404", "not_found")
    receipt = publish_squat(publisher, owner, capture, result)
    for statement in (f"select * from {TABLE}", f"update {TABLE} set payload='{{}}'",
                      f"insert into {TABLE} default values", f"delete from {RECEIPTS}",
                      f"select * from {RECEIPTS}", "select public.safemove_assessment_issuance_snapshot(null)"):
        with pytest.raises(psycopg.errors.InsufficientPrivilege), publisher() as connection:
            connection.execute(statement)
    assert publish_squat(publisher, owner, capture, result) == receipt


@pytest.mark.parametrize(("patch", "error"), [
    ({"score": 101}, ValidationError),
    ({"source": "p1_session_capture"}, ValidationError),
    ({"attempt_id": None}, ValidationError),
    ({"attempt_id": str(uuid4())}, ValueError),
    ({"user_id": str(uuid4())}, ValueError),
    ({"outcome": "abstained", "abstention_reason": "insufficient_landmarks"}, ValidationError),
])
def test_invalid_producer_output_never_opens_a_connection(patch, error):
    result = {**FIXTURE["seed"]["analysis"], "attempt_id": str(uuid4())}
    capture = CaptureReference.model_validate({key: result[key] for key in CaptureReference.model_fields})

    def unexpected_connection():
        pytest.fail("invalid producer output reached the database")

    with pytest.raises(error):
        publish_squat(unexpected_connection, UUID(result["user_id"]), capture, {**result, **patch})


@pytest.mark.parametrize("deny", ["withdraw", "stop", "expire", "replaced_consent"])
def test_retry_rechecks_current_auth(db, issuance, publisher, deny):
    import psycopg

    owner, _, capture, result, consent, service = issuance
    publish_squat(publisher, owner, capture, result)
    if deny in ("withdraw", "replaced_consent"):
        record_consent(consent, "withdrawn" if deny == "withdraw" else "granted")
    elif deny == "stop":
        service.execute("select public.safemove_assessment_capture(%s,%s::jsonb,'stop')",
                        (owner, capture.model_dump_json()))
    else:
        with db() as admin:
            admin.execute("""update safemove_evidence.squat_authorizations
                             set created_at=now()-interval '2 minutes',expires_at=now()-interval '1 minute'
                             where session_id=%s""", (capture.session_id,))
    with pytest.raises(psycopg.Error) as denied:
        publish_squat(publisher, owner, capture, result)
    assert_denied(denied, "PT409", "session_stopped" if deny == "stop" else "stale_safety")


@pytest.mark.parametrize("first", ["revision", "publication"])
def test_publication_serializes_with_revision(db, issuance, first):
    import psycopg

    owner, _, _, result, _, _ = issuance
    bump = "update public.user_profiles set age=29 where user_id=%s"
    with db() as admin, db() as editor, db() as writer, ThreadPoolExecutor(1) as pool:
        writer.execute("set role safemove_squat_publisher")
        if first == "revision":
            with editor.transaction():
                editor.execute(bump, (owner,))
                waiting = pool.submit(call, writer, owner, result)
                wait_for_block(admin, writer.info.backend_pid)
            with pytest.raises(psycopg.Error) as denied:
                waiting.result()
            assert_denied(denied, "PT409", "stale_safety")
            assert admin.execute(f"select count(*) from {TABLE} where user_id=%s", (owner,)).fetchone() == (0,)
        else:
            with writer.transaction():
                receipt = call(writer, owner, result)
                waiting = pool.submit(editor.execute, bump, (owner,))
                wait_for_block(admin, editor.info.backend_pid)
            waiting.result()
            with pytest.raises(psycopg.Error) as denied:
                call(writer, owner, result)
            assert_denied(denied, "PT409", "stale_safety")
            assert admin.execute(f"select receipt_id from {RECEIPTS} where analysis_id=%s",
                                 (receipt["analysis_id"],)).fetchone() == (UUID(receipt["receipt_id"]),)


def test_concurrent_identical_publications_return_one_receipt(db, issuance):
    owner, _, _, result, _, _ = issuance
    with db() as admin, db() as first, db() as second, ThreadPoolExecutor(1) as pool:
        first.execute("set role safemove_squat_publisher")
        second.execute("set role safemove_squat_publisher")
        with first.transaction():
            expected = call(first, owner, result)
            pending = pool.submit(call, second, owner, result)
            wait_for_block(admin, second.info.backend_pid)
        assert pending.result() == expected


def test_receipt_failure_rolls_back_evidence_and_allows_retry(db, issuance, publisher):
    import psycopg

    owner, _, capture, result, _, _ = issuance
    with db() as admin:
        # Install the failure in the same transaction as the tested statement
        # so the forced error cannot affect other fixture connections.
        with admin.transaction(force_rollback=True):
            admin.execute("""
                create function pg_temp.fail_publication_receipt() returns trigger language plpgsql as
                $$ begin raise check_violation using message = 'synthetic receipt failure'; end; $$;
                create trigger fail_publication_receipt before insert
                on safemove_evidence.squat_publication_receipts
                for each row execute function pg_temp.fail_publication_receipt()
            """)
            with pytest.raises(psycopg.errors.CheckViolation, match="synthetic receipt failure"), admin.transaction():
                admin.execute("set local role safemove_squat_publisher")
                call(admin, owner, result)
            assert admin.execute(f"select count(*) from {TABLE} where attempt_id=%s", (capture.attempt_id,)).fetchone() == (0,)
    assert publish_squat(publisher, owner, capture, result).attempt_id == capture.attempt_id


@pytest.mark.parametrize("first", ["withdrawal", "publication"])
def test_publication_serializes_with_consent_withdrawal(db, issuance, first):
    import psycopg

    owner, _, capture, result, consent, _ = issuance
    with db() as admin, db() as writer, ThreadPoolExecutor(1) as pool:
        writer.execute("set role safemove_squat_publisher")
        if first == "withdrawal":
            with consent.transaction():
                record_consent(consent, "withdrawn")
                pending = pool.submit(call, writer, owner, result)
                wait_for_block(admin, writer.info.backend_pid)
            with pytest.raises(psycopg.Error) as denied:
                pending.result()
            assert_denied(denied, "PT409", "stale_safety")
        else:
            with writer.transaction():
                receipt = call(writer, owner, result)
                pending = pool.submit(record_consent, consent, "withdrawn")
                wait_for_block(admin, consent.info.backend_pid)
            pending.result()
            assert receipt["attempt_id"] == str(capture.attempt_id)
            with pytest.raises(psycopg.Error) as denied:
                call(writer, owner, result)
            assert_denied(denied, "PT409", "stale_safety")
        expected = int(first == "publication")
        assert admin.execute(f"select count(*) from {TABLE} where attempt_id=%s",
                             (capture.attempt_id,)).fetchone() == (expected,)
        assert admin.execute(f"select count(*) from {RECEIPTS} where analysis_id=%s",
                             (result["analysis_id"],)).fetchone() == (expected,)
