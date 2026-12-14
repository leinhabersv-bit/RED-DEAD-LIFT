"""Run against migrated disposable loopback PostgreSQL with psycopg 3."""

import json
import os
import time
from concurrent.futures import ThreadPoolExecutor
from uuid import uuid4

import pytest

CHOICE = "select public.safemove_record_assessment_consent(%s,%s,%s,%s,'assessment','synthetic')"
ISSUE = """insert into safemove_evidence.squat_authorizations
    (user_id,safety_revision,data_mode,expires_at,safety_intake)
    values (%s,%s,%s,now()+interval '10 minutes','{}')"""


@pytest.fixture
def local_consent():
    port = os.getenv("R2_LOCAL_PORT")
    if not port:
        pytest.skip("requires disposable local PostgreSQL")
    import psycopg

    def connect():
        return psycopg.connect(host="127.0.0.1", port=int(port), user="postgres", dbname="postgres",
                               autocommit=True, options="-c statement_timeout=5000")

    owner, other = uuid4(), uuid4()
    with connect() as admin, connect() as user, connect() as foreign, connect() as writer:
        for conn, subject in ((user, owner), (foreign, other)):
            conn.execute("set role authenticated")
            conn.execute("select set_config('request.jwt.claims',%s,false)",
                         (json.dumps(dict(sub=str(subject), is_anonymous=False)),))
        writer.execute("set role service_role")
        admin.execute("insert into auth.users(id) values (%s),(%s)", (owner, other))
        try:
            admin.execute("""insert into public.user_profiles
                (user_id,classification,age,activity_level,training_experience,training_days_per_week)
                select id,'non_athlete',28,'moderate','beginner',2 from auth.users where id in (%s,%s)""",
                          (owner, other))
            yield admin, user, foreign, writer, owner, other, connect
        finally:
            admin.execute("delete from auth.users where id in (%s,%s)", (owner, other))


def choice(status, revision, *, policy="assessment-v1"):
    return uuid4(), revision, status, policy


def snapshot(user):
    return user.execute("select public.safemove_assessment_consent_state('synthetic')").fetchone()[0]


def expect_conflict(connection, request, reason):
    import psycopg

    with pytest.raises(psycopg.Error) as error:
        connection.execute(CHOICE, request)
    assert (error.value.sqlstate, error.value.diag.message_primary) == ("PT409", reason)


def wait_for_lock(admin, connection):
    deadline = time.monotonic() + 3
    while not admin.execute("select pg_blocking_pids(%s)", (connection.info.backend_pid,)).fetchone()[0]:
        assert time.monotonic() < deadline
        time.sleep(.01)


def test_replays_conflicts_legacy_and_cross_owner(local_consent):
    import psycopg

    admin, user, foreign, writer, owner, _, _ = local_consent
    assert (snapshot(user)["status"], snapshot(user)["consent_revision"]) == ("unknown", 0)
    admin.execute("""insert into safemove_evidence.consent_events(user_id,status,policy_version,scope,data_mode)
                     values (%s,'granted','assessment-v1','assessment','synthetic')""", (owner,))
    legacy = snapshot(user)
    assert legacy["status"] == "unknown" and legacy["consent_revision"] > 0
    with pytest.raises(psycopg.errors.InsufficientPrivilege):
        user.execute("select public.safemove_assessment_consent('granted','assessment-v1','assessment','synthetic')")
    expect_conflict(user, choice("granted", legacy["consent_revision"], policy="old"), "consent_policy_changed")
    grant = choice("granted", legacy["consent_revision"])
    user.execute(CHOICE, grant)
    accepted = snapshot(user)
    user.execute(CHOICE, grant)
    assert snapshot(user) == accepted
    expect_conflict(foreign, grant, "consent_request_conflict")
    assert snapshot(foreign)["consent_revision"] == 0
    expect_conflict(user, (grant[0], grant[1], "withdrawn", grant[3]), "consent_request_conflict")
    withdrawal = choice("withdrawn", accepted["consent_revision"], policy="old")
    user.execute(CHOICE, withdrawal)
    withdrawn = snapshot(user)
    user.execute(CHOICE, withdrawal)
    user.execute(CHOICE, grant)
    assert snapshot(user) == withdrawn and withdrawn["status"] == "withdrawn"
    assert admin.execute("select revision from safemove_evidence.safety_revisions where user_id=%s",
                         (owner,)).fetchone() == (2,)
    expect_conflict(user, choice("granted", accepted["consent_revision"]), "stale_consent")
    expect_conflict(foreign, choice("granted", withdrawn["consent_revision"]), "stale_consent")
    user.execute(CHOICE, choice("granted", withdrawn["consent_revision"]))
    fresh = snapshot(user)
    assert fresh["status"] == "granted" and fresh["consent_revision"] > withdrawn["consent_revision"]
    user.execute(CHOICE, withdrawal)
    assert snapshot(user) == fresh


@pytest.mark.parametrize("withdraw_first", [True, False])
def test_grant_and_withdrawal_compare_and_swap(local_consent, withdraw_first):
    admin, user, _, _, owner, _, connect = local_consent
    user.execute(CHOICE, choice("granted", 0))
    revision = snapshot(user)["consent_revision"]
    first = "withdrawn" if withdraw_first else "granted"
    second = "granted" if withdraw_first else "withdrawn"
    with connect() as concurrent:
        concurrent.execute("set role authenticated")
        concurrent.execute("select set_config('request.jwt.claims',%s,false)",
                           (json.dumps(dict(sub=str(owner), is_anonymous=False)),))
        with ThreadPoolExecutor(1) as pool:
            with user.transaction():
                user.execute(CHOICE, choice(first, revision))
                pending = pool.submit(expect_conflict, concurrent, choice(second, revision), "stale_consent")
                wait_for_lock(admin, concurrent)
            pending.result()
    assert snapshot(user)["status"] == first
    if not withdraw_first:
        user.execute(CHOICE, choice("withdrawn", snapshot(user)["consent_revision"]))
    assert snapshot(user)["status"] == "withdrawn"


@pytest.mark.parametrize("withdraw_first", [True, False])
def test_consent_serializes_permission(local_consent, withdraw_first):
    import psycopg

    admin, user, _, writer, owner, other, _ = local_consent
    with pytest.raises(psycopg.errors.CheckViolation):
        writer.execute(ISSUE, (owner, 1, "synthetic"))
    user.execute("select set_config('request.jwt.claims',%s,false)",
                 (json.dumps(dict(sub=str(owner), is_anonymous=True)),))
    with pytest.raises(psycopg.errors.InsufficientPrivilege):
        user.execute(CHOICE, choice("granted", 0))
    user.execute("select set_config('request.jwt.claims',%s,false)",
                 (json.dumps(dict(sub=str(owner), is_anonymous=False)),))
    user.execute(CHOICE, choice("granted", 0))
    for target, mode in ((other, "synthetic"), (owner, "real")):
        with pytest.raises(psycopg.errors.CheckViolation):
            writer.execute(ISSUE, (target, 1, mode))

    first, second = (user, CHOICE, choice("withdrawn", snapshot(user)["consent_revision"])), (
        writer, ISSUE, (owner, 1, "synthetic"),
    )
    if not withdraw_first:
        first, second = second, first
    with ThreadPoolExecutor(1) as pool:
        with first[0].transaction():
            first[0].execute(*first[1:])
            pending = pool.submit(second[0].execute, *second[1:])
            wait_for_lock(admin, second[0])
        if withdraw_first:
            with pytest.raises(psycopg.errors.CheckViolation):
                pending.result()
        else:
            pending.result()
    assert admin.execute("select revision from safemove_evidence.safety_revisions where user_id=%s",
                         (owner,)).fetchone() == (2,)
    assert admin.execute("select state from safemove_evidence.squat_authorizations where user_id=%s",
                         (owner,)).fetchall() == ([] if withdraw_first else [("revoked",)])
    with pytest.raises(psycopg.errors.CheckViolation):
        writer.execute(ISSUE, (owner, 2, "synthetic"))
