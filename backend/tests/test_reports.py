from datetime import UTC, datetime, timedelta
from io import BytesIO
from uuid import UUID

import httpx
import pytest
from fastapi.testclient import TestClient
from pypdf import PdfReader

from app.main import create_app
from app.personalization.data_access import SupabaseAccess
from app.personalization.repository import InMemoryUserIntelligenceRepository
from app.reports import pdf
from scripts.generate_sample_report import generate_sample


OWNER = str(UUID(int=10))
OTHER = str(UUID(int=11))
BASELINE = UUID(int=21)
REASSESSMENT = UUID(int=22)
LATER = UUID(int=23)
URL = f"/api/report/{REASSESSMENT}"
OWNER_HEADERS = {"Authorization": "Bearer owner"}
CONDITIONS = {"protocol": "bodyweight_v1", "camera_view": "side", "scoring_version": "pose_v1"}


def assessment(session_id, days_ago, score=0, *, legacy=False, observations=None):
    return {
        "id": str(session_id), "completed_at": (datetime.now(UTC) - timedelta(days=days_ago)).isoformat(),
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

    def respond(request):
        assert request.method == "GET"
        assert request.headers["apikey"] == "sb_publishable_test"
        token = request.headers["Authorization"].removeprefix("Bearer ")
        if request.url.path == "/auth/v1/user":
            if token == "anonymous":
                return httpx.Response(200, json={"id": OTHER, "is_anonymous": True})
            if token in ("owner", "other"):
                return httpx.Response(200, json={"id": OWNER if token == "owner" else OTHER})
            return httpx.Response(401)

        table = request.url.path.rsplit("/", 1)[1]
        data_calls.append(table)
        assert request.url.params["user_id"] == f"eq.{OWNER if token == 'owner' else OTHER}"
        if token == "other":
            assert table == "assessment_sessions"
            return httpx.Response(200, json=[])
        records = rows[table]
        if records is None:
            return httpx.Response(503)
        return httpx.Response(200, json=records if request.url.params.get("offset", "0") == "0" else [])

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
    assert response.headers["content-disposition"] == f'attachment; filename="safemove-report-{REASSESSMENT}.pdf"'
    assert response.headers["cache-control"] == "private, no-store"
    assert response.headers["x-content-type-options"] == "nosniff"
    assert response.headers["access-control-expose-headers"] == "Content-Disposition"
    assert int(response.headers["content-length"]) == len(response.content)
    assert response.content.startswith(b"%PDF-")
    text = pdf_text(response.content)
    assert str(REASSESSMENT) in text and "Report generated" in text and "UTC" in text
    assert "Track & field <b>club</b>" in text
    assert "Movement score (/100) 61 84 +23 pts" in text
    assert "97.123" not in text
    assert "This report is not a medical diagnosis" in text
    assert "Squat score history (/100)" in text


@pytest.mark.parametrize(("headers", "status"), [
    ({}, 401),
    ({"Authorization": "Bearer invalid"}, 401),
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
    assert calls == (["assessment_sessions"] if status == 404 else [])
    if status == 404:
        assert response.json() == client.get(f"/api/report/{UUID(int=99)}", headers=OWNER_HEADERS).json()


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


def test_data_failure_and_invalid_report_id_have_explicit_responses(api):
    client, rows, _ = api
    assert client.get("/api/report/invalid", headers=OWNER_HEADERS).status_code == 422
    rows["assessment_sessions"] = None
    response = client.get(URL, headers=OWNER_HEADERS)
    assert response.status_code == 503
    assert response.json()["code"] == "data_unavailable"
