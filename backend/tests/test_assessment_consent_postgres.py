"""Opt-in. Run against migrated disposable loopback Postgres with psycopg 3."""
import json
import os
import time
from concurrent.futures import ThreadPoolExecutor
from uuid import uuid4

import pytest


@pytest.mark.skipif(not os.getenv("R2_LOCAL_PORT"), reason="requires disposable local PostgreSQL")
@pytest.mark.parametrize("withdraw_first", [True, False])
def test_consent_serializes_permission(withdraw_first):
    import psycopg

    def connect():
        return psycopg.connect(host="127.0.0.1", port=int(os.environ["R2_LOCAL_PORT"]),
                               user="postgres", dbname="postgres", autocommit=True,
                               options="-c statement_timeout=5000")

    owner, other = uuid4(), uuid4()
    issue = """insert into safemove_evidence.squat_authorizations
        (user_id,safety_revision,data_mode,expires_at,safety_intake)
        values (%s,%s,%s,now()+interval '10 minutes','{}')"""
    choice = "select public.safemove_assessment_consent(%s,%s,'assessment','synthetic')"
    withdraw = (choice, ("withdrawn", "assessment-v1"))
    permit = (issue, (owner, 1, "synthetic"))
    with connect() as admin, connect() as user, connect() as writer:
        user.execute("set role authenticated")
        writer.execute("set role service_role")
        admin.execute("insert into auth.users(id) values (%s),(%s)", (owner, other))
        try:
            admin.execute("""insert into public.user_profiles
                (user_id,classification,age,activity_level,training_experience,training_days_per_week)
                select id,'non_athlete',28,'moderate','beginner',2 from auth.users where id in (%s,%s)""",
                          (owner, other))
            with pytest.raises(psycopg.errors.CheckViolation):
                writer.execute(*permit)
            for anonymous in (True, False):
                user.execute("select set_config('request.jwt.claims',%s,false)",
                             (json.dumps(dict(sub=str(owner), is_anonymous=anonymous)),))
                if anonymous:
                    with pytest.raises(psycopg.errors.InsufficientPrivilege):
                        user.execute(choice, ("granted", "assessment-v1"))
            with pytest.raises(psycopg.errors.CheckViolation):
                user.execute(choice, ("granted", "old"))
            admin.execute("""insert into safemove_evidence.consent_events
                (user_id,status,policy_version,scope,data_mode)
                values (%s,'granted','old','assessment','synthetic')""", (owner,))
            with pytest.raises(psycopg.errors.CheckViolation):
                writer.execute(*permit)
            user.execute(choice, ("granted", "assessment-v1"))
            for target, mode in ((other, "synthetic"), (owner, "real")):
                with pytest.raises(psycopg.errors.CheckViolation):
                    writer.execute(issue, (target, 1, mode))

            first, second = ((user, withdraw), (writer, permit))
            if not withdraw_first:
                first, second = second, first
            pid = second[0].info.backend_pid
            with ThreadPoolExecutor(1) as pool:
                with first[0].transaction():
                    first[0].execute(*first[1])
                    pending = pool.submit(second[0].execute, *second[1])
                    # Require observed lock contention, not just two sequential calls.
                    deadline = time.monotonic() + 3
                    while not admin.execute("select pg_blocking_pids(%s)", (pid,)).fetchone()[0]:
                        assert time.monotonic() < deadline
                        time.sleep(.01)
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
                writer.execute(issue, (owner, 2, "synthetic"))
        finally:
            admin.execute("delete from auth.users where id in (%s,%s)", (owner, other))
