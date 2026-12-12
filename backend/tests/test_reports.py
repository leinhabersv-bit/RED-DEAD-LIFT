from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, datetime, timedelta
from io import BytesIO
from threading import Barrier, Event
from uuid import UUID

import httpx
import pytest
from fastapi.testclient import TestClient
from pypdf import PdfReader

from app.main import create_app
from app.personalization.data_access import SupabaseAccess
from app.personalization.repository import InMemoryUserIntelligenceRepository
from app.reports import pdf
from app.reports.service import ALERT_LIMIT, ASSESSMENT_LIMIT, INJURY_LIMIT, SYMPTOM_LIMIT
from scripts.generate_sample_report import generate_sample


OWNER = str(UUID(int=10))
OTHER = str(UUID(int=11))
BASELINE = UUID(int=21)
REASSESSMENT = UUID(int=22)
LATER = UUID(int=23)
REPORT = UUID(int=1022)
URL = f"/api/report/{REPORT}/pdf"
OWNER_HEADERS = {"Authorization": "Bearer owner"}
CONDITIONS = {"protocol": "bodyweight_v1", "camera_view": "side", "scoring_version": "pose_v1"}


def assessment(session_id, days_ago, score=0, *, legacy=False, observations=None):
    return {
        "id": str(session_id), "report_id": str(UUID(int=session_id.int + 1000)),
        "completed_at": (datetime.now(UTC) - timedelta(days=days_ago)).isoformat(),
        "safety_status": "eligible", "safety_reason_codes": [], "allowed_movements": ["squat"],
        "completion_fingerprint": None if legacy else "synthetic",
        "movement_results": [{
            "movement": "squat", "score": score,
            "observations": {"conditions": CONDITIONS, "confidence": 0.9, **(observations or {})},
        }],
    }


@pytest.fixture
def api():
    profile = {
        "id": str(UUID(int=31)), "classification": "athlete", "age": 31,
        "activity_level": "high", "primary_sport": "Track & field <b>club</b>",
        "training_experience": "intermediate", "training_days_per_week": 4, "fitness_goals": [],
    }
    rows = {
        "assessment_sessions": [
            assessment(BASELINE, 10, 61),
            assessment(REASSESSMENT, 5, 84),
            assessment(LATER, 1, 97.123),
        ],
        "user_profiles": [profile],
        "injury_history": [],
        "pain_logs": [],
        "safety_alerts": [],
    }
    data_calls = []
    other_assessment = assessment(UUID(int=51), 2)

    def respond(request):
        assert request.method == "GET"
        assert request.headers["apikey"] == "sb_publishable_test"
        token = request.headers["Authorization"].removeprefix("Bearer ")
        if request.url.path == "/auth/v1/user":
            if token == "anonymous":
                return httpx.Response(200, json={"id": OTHER, "is_anonymous": True})
            if token in ("owner", "other"):
                return httpx.Response(200, json={"id": OWNER if token == "owner" else OTHER})
            if token == "expired":
                return httpx.Response(401, json={"code": "bad_jwt", "message": "JWT expired"})
            return httpx.Response(401)

        table = request.url.path.rsplit("/", 1)[1]
        params = request.url.params
        data_calls.append((table, params))
        assert params["user_id"] == f"eq.{OWNER if token == 'owner' else OTHER}"
        records = rows[table] if token == "owner" else [other_assessment] if table == "assessment_sessions" else []
        if records is None:
            return httpx.Response(503)
        assert "limit" in params
        if table == "assessment_sessions":
            records = [row for row in records if row["completed_at"]]
            if "or" in params:
                before, tied = params["or"][1:-1].split(",and(")
                same, lower_id = tied[:-1].split(",")
                assert before.removeprefix("completed_at.lt.") == same.removeprefix("completed_at.eq.")
                cutoff = datetime.fromisoformat(before.removeprefix("completed_at.lt."))
                key = (cutoff, lower_id.removeprefix("id.lt."))
                assert params["completed_at"] == f"lte.{cutoff.isoformat()}"
                assert params["order"] == "completed_at.desc,id.desc"
                records = sorted(
                    (row for row in records if (datetime.fromisoformat(row["completed_at"]), row["id"]) < key),
                    key=lambda row: (row["completed_at"], row["id"]), reverse=True,
                )
            else:
                assert params["completed_at"] == "not.is.null" and params["limit"] == "1"
                field = "report_id" if "report_id" in params else "id"
                records = [row for row in records if f"eq.{row[field]}" == params[field]]
        if table == "pain_logs":
            assert params["order"] == "recorded_at.desc,id.asc"
            lower, upper = params["and"][1:-1].split(",")
            since = datetime.fromisoformat(lower.removeprefix("recorded_at.gte."))
            through = datetime.fromisoformat(upper.removeprefix("recorded_at.lte."))
            records = sorted(
                (row for row in records if since <= datetime.fromisoformat(row["recorded_at"]) <= through),
                key=lambda row: (-datetime.fromisoformat(row["recorded_at"]).timestamp(), row["id"]),
            )
        if table == "injury_history":
            assert params["order"] == "injury_date.desc,id.desc"
            records = sorted(records, key=lambda row: (row["injury_date"], row["id"]), reverse=True)
        if table == "safety_alerts":
            assert params["order"] == "safety_status.desc,created_at.desc,id.desc"
            assert params["acknowledged_at"] == "is.null"
            through = datetime.fromisoformat(params["created_at"].removeprefix("lte."))
            records = sorted(
                (row for row in records if row["acknowledged_at"] is None and datetime.fromisoformat(row["created_at"]) <= through),
                key=lambda row: (("caution", "consult", "urgent").index(row["severity"]), row["created_at"], row["id"]),
                reverse=True,
            )
        offset = int(params.get("offset", "0"))
        # Simulate a PostgREST deployment with a page cap smaller than the report budget.
        size = min(17, int(params["limit"]))
        return httpx.Response(200, json=records[offset:offset + size])

    app = create_app(supabase=SupabaseAccess(
        "https://example.supabase.co", "sb_publishable_test", transport=httpx.MockTransport(respond),
    ))
    with TestClient(app) as client:
        yield client, rows, data_calls


def pdf_text(content: bytes) -> str:
    return " ".join(" ".join(page.extract_text().split()) for page in PdfReader(BytesIO(content)).pages)


def test_download_uses_owned_assessment_and_returns_a_valid_private_attachment(api):
    client, _, _ = api
    response = client.get(URL, headers={**OWNER_HEADERS, "Origin": "http://localhost:5173"})
    assert response.status_code == 200
    assert response.headers["content-type"] == "application/pdf"
    assert response.headers["content-disposition"] == f'attachment; filename="safemove-report-{REPORT}.pdf"'
    assert response.headers["cache-control"] == "private, no-store"
    assert response.headers["x-content-type-options"] == "nosniff"
    assert response.headers["access-control-expose-headers"] == "Content-Disposition"
    assert int(response.headers["content-length"]) == len(response.content)
    assert response.content.startswith(b"%PDF-")
    text = pdf_text(response.content)
    assert str(REASSESSMENT) in text and str(REPORT) in text and "Report generated" in text and "UTC" in text
    assert "Track & field <b>club</b>" in text
    assert "Movement score (/100) 61 84 +23 pts" in text
    assert "97.123" not in text
    assert "This report is not a medical diagnosis" in text
    assert "Squat score history (/100)" in text
    assert "Assessment-time movement observations" in text
    assert "Records at download" in text
    assert "Self-reported symptoms at download" in text
    assert "Joint measurements from pose analysis are estimates" in text


def test_report_and_session_ids_have_separate_routes(api):
    client, _, _ = api
    legacy = client.get(f"/api/report/{REASSESSMENT}", headers=OWNER_HEADERS)
    assert legacy.status_code == 200
    assert legacy.headers["content-disposition"] == f'attachment; filename="safemove-report-{REASSESSMENT}.pdf"'
    assert str(REPORT) in pdf_text(legacy.content)
    assert client.get(f"/api/report/{REASSESSMENT}/pdf", headers=OWNER_HEADERS).status_code == 404
    assert client.get(f"/api/report/{REPORT}", headers=OWNER_HEADERS).status_code == 404


def test_incomplete_assessment_is_unavailable(api):
    client, rows, calls = api
    rows["assessment_sessions"][1]["completed_at"] = None
    response = client.get(URL, headers=OWNER_HEADERS)
    assert response.status_code == 404
    assert response.json() == {"code": "not_found", "message": "Report not found."}
    assert [table for table, _ in calls] == ["assessment_sessions"]


@pytest.mark.parametrize(("headers", "status"), [
    ({}, 401),
    ({"Authorization": "Bearer invalid"}, 401),
    ({"Authorization": "Bearer expired"}, 401),
    ({"Authorization": "Bearer anonymous"}, 403),
    ({"Authorization": "Bearer other"}, 404),
])
def test_unauthorized_report_downloads_do_not_expose_data(api, headers, status):
    client, _, calls = api
    response = client.get(URL, headers=headers)
    assert response.status_code == status
    assert response.headers["cache-control"] == "private, no-store"
    assert response.headers["content-type"] == "application/json"
    assert str(REASSESSMENT) not in response.text
    assert [table for table, _ in calls] == (["assessment_sessions"] if status == 404 else [])
    if status == 404:
        assert response.json() == client.get(f"/api/report/{UUID(int=99)}/pdf", headers=OWNER_HEADERS).json()
        assert client.get(f"/api/report/{UUID(int=1051)}/pdf", headers=headers).status_code == 200
    if status == 401:
        assert response.headers["www-authenticate"] == "Bearer"


def test_demo_identity_cannot_download_reports():
    with TestClient(create_app(InMemoryUserIntelligenceRepository())) as client:
        response = client.get(URL)
        assert response.status_code == 401
        assert response.headers["www-authenticate"] == "Bearer"


def test_missing_data_and_legacy_assessment_remain_readable(api):
    client, rows, _ = api
    rows["assessment_sessions"] = [assessment(REASSESSMENT, 1, None, legacy=True)]
    rows["user_profiles"] = []
    response = client.get(URL, headers=OWNER_HEADERS)
    assert response.status_code == 200
    text = pdf_text(response.content)
    assert "No activity profile was recorded" in text
    assert "No injury history was recorded" in text
    assert "No symptoms were reported in this period" in text
    assert "No earlier eligible baseline" in text
    assert "Selected session confidence Not recorded" in text
    assert "Protocol, camera view, and scoring version were not recorded" in text
    assert "There are no comparable scores to chart" in text
    rows["assessment_sessions"][0]["movement_results"] = []
    assert "No movement observations were recorded" in pdf_text(client.get(URL, headers=OWNER_HEADERS).content)


def test_incompatible_measurements_hide_the_delta(api):
    client, rows, _ = api
    rows["assessment_sessions"][1] = assessment(
        REASSESSMENT, 5, 84, observations={"conditions": {**CONDITIONS, "camera_view": "front"}},
    )
    text = pdf_text(client.get(URL, headers=OWNER_HEADERS).content)
    assert "Comparison status. Incompatible" in text
    assert "Camera views differ" in text
    assert "Movement score (/100) 61 84 Unavailable" in text


def test_abstention_keeps_provenance_and_current_records_are_read_again(api):
    client, rows, _ = api
    selected = rows["assessment_sessions"][1]
    selected.update(observation_status="abstained", analysis_id=str(UUID(int=211)))
    result, = selected["movement_results"]
    result["score"] = None
    result["observations"] = {
        "data_mode": "synthetic", "confidence": 0.61, "abstention_reason": "insufficient_landmarks",
        "measured_at": selected["completed_at"],
    }
    text = pdf_text(client.get(URL, headers=OWNER_HEADERS).content)
    assert "Synthetic sample" in text and "Data mode Synthetic" in text
    assert f"Analysis reference {UUID(int=211)}" in text
    assert "Measurements withheld. Insufficient landmarks." in text
    assert "Movement score (/100) 61 Not recorded Unavailable" in text
    rows["user_profiles"][0]["primary_sport"] = "Newly updated synthetic sport"
    text = pdf_text(client.get(URL, headers=OWNER_HEADERS).content)
    assert "Newly updated synthetic sport" in text
    assert "Track & field" not in text
    assert "Measurements withheld. Insufficient landmarks." in text


def test_report_paginates_long_tables_and_repeats_headers(api):
    client, rows, _ = api
    rows["assessment_sessions"][1]["movement_results"][0]["observations"]["joint_metrics"] = [
        {"name": f"measurement_{i:02}", "side": "left", "unit": "degrees", "value": i}
        for i in range(50)
    ]
    response = client.get(URL, headers=OWNER_HEADERS)
    pages = PdfReader(BytesIO(response.content)).pages
    assert len(pages) >= 3
    texts = [page.extract_text() for page in pages]
    for page_number, text in enumerate(texts, 1):
        assert f"Page {page_number}\n" in text
        assert "SafeMove" in text
    assert sum("Joint measurement Baseline Selected session Change" in " ".join(text.split()) for text in texts) >= 2
    assert "Measurement 00" in "".join(texts) and "Measurement 49" in "".join(texts)


def symptom(index, recorded_at, note):
    return {
        "id": str(UUID(int=5000 + index)), "recorded_at": recorded_at.isoformat(),
        "region": "knee", "side": "left", "intensity": 1, "pain_type": "aching",
        "duration_minutes": 10, "onset": "gradual", "progression": "unchanged",
        "activity_related_symptoms": {"timing": "after_activity", "symptoms": note},
        "red_flags": {
            "chest_pain": False, "difficulty_breathing": False, "fainting_or_loss_of_consciousness": False,
            "new_numbness_or_weakness": False, "unable_to_bear_weight": False,
        },
    }


def test_long_histories_have_bounded_owner_queries_and_visible_limits(api):
    client, rows, calls = api
    selected = rows["assessment_sessions"][1]
    anchor = datetime.fromisoformat(selected["completed_at"])
    later_with_same_completion = assessment(UUID(int=2222), 5, 99.99)
    later_with_same_completion["completed_at"] = selected["completed_at"]
    rows["assessment_sessions"].extend([
        later_with_same_completion,
        *(assessment(UUID(int=2300 + i), 1, 99.99) for i in range(75)),
        *(assessment(UUID(int=2500 + i), 6 + i, 44) for i in range(75)),
    ])
    recent = datetime.now(UTC) - timedelta(hours=1)
    rows["pain_logs"] = [
        *(symptom(i, recent - timedelta(minutes=i), f"Synthetic symptom {i:02}") for i in range(75)),
        symptom(99, recent - timedelta(days=31), "Outside the symptom window"),
    ]
    rows["injury_history"] = [{
        "id": str(UUID(int=5200 + i)), "region": "ankle", "side": "right", "injury_type": f"Synthetic injury {i:02}",
        "injury_date": (anchor.date() - timedelta(days=i)).isoformat(), "recovery_status": "recovered",
        "professional_clearance_status": "cleared",
    } for i in range(75)]
    rows["safety_alerts"] = [{
        "id": str(UUID(int=5400 + i)), "source": "injury", "severity": "caution", "reason_codes": ["synthetic"],
        "created_at": (recent - timedelta(minutes=i)).isoformat(), "acknowledged_at": None,
        "recommended_next_action": f"Synthetic action {i:02}",
    } for i in range(75)]
    rows["safety_alerts"].append({
        **rows["safety_alerts"][-1], "id": str(UUID(int=5500)), "severity": "urgent",
        "recommended_next_action": "Older urgent action",
    })
    response = client.get(URL, headers=OWNER_HEADERS)
    assert response.status_code == 200
    text = pdf_text(response.content)
    for expected in (
        "Showing the latest 40 completed assessments", "Movement score (/100) 44 84 +40 pts",
        "Showing the latest 60 symptom reports", "The trend is unavailable", "Synthetic symptom 59",
        "Showing the 20 most recent injury records", "Synthetic injury 19", "Additional records may affect",
        "Older urgent action", "Synthetic action 23",
    ):
        assert expected in text
    for excluded in ("99.99", "Synthetic symptom 60", "Outside the symptom window", "Synthetic injury 20", "Synthetic action 24"):
        assert excluded not in text
    for name, budget in (
        ("assessment_sessions", ASSESSMENT_LIMIT), ("injury_history", INJURY_LIMIT + 1),
        ("pain_logs", SYMPTOM_LIMIT + 1), ("safety_alerts", ALERT_LIMIT + 1),
    ):
        requests = [params for table, params in calls if table == name and "offset" in params]
        assert [int(params["offset"]) for params in requests] == list(range(0, budget, 17))
        assert all(int(params["offset"]) + int(params["limit"]) == budget for params in requests)
    assert 3 <= len(PdfReader(BytesIO(response.content)).pages) <= pdf.MAX_PAGES


def test_urgent_screening_keeps_its_follow_up_without_a_stored_alert(api):
    client, rows, _ = api
    rows["assessment_sessions"][1].update(
        safety_status="urgent", safety_reason_codes=["red_flag_unable_to_bear_weight"], allowed_movements=[],
    )
    text = pdf_text(client.get(URL, headers=OWNER_HEADERS).content)
    assert "Screening status at this assessment was urgent" in text
    assert "Stop activity and seek urgent medical care now." in text


def test_synthetic_sample_contains_both_progress_and_safety_information():
    text = pdf_text(generate_sample())
    for expected in (
        "Synthetic sample", "Recreational running", "Ankle sprain", "Movement score (/100) 62 91 +29 pts",
        "Knee flexion", "Squat score history (/100)", "Symptom intensity over time", "Left knee (/10) | Worsening",
        "Reported symptoms worsening", "Pause the affected activity",
    ):
        assert expected in text


def test_render_failure_closes_temporary_buffer_and_returns_generic_error(api, monkeypatch, caplog):
    client, _, _ = api
    buffer = None

    def fail_render(document, *args, **kwargs):
        nonlocal buffer
        buffer = document.filename
        buffer.write(b"incomplete PDF")
        raise RuntimeError("Private report content")

    monkeypatch.setattr(pdf.SimpleDocTemplate, "build", fail_render)
    response = client.get(URL, headers=OWNER_HEADERS)
    assert response.status_code == 500
    assert response.json()["code"] == "report_generation_failed"
    assert response.headers["cache-control"] == "private, no-store"
    assert "Private report content" not in response.text + caplog.text
    assert buffer is not None and buffer.closed
    monkeypatch.undo()
    assert client.get(URL, headers=OWNER_HEADERS).status_code == 200


@pytest.mark.parametrize("limit", ["MAX_PAGES", "MAX_BYTES"])
def test_renderer_limits_return_no_partial_pdf(api, monkeypatch, limit):
    client, _, _ = api
    monkeypatch.setattr(pdf, limit, 1)
    response = client.get(URL, headers=OWNER_HEADERS)
    assert response.status_code == 500
    assert response.json()["code"] == "report_generation_failed"
    assert response.headers["cache-control"] == "private, no-store"
    assert "content-disposition" not in response.headers


def test_busy_returns_retry_after_and_releases_capacity(api, monkeypatch):
    client, _, _ = api
    rendering = Barrier(3, timeout=10)
    release = Event()
    render_pdf = pdf.render_pdf

    def blocking_render(data):
        rendering.wait()
        if not release.wait(timeout=10):
            raise RuntimeError("Test confirmation did not arrive.")
        return render_pdf(data)

    with ThreadPoolExecutor(max_workers=2) as pool:
        with monkeypatch.context() as patch:
            patch.setattr("app.reports.service.render_pdf", blocking_render)
            jobs = [pool.submit(client.get, URL, headers=OWNER_HEADERS) for _ in range(2)]
            try:
                rendering.wait()
                result = client.get(URL, headers=OWNER_HEADERS)
                assert result.status_code == 503 and result.json()["code"] == "report_busy"
                assert result.headers["retry-after"] == "2"
                assert result.headers["cache-control"] == "private, no-store"
            finally:
                release.set()
            assert all(job.result(timeout=10).status_code == 200 for job in jobs)
    assert client.get(URL, headers=OWNER_HEADERS).status_code == 200


def test_data_failure_and_invalid_report_id_have_explicit_responses(api):
    client, rows, _ = api
    response = client.get("/api/report/invalid/pdf", headers=OWNER_HEADERS)
    assert response.status_code == 422
    assert response.headers["cache-control"] == "private, no-store"
    rows["assessment_sessions"] = None
    response = client.get(URL, headers=OWNER_HEADERS)
    assert response.status_code == 503
    assert response.json()["code"] == "data_unavailable"
    assert response.headers["cache-control"] == "private, no-store"
