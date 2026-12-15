from uuid import UUID

import pytest
from fastapi import Request, Response, WebSocket
from fastapi.testclient import TestClient

from app.main import create_app
from app.personalization.data_access import UserDataAccess, get_user_data_access
from app.personalization.repository import InMemoryUserIntelligenceRepository, RepositoryUnavailableError
from app.personalization.service import RecordNotFoundError
from app.reports.service import ReportGenerationError, ReportService

REPORT_ID = UUID(int=42)
PRIVATE = ["private, no-store"]


@pytest.fixture(params=["", "/pdf"], ids=["legacy", "pdf"])
def report_path(request):
    return f"/api/report/{REPORT_ID}{request.param}"


@pytest.fixture
def app():
    repository = InMemoryUserIntelligenceRepository()
    app = create_app(repository=repository)
    return app


def allow_report_access(app):
    # Supply synthetic access without an external authentication service.
    app.state.supabase = object()
    app.dependency_overrides[get_user_data_access] = lambda: UserDataAccess(UUID(int=1), app.state.repository)


def test_both_report_paths_override_conflicting_headers(app, report_path, monkeypatch):
    allow_report_access(app)
    monkeypatch.setattr(ReportService, "generate", lambda *_args, **_kwargs: b"%PDF-fixture")

    @app.middleware("http")
    async def conflicting_headers(request: Request, call_next):
        response = await call_next(request)
        response.headers["Cache-Control"] = "public, max-age=3600"
        response.headers.append("Cache-Control", "s-maxage=3600")
        return response

    with TestClient(app, root_path="/gateway") as client:
        response = client.get(f"/gateway{report_path}")
        unrelated = client.get("/gateway/health")
    assert response.status_code == 200
    assert response.content == b"%PDF-fixture"
    assert response.headers.get_list("cache-control") == PRIVATE
    assert unrelated.status_code == 200
    assert unrelated.headers.get_list("cache-control") == ["public, max-age=3600", "s-maxage=3600"]


def test_both_report_paths_protect_auth_and_validation_errors(app, report_path):
    with TestClient(app) as client:
        denied = client.get(report_path)
        invalid = client.get(report_path.replace(str(REPORT_ID), "invalid"))
    assert denied.status_code == 401
    assert denied.headers["www-authenticate"] == "Bearer"
    assert denied.headers.get_list("cache-control") == PRIVATE
    assert invalid.status_code == 422
    assert invalid.json()["code"] == "validation_error"
    assert invalid.headers.get_list("cache-control") == PRIVATE


@pytest.mark.parametrize(("error", "status", "code"), [
    (RecordNotFoundError("Report not found."), 404, "not_found"),
    (RepositoryUnavailableError(), 503, "data_unavailable"),
    (ReportGenerationError(), 500, "report_generation_failed"),
    (RuntimeError("Unexpected private details"), 500, None),
])
def test_both_report_paths_protect_failure_responses(app, report_path, monkeypatch, error, status, code):
    allow_report_access(app)

    def fail(*_args, **_kwargs):
        raise error

    monkeypatch.setattr(ReportService, "generate", fail)
    with TestClient(app, raise_server_exceptions=False) as client:
        response = client.get(report_path)
    assert response.status_code == status
    assert response.headers.get_list("cache-control") == PRIVATE
    assert "content-disposition" not in response.headers
    assert b"%PDF" not in response.content
    if code is None:
        assert response.text == "Internal Server Error"
    else:
        assert response.json()["code"] == code


def test_unexpected_error_outside_route_still_has_report_policy(app, report_path):
    @app.middleware("http")
    async def fail_before_routing(_request, _call_next):
        raise RuntimeError("Unexpected failure before routing")

    with TestClient(app, raise_server_exceptions=False) as client:
        report = client.get(report_path)
        unrelated = client.get("/health")
    assert report.status_code == unrelated.status_code == 500
    assert report.content == unrelated.content == b"Internal Server Error"
    assert report.headers.get_list("cache-control") == PRIVATE
    assert "cache-control" not in unrelated.headers


def test_custom_server_error_keeps_body_and_replaces_cache_policy(app, report_path):
    @app.exception_handler(500)
    async def handle_unexpected(_request, _error):
        return Response("Custom failure", status_code=500, headers={"Cache-Control": "public"})

    @app.middleware("http")
    async def fail_before_routing(_request, _call_next):
        raise RuntimeError("Unexpected failure before routing")

    with TestClient(app, raise_server_exceptions=False) as client:
        response = client.get(report_path)
    assert response.status_code == 500
    assert response.text == "Custom failure"
    assert response.headers.get_list("cache-control") == PRIVATE


def test_report_cache_policy_leaves_lifespan_websocket_and_non_get_alone(app):
    events = []
    path = f"/api/report/{REPORT_ID}/pdf"

    @app.on_event("startup")
    async def startup():
        events.append("startup")

    @app.on_event("shutdown")
    async def shutdown():
        events.append("shutdown")

    @app.websocket(path)
    async def socket(websocket: WebSocket):
        await websocket.accept(headers=[(b"cache-control", b"no-cache")])
        await websocket.send_text("websocket")

    @app.post(path)
    async def non_get():
        return Response("POST", headers={"Cache-Control": "no-cache"})

    with TestClient(app) as client:
        assert events == ["startup"]
        with client.websocket_connect(path) as channel:
            assert channel.receive_text() == "websocket"
            assert (b"cache-control", b"no-cache") in channel.extra_headers
        response = client.post(path)
        assert response.content == b"POST"
        assert response.headers.get_list("cache-control") == ["no-cache"]
    assert events == ["startup", "shutdown"]
