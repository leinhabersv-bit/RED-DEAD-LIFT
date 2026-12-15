"""Mounted authenticated squat-to-PDF flow against disposable PostgreSQL.

HTTPX emulates Auth and PostgREST. SQL runs under the actual disposable roles.
"""

import json
from contextlib import contextmanager
from datetime import UTC, datetime
from uuid import uuid4

import httpx

from app.personalization.assessment_authority import CaptureReference
from app.personalization.squat_publication import publish_squat
from test_assessment_authority import capture_reference, example, local_api, local_db, record_choice
from test_trusted_squat import FIXTURE


def test_owner_authority_publication_completion_and_private_pdf(local_db, local_api, example, monkeypatch):
    from psycopg.types.json import Jsonb

    connect, _, owner, other = local_db
    client, _ = local_api
    transport = client.app.state.supabase.transport
    existing = transport.handler

    def respond(request):
        path = request.url.path
        if path == "/rest/v1/rpc/safemove_complete_trusted_squat":
            assert "authorization" not in request.headers
            data = json.loads(request.content)
            assert data["owner_id"] == str(owner) and data["alert"] is None
            with connect("service_role") as db:
                db.execute(
                    "select public.safemove_complete_trusted_squat(%s,%s,%s,%s,%s)",
                    (owner, Jsonb(data["reference"]), Jsonb(data["assessment"]), data["fingerprint"], None),
                )
            return httpx.Response(204)
        if request.method != "GET" or not path.startswith("/rest/v1/"):
            return existing(request)

        identity = {"Bearer owner": owner, "Bearer other": other}[request.headers["authorization"]]
        params = request.url.params
        assert params["user_id"] == f"eq.{identity}"
        table = path.rsplit("/", 1)[1]
        with connect("authenticated", identity) as db:
            if table == "assessment_sessions":
                if "or" in params:
                    # The account has just one completed synthetic assessment.
                    return httpx.Response(200, json=[])
                session = params.get("id", "").removeprefix("eq.") or None
                report = params.get("report_id", "").removeprefix("eq.") or None
                rows = db.execute("""
                    select to_jsonb(s) || jsonb_build_object('movement_results',
                        coalesce((select jsonb_agg(to_jsonb(m)) from public.movement_results m
                                  where m.session_id = s.id and m.user_id = s.user_id), '[]'::jsonb))
                    from public.assessment_sessions s
                    where s.user_id = %s and s.completed_at is not null
                      and (%s::uuid is null or s.id = %s::uuid)
                      and (%s::uuid is null or s.report_id = %s::uuid)
                    order by s.completed_at, s.id
                """, (identity, session, session, report, report)).fetchall()
            elif table == "user_profiles":
                rows = db.execute(
                    "select to_jsonb(p) from public.user_profiles p where p.user_id = %s", (identity,),
                ).fetchall()
            elif table in ("injury_history", "pain_logs", "safety_alerts"):
                # These synthetic test accounts begin with no injury, pain or alert records.
                from psycopg import sql
                assert db.execute(sql.SQL("select count(*) from public.{} where user_id = %s").format(
                    sql.Identifier(table),
                ), (identity,)).fetchone() == (0,)
                rows = []
            else:
                raise AssertionError(f"Unexpected test table {table}")
        offset = int(params.get("offset", 0))
        limit = int(params.get("limit", len(rows)))
        return httpx.Response(200, json=[row[0] for row in rows[offset:offset + limit]])

    monkeypatch.setattr(transport, "handler", respond)

    assert record_choice(client, example["consent_request"]).status_code == 204
    issue = client.post("/api/assessment/issue", json=example["issue_request"])
    assert issue.status_code == 200
    capture = CaptureReference.model_validate(capture_reference(issue.json()["authority"]))

    @contextmanager
    def publisher():
        with connect() as db, db.transaction():
            db.execute("set local role safemove_squat_publisher")
            yield db

    now = datetime.now(UTC)
    producer_output = FIXTURE["seed"]["analysis"] | capture.model_dump(mode="json") | {
        "user_id": str(owner), "analysis_id": str(uuid4()), "measured_at": now, "analyzed_at": now,
    }
    receipt = publish_squat(publisher, owner, capture, producer_output)
    assert publish_squat(publisher, owner, capture, producer_output) == receipt

    reference = receipt.model_dump(mode="json", include={"session_id", "safety_decision_id", "analysis_id", "data_mode"})
    complete = "/api/assessment/complete"
    attempted_override = client.post(complete, json=reference | {"score": 100, "confidence": 1.0, "findings": []})
    assert attempted_override.status_code == 422
    foreign = {"Authorization": "Bearer other"}
    assert client.post(complete, json=reference, headers=foreign).status_code == 404
    done = client.post(complete, json=reference)
    assert done.status_code == 200, done.text
    assert done.json()["assessment"]["movements"][0]["score"] == producer_output["score"]
    report_id = done.json()["report_id"]
    assert client.post(complete, json=reference).json()["report_id"] == report_id

    for path in (f"/api/report/{report_id}/pdf", f"/api/report/{capture.session_id}"):
        report = client.get(path)
        assert report.status_code == 200 and report.content.startswith(b"%PDF-")
        assert report.headers.get_list("cache-control") == ["private, no-store"]
        denied = client.get(path, headers=foreign)
        assert denied.status_code == 404 and not denied.content.startswith(b"%PDF-")
        assert denied.headers.get_list("cache-control") == ["private, no-store"]
