import json
import os
from contextlib import contextmanager
from pathlib import Path
from uuid import UUID, uuid4

import httpx
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.personalization.assessment_authority import AssessmentIssue, AssessmentIssuance, CaptureReference
from app.personalization.assessment_authority_router import create_assessment_authority_router
from app.personalization.assessment_evidence import AssessmentSafetyConflict
from app.personalization.consent import AssessmentConsent
from app.personalization.data_access import SupabaseAccess
from app.personalization.recommendation_schemas import AssessmentReference
from app.personalization.repository import RepositoryUnavailableError
from app.personalization.safe_gate import SafeGate, SafetyRules
from app.personalization.screening_schemas import SafetyDecision
from app.personalization.sport_dna import SportDNA
from app.personalization.supabase_repository import SupabaseUserIntelligenceRepository


EXAMPLES = Path(__file__).resolve().parents[2] / "docs" / "examples"


@pytest.fixture
def example():
    return json.loads((EXAMPLES / "p2-assessment-authority.json").read_text())


def authority_app(supabase):
    app = FastAPI()
    app.state.supabase = supabase
    app.include_router(create_assessment_authority_router(SafeGate(SafetyRules()), SportDNA()))
    return app


def test_synthetic_fixture_and_auth_boundary(example):
    AssessmentConsent.model_validate(example["consent_request"])
    AssessmentConsent.model_validate(example["withdraw_request"])
    AssessmentIssue.model_validate(example["issue_request"])
    response = AssessmentIssuance.model_validate(example["issue_response"])
    reference = CaptureReference.model_validate(example["capture_reference"])
    assert reference.model_dump() == response.authority.model_dump(include=set(CaptureReference.model_fields))
    for field in ("attempt_id", "session_id", "safety_decision_id"):
        assert getattr(reference, field).version == 4

    def anonymous(request):
        assert request.url.path == "/auth/v1/user"
        return httpx.Response(200, json={"id": str(uuid4()), "is_anonymous": True})

    supabase = SupabaseAccess("https://example.invalid", "sb_publishable_synthetic", httpx.MockTransport(anonymous))
    with TestClient(authority_app(supabase)) as client:
        assert client.post("/api/assessment/issue", json=example["issue_request"]).status_code == 401
        assert client.post("/api/assessment/issue", json=example["issue_request"],
                           headers={"Authorization": "Bearer anonymous"}).status_code == 403


@pytest.fixture
def local_db():
    port = os.getenv("R2_LOCAL_PORT")
    if not port:
        pytest.skip("requires migrated disposable local PostgreSQL")
    import psycopg

    @contextmanager
    def connect(role=None, owner=None):
        with psycopg.connect(host="127.0.0.1", port=int(port), user="postgres", dbname="postgres",
                             autocommit=True, options="-c statement_timeout=5000") as db:
            if role == "service_role":
                db.execute("set role service_role")
            if role == "authenticated":
                db.execute("set role authenticated")
                db.execute("select set_config('request.jwt.claims', %s, false)",
                           (json.dumps({"sub": str(owner), "is_anonymous": False}),))
            yield db

    owner, other = uuid4(), uuid4()
    with connect() as admin:
        admin.execute("insert into auth.users(id) values (%s), (%s)", (owner, other))
        try:
            admin.execute("""insert into public.user_profiles
                (user_id,classification,age,activity_level,training_experience,training_days_per_week)
                select id,'non_athlete',28,'moderate','beginner',2 from auth.users where id in (%s,%s)""", (owner, other))
            yield connect, admin, owner, other
        finally:
            admin.execute("delete from auth.users where id in (%s, %s)", (owner, other))


@pytest.fixture
def local_api(local_db):
    import psycopg
    from psycopg.types.json import Jsonb

    connect, _, owner, other = local_db
    tokens = {"Bearer owner": owner, "Bearer other": other}
    # The network boundary is synthetic. The two credentials use their real
    # database roles and execute the exact RPC arguments from the adapter.
    rpcs = {
        "safemove_assessment_consent": ("authenticated", "status policy_version scope data_mode"),
        "safemove_screening_history": ("authenticated", "since"),
        "safemove_assessment_issuance_snapshot": ("service_role", "owner_id"),
        "safemove_issue_squat_assessment": ("service_role", "owner_id safety_revision consent_event_id intake decision"),
        "safemove_assessment_capture": ("service_role", "owner_id reference action"),
        "safemove_squat_evidence": ("service_role", "owner_id reference"),
    }

    def rpc(request):
        caller = tokens.get(request.headers.get("authorization"))
        if request.url.path == "/auth/v1/user":
            return httpx.Response(200, json={"id": str(caller), "is_anonymous": False})
        name = request.url.path.removeprefix("/rest/v1/rpc/")
        role, arguments = rpcs[name]
        assert bool(caller) == (role == "authenticated")
        body = json.loads(request.content)
        names = arguments.split()
        assert set(names) == body.keys()
        parameters = [Jsonb(body[key]) if isinstance(body[key], dict) else body[key] for key in names]
        try:
            with connect(role, caller) as db:
                value = db.execute(f"select public.{name}({', '.join(['%s'] * len(names))})", parameters).fetchone()[0]
        except psycopg.Error as error:
            status = {"PT404": 404, "PT409": 409}.get(error.sqlstate)
            if status is None:
                raise
            return httpx.Response(status, json={"code": error.sqlstate, "message": error.diag.message_primary})
        if name in ("safemove_assessment_consent", "safemove_assessment_capture"):
            return httpx.Response(204)
        return httpx.Response(200, content=json.dumps(value), headers={"Content-Type": "application/json"})

    transport = httpx.MockTransport(rpc)
    supabase = SupabaseAccess("https://example.invalid", "sb_publishable_synthetic", transport, "sb_secret_synthetic")
    with TestClient(authority_app(supabase), headers={"Authorization": "Bearer owner"}) as client:
        with httpx.Client(base_url=supabase.url, transport=transport, headers={"Authorization": "Bearer owner"}) as reader:
            with httpx.Client(base_url=supabase.url, transport=transport, headers={"apikey": "sb_secret_synthetic"}) as writer:
                yield client, SupabaseUserIntelligenceRepository(reader, owner, writer)


def capture_reference(authority):
    return {field: authority[field] for field in CaptureReference.model_fields}


def test_withdrawal_blocks_pending_capture_and_evidence(local_db, local_api, example):
    import psycopg
    from psycopg.types.json import Jsonb

    connect, admin, owner, _ = local_db
    client, repo = local_api
    issue = "/api/assessment/issue"
    consent = "/api/assessment/consent"
    body = example["issue_request"]

    denied = client.post(issue, json=body)
    assert (denied.status_code, denied.json()["code"]) == (409, "consent_required")
    assert client.post(consent, json=example["consent_request"]).status_code == 204
    response = client.post(issue, json=body)
    assert response.status_code == 200, response.text
    authority = response.json()["authority"]
    assert response.headers["Cache-Control"] == "private, no-store"
    assert response.json()["safety"] == example["issue_response"]["safety"]
    assert client.post(issue, json=body).json()["authority"] == authority
    refs = capture_reference(authority)
    assert all(UUID(refs[field]).version == 4 for field in ("session_id", "safety_decision_id", "attempt_id"))
    reference = CaptureReference.model_validate(refs)
    repo.transition_capture(owner, reference, "check")
    before_withdrawal = repo.get_issuance_snapshot(owner)

    source = json.loads((EXAMPLES / "p2-squat-handoff.json").read_text())["seed"]["analysis"]
    payload = {key: value for key, value in source.items() if key not in {
        "user_id", "session_id", "safety_decision_id", "analysis_id", "movement", "data_mode", "measured_at", "analyzed_at",
    }}

    def store_capture(db, refs, attempt):
        return db.execute("""insert into safemove_evidence.squat_analyses
            (user_id,session_id,safety_decision_id,attempt_id,data_mode,measured_at,analyzed_at,payload)
            values (%s,%s,%s,%s,'synthetic',statement_timestamp(),statement_timestamp(),%s) returning analysis_id""",
            (owner, refs["session_id"], refs["safety_decision_id"], attempt, Jsonb(payload))).fetchone()[0]

    with connect("service_role") as writer:
        legacy_session, legacy_decision = writer.execute("""insert into safemove_evidence.squat_authorizations
            (user_id,safety_revision,data_mode,expires_at,safety_intake)
            values (%s,1,'synthetic',clock_timestamp()+interval '10 minutes','{}') returning session_id,safety_decision_id""",
            (owner,)).fetchone()
        with pytest.raises(psycopg.Error) as legacy:
            store_capture(writer, {"session_id": legacy_session, "safety_decision_id": legacy_decision}, None)
        assert legacy.value.sqlstate == "PT404"

        with pytest.raises(psycopg.Error) as missing:
            store_capture(writer, refs, None)
        assert missing.value.sqlstate == "PT404"
        assert client.post(consent, json=example["withdraw_request"]).status_code == 204
        with pytest.raises(AssessmentSafetyConflict, match="^stale_safety$"):
            repo.issue_assessment(owner, before_withdrawal, AssessmentIssue.model_validate(body),
                                  SafetyDecision.model_validate(response.json()["safety"]))
        with pytest.raises(AssessmentSafetyConflict, match="^stale_safety$"):
            repo.transition_capture(owner, reference, "check")
        with pytest.raises(psycopg.Error) as withdrawn:
            store_capture(writer, refs, refs["attempt_id"])
        assert withdrawn.value.sqlstate == "PT409"
        assert admin.execute("select count(*) from safemove_evidence.squat_analyses where user_id=%s", (owner,)).fetchone() == (0,)

        assert client.post(consent, json=example["consent_request"]).status_code == 204
        new_refs = capture_reference(client.post(issue, json=body).json()["authority"])
        assert new_refs["attempt_id"] != refs["attempt_id"]
        analysis_id = store_capture(writer, new_refs, new_refs["attempt_id"])
        with pytest.raises(AssessmentSafetyConflict, match="^attempt_used$"):
            repo.transition_capture(owner, CaptureReference.model_validate(new_refs), "check")

        evidence_ref = AssessmentReference(session_id=new_refs["session_id"], safety_decision_id=new_refs["safety_decision_id"],
                                           analysis_id=analysis_id, data_mode="synthetic")
        evidence = repo.get_assessment_evidence(owner, evidence_ref)
        assert evidence.analysis.attempt_id == UUID(new_refs["attempt_id"])


@pytest.mark.parametrize(("change", "error"), [
    ("stop", "session_stopped"), ("cancel", "stale_safety"), ("revoke", "stale_safety"),
    ("supersede", "stale_safety"), ("expire", "stale_safety"), ("profile_revision", "stale_safety"),
    ("regrant", "stale_safety"),
])
def test_capture_lifecycle_rejects_stale_references(local_db, local_api, example, change, error):
    _, admin, owner, _ = local_db
    client, repo = local_api
    body = example["issue_request"]
    assert client.post("/api/assessment/consent", json=example["consent_request"]).status_code == 204
    authority = client.post("/api/assessment/issue", json=body).json()["authority"]
    refs = capture_reference(authority)
    reference = CaptureReference.model_validate(refs)
    repo.transition_capture(owner, reference, "check")

    if change in ("stop", "cancel", "revoke"):
        for _ in range(2):
            assert client.post(f"/api/assessment/capture/{change}", json=refs).status_code == 204
    elif change == "supersede":
        body["safety_intake"]["professional_clearance"]["status"] = "cleared"
        updated = client.post("/api/assessment/issue", json=body).json()["authority"]
        assert updated["session_id"] != refs["session_id"]
    elif change == "expire":
        admin.execute("""update safemove_evidence.squat_authorizations
            set created_at=now()-interval '30 minutes',expires_at=now()-interval '15 minutes' where session_id=%s""",
                      (refs["session_id"],))
    elif change == "profile_revision":
        admin.execute("update public.user_profiles set age=age+1 where user_id=%s", (owner,))
    elif change == "regrant":
        assert client.post("/api/assessment/consent", json=example["consent_request"]).status_code == 204

    with pytest.raises(AssessmentSafetyConflict, match=f"^{error}$"):
        repo.transition_capture(owner, reference, "check")


def test_capture_denies_foreign_or_mismatched_references(local_db, local_api, example):
    import psycopg
    from psycopg.types.json import Jsonb

    connect, _, owner, other = local_db
    client, repo = local_api
    body = example["issue_request"]
    assert client.post("/api/assessment/consent", json=example["consent_request"]).status_code == 204
    authority = client.post("/api/assessment/issue", json=body).json()["authority"]
    refs = capture_reference(authority)
    foreign = client.post("/api/assessment/capture/stop", json=refs, headers={"Authorization": "Bearer other"})
    assert (foreign.status_code, foreign.json()["code"]) == (404, "not_found")
    for field, value in {"movement": "lunge", "data_mode": "real", "variant": "loaded", "attempt_id": str(uuid4())}.items():
        assert client.post("/api/assessment/issue", json=body | {field: value}).status_code == 422
    for field, value in {"movement": "lunge", "data_mode": "real", "protocol": "other_v1"}.items():
        assert client.post("/api/assessment/capture/stop", json=refs | {field: value}).status_code == 422

    with connect("service_role") as writer:
        for identity, changed in [(other, refs), (owner, refs | {"movement": "lunge"}),
                                  (owner, refs | {"data_mode": "real"}), (owner, refs | {"protocol": "other_v1"}),
                                  (owner, refs | {"attempt_id": str(uuid4())}),
                                  (owner, refs | {"safety_decision_id": str(uuid4())})]:
            with pytest.raises(psycopg.Error) as rejected:
                writer.execute("select public.safemove_assessment_capture(%s,%s,'check')", (identity, Jsonb(changed)))
            assert rejected.value.sqlstate == "PT404"

    with connect("authenticated", owner) as browser:
        with pytest.raises(psycopg.errors.InsufficientPrivilege):
            browser.execute("select public.safemove_assessment_issuance_snapshot(%s)", (owner,))
        with pytest.raises(psycopg.errors.InsufficientPrivilege):
            browser.execute("select public.safemove_issue_squat_assessment(%s,1,1,'{}','{}')", (owner,))
        with pytest.raises(psycopg.errors.InsufficientPrivilege):
            browser.execute("select public.safemove_assessment_capture(%s,%s,'check')", (owner, Jsonb(refs)))
    repo.transition_capture(owner, CaptureReference.model_validate(refs), "check")


def test_gate_holds_and_revision_compare_and_swap(local_db, local_api, example):
    _, admin, owner, _ = local_db
    client, repo = local_api
    body = example["issue_request"]
    assert client.post("/api/assessment/consent", json=example["consent_request"]).status_code == 204
    baseline = client.post("/api/assessment/issue", json=body).json()
    before_mutation = repo.get_issuance_snapshot(owner)
    admin.execute("update public.user_profiles set age=age+1 where user_id=%s", (owner,))
    decision = SafetyDecision.model_validate(baseline["safety"])
    with pytest.raises(AssessmentSafetyConflict, match="^stale_safety$"):
        repo.issue_assessment(owner, before_mutation, AssessmentIssue.model_validate(body), decision)

    caution = body["safety_intake"] | {"professional_clearance": {
        "status": "cleared_with_restrictions", "restricted_movements": ["running", "jump"],
    }}
    for intake, status, issued in [
        (caution, "caution", True),
        (caution | {"professional_clearance": {"status": "cleared_with_restrictions", "restricted_movements": ["squat"]}},
         "caution", False),
        ({}, "consult", False),
        ({"red_flags": {"chest_pain": True}}, "urgent", False),
    ]:
        result = client.post("/api/assessment/issue", json=body | {"safety_intake": intake})
        assert result.status_code == 200, result.text
        assert result.json()["safety"]["status"] == status
        assert bool(result.json()["authority"]) is issued
        if issued:
            previous = CaptureReference.model_validate(capture_reference(result.json()["authority"]))
            intake["professional_clearance"]["restricted_movements"].reverse()
            retry = client.post("/api/assessment/issue", json=body | {"safety_intake": intake})
            assert retry.json()["authority"] == result.json()["authority"]
        else:
            with pytest.raises(AssessmentSafetyConflict, match="^stale_safety$"):
                repo.transition_capture(owner, previous, "check")


@pytest.mark.parametrize("failure", ["snapshot", "revision_race", "write"])
def test_urgent_response_survives_issuance_failures(local_db, local_api, example, monkeypatch, failure):
    _, admin, owner, _ = local_db
    client, repo = local_api
    body = example["issue_request"]
    assert client.post("/api/assessment/consent", json=example["consent_request"]).status_code == 204
    current = client.post("/api/assessment/issue", json=body).json()["authority"]
    read_snapshot = SupabaseUserIntelligenceRepository.get_issuance_snapshot

    def unavailable(*args, **kwargs):
        raise RepositoryUnavailableError

    def outdated(repository, user_id):
        snapshot = read_snapshot(repository, user_id)
        admin.execute("update public.user_profiles set age=age+1 where user_id=%s", (owner,))
        return snapshot

    if failure == "write":
        monkeypatch.setattr(SupabaseUserIntelligenceRepository, "issue_assessment", unavailable)
    else:
        monkeypatch.setattr(SupabaseUserIntelligenceRepository, "get_issuance_snapshot",
                            unavailable if failure == "snapshot" else outdated)
    response = client.post("/api/assessment/issue", json=body | {"safety_intake": {"red_flags": {"chest_pain": True}}})
    assert response.status_code == 200
    assert response.json()["safety"]["status"] == "urgent"
    assert response.json()["authority"] is None
    if failure != "write":
        with pytest.raises(AssessmentSafetyConflict, match="^stale_safety$"):
            repo.transition_capture(owner, CaptureReference.model_validate(capture_reference(current)), "check")
