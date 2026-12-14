"""Independent routing examples and mock boundary checks."""

from fastapi import Depends, FastAPI
from fastapi.testclient import TestClient
from jsonschema import Draft202012Validator
import pytest
import yaml

from backend.app.main import app as production_app
from backend.app.schemas.contracts import AnalyzeRequest, AnalysisResponse
from backend.mock_api.fixtures import load_fixture
from backend.mock_api.providers import CoachingFixtures, FixtureStore, VoiceFixtures
from backend.mock_api.scenarios import SCENARIOS
from backend.mock_api.server import MOCK_TIMEOUT_SECONDS, create_app
from contracts.generate import BUNDLE, OPENAPI, REF_PREFIX

SPEC = yaml.safe_load(OPENAPI.read_text(encoding="utf-8"))
SCHEMAS = yaml.safe_load(BUNDLE.read_text(encoding="utf-8"))["$defs"]
ROUTES = [(method, path, op) for path, methods in SPEC["paths"].items() for method, op in methods.items()]
REQUESTS = {
    "putProfile": "profiles/athlete_update",
    "measureReplay": "http/measure_request",
    "measureSquatReplay": "http/squat_request",
    "reviewReplay": "http/review_request",
    "recordInjury": "profiles/injury_request",
    "recordPain": "profiles/current_pain_request",
    "checkSafety": "safety/check_request",
    "generateScreening": "coaching/screening_request",
    "analyzeMovement": "movement/analyze_camera_only",
    "predictMovement": "movement/predict_request",
    "getRecommendations": "coaching/personalized_request",
    "explainCoaching": "coaching/explain_request",
    "recommendCoaching": "coaching/personalized_request",
    "speak": "coaching/speak_request",
    "chat": "coaching/chat_request",
}


def headers(scenario="healthy-athlete"):
    return {"Authorization": "Bearer mock-user", "X-SafeMove-Mock-Scenario": scenario}


def assert_schema(payload, name):
    Draft202012Validator(
        {"$defs": SCHEMAS, "$ref": f"{REF_PREFIX}{name}"},
        format_checker=Draft202012Validator.FORMAT_CHECKER,
    ).validate(payload)


@pytest.fixture
def mock(monkeypatch):
    monkeypatch.setenv("SAFEMOVE_ENV", "development")
    monkeypatch.setenv("SAFEMOVE_ENABLE_MOCK", "1")
    with TestClient(create_app(), base_url="http://127.0.0.1") as client:
        yield client


@pytest.mark.parametrize("method,path,op", ROUTES, ids=[item[2]["operationId"] for item in ROUTES])
def test_mock_routes_follow_contract(mock, method, path, op):
    name = op["operationId"]
    url = path.replace("{id}", load_fixture("coaching/report")["id"])
    body = load_fixture(REQUESTS[name]) if name in REQUESTS else None
    response = mock.request(method, url, headers=headers(), json=body)
    assert response.headers["X-SafeMove-Mode"] == "mock"
    assert response.headers["Cache-Control"] == "no-store"
    success, = [(key, value) for key, value in op["responses"].items() if key.startswith("2")]
    status, specification = success
    assert response.status_code == int(status), response.text
    assert_schema(response.json(), specification["content"]["application/json"]["schema"]["$ref"].split("/")[-1])
    if "data_mode" in response.json():
        assert response.json()["data_mode"] == "synthetic"


@pytest.mark.parametrize("name", SCENARIOS)
def test_all_scenarios_are_repeatable(mock, name):
    scenario = SCENARIOS[name]
    if scenario.fault:
        if scenario.fault == "timeout":
            return  # Covered by the explicit delay test.
        expected = {"invalid": 422, "unauthorized": 401, "server_error": 500}[scenario.fault]
        response = mock.get("/api/profile", headers=headers(name))
        assert response.status_code == expected
        assert_schema(response.json(), "ApiError")
        return

    profile = mock.get("/api/profile", headers=headers(name)).json()
    assert profile == mock.get("/api/profile", headers=headers(name)).json()
    assert profile == load_fixture(scenario.profile)
    assert bool(mock.get("/api/injury-history", headers=headers(name)).json()["items"]) == scenario.injury
    progress = mock.get("/api/progress", headers=headers(name)).json()["items"][0]
    assert progress["safety_status"] == scenario.safety
    assert progress["movement"] == scenario.movement
    assert bool(progress["recovery"]["wearable"]) == scenario.wearable
    pain = mock.get("/api/pain", headers=headers(name)).json()["items"]
    if scenario.pain:
        assert pain[0]["pain"]["persistent"]
        assert pain[0]["pain"]["trend"] == ("unchanged" if scenario.pain == "persistent" else "worsening")
    else:
        assert not pain
    result = mock.post("/api/movement/analyze", headers=headers(name),
                       json=load_fixture("movement/analyze_camera_only", movement=scenario.movement)).json()
    assert_schema(result, "AnalysisResponse")
    expected = "abstained" if scenario.abstain or scenario.safety in {"consult", "urgent"} else "measured"
    assert result["outcome"] == expected
    assert result["movement"] == scenario.movement
    forecast = mock.post("/api/movement/predict", headers=headers(name),
                         json=load_fixture("movement/predict_request", movement=scenario.movement)).json()
    assert_schema(forecast, "ForecastResponse")
    if scenario.forecast:
        assert forecast["deterioration"]["origin"] == "predicted"


@pytest.mark.parametrize("scenario", ["consult", "urgent", "urgent-provider-unavailable"])
@pytest.mark.parametrize("route", [
    "/api/screening/generate", "/api/recommendations", "/api/coach/recommend",
    "/api/coach/explain", "/api/voice/speak", "/api/voice/chat",
])
def test_safety_hold_wins_over_providers_and_caller_ids(mock, scenario, route):
    operation = SPEC["paths"][route]["post"]["operationId"]
    body = load_fixture(REQUESTS[operation], safety_decision_id=load_fixture("safety/eligible")["id"])
    response = mock.post(route, headers=headers(scenario), json=body)
    assert response.status_code == 200
    result = response.json()
    assert result.get("outcome", result.get("status")) == "blocked"
    assert result["safety"]["permitted_movements"] == []
    assert not {"recommendations", "steps", "audio", "plan"} & result.keys()


def test_response_overlays_keep_restrictions_and_fallbacks(mock):
    check = mock.post("/api/safety/check", headers=headers(), json=load_fixture(
        "safety/check_request", critical_information_complete=False,
    )).json()
    assert check["status"] == "consult"
    held = mock.post("/api/voice/speak", headers=headers(), json=load_fixture(
        "coaching/speak_request", safety_decision_id=check["id"],
    )).json()
    assert held["outcome"] == "blocked"
    denied = mock.post("/api/screening/generate", headers=headers("caution"), json=load_fixture(
        "coaching/screening_request", movements=["deadlift"],
    ))
    assert denied.status_code == 409
    assert_schema(denied.json(), "ApiError")
    missing = mock.post("/api/voice/chat", headers=headers("provider-unavailable"),
                        json=load_fixture("coaching/chat_request")).json()
    assert missing["outcome"] == "fallback" and missing["provenance"]["source"] == "deterministic_fallback"
    assert "audio" not in missing
    available = mock.post("/api/voice/chat", headers=headers(),
                          json=load_fixture("coaching/chat_request")).json()
    assert available["outcome"] == "available" and available["audio"] is None


def test_timeout_scenario_calls_delay_without_waiting(mock, monkeypatch):
    calls = []

    async def sleep(seconds):
        calls.append(seconds)

    monkeypatch.setattr("backend.mock_api.server.asyncio.sleep", sleep)
    response = mock.get("/api/profile", headers=headers("network-timeout"))
    assert response.status_code == 200
    assert calls == [MOCK_TIMEOUT_SECONDS]


def test_auth_input_and_cors(mock):
    unauthorized = mock.get("/api/profile", headers={"Authorization": "Bearer invalid"})
    assert unauthorized.status_code == 401
    assert unauthorized.headers["WWW-Authenticate"] == "Bearer"
    assert_schema(unauthorized.json(), "ApiError")
    assert mock.get("/health").status_code == 200
    assert mock.get("/api/report/not-a-uuid", headers=headers()).status_code == 422
    assert mock.get("/api/progress?limit=0", headers=headers()).status_code == 422
    assert mock.post("/api/pain", headers=headers(), json={}).status_code == 422
    real = load_fixture("profiles/current_pain_request")
    real["data_mode"] = "real"
    assert mock.post("/api/pain", headers=headers(), json=real).status_code == 422
    assert mock.get("/api/profile", headers=headers("unknown")).status_code == 400
    assert mock.get("/health", headers={"Host": "external.invalid"}).status_code == 400
    for origin, expected in [("http://127.0.0.1:5173", 200), ("https://external.invalid", 400)]:
        result = mock.options("/api/profile", headers={
            "Origin": origin, "Access-Control-Request-Method": "GET",
            "Access-Control-Request-Headers": "Authorization, X-SafeMove-Mock-Scenario",
        })
        assert result.status_code == expected


@pytest.mark.parametrize("environment,enabled", [("production", "1"), ("development", "0"), ("", "1")])
def test_server_needs_development_opt_in(monkeypatch, environment, enabled):
    monkeypatch.setenv("SAFEMOVE_ENV", environment)
    monkeypatch.setenv("SAFEMOVE_ENABLE_MOCK", enabled)
    with pytest.raises(RuntimeError, match="Mock server requires"):
        create_app()
    assert "/api/profile" not in production_app.openapi()["paths"]


def test_examples_for_isolated_feature_routers():
    isolated = FastAPI()

    @isolated.post("/isolated-analysis", response_model=AnalysisResponse)
    def example_analysis(request: AnalyzeRequest):
        return load_fixture("movement/low_confidence", session_id=request.session_id, movement=request.movement)

    def get_coaching() -> CoachingFixtures:
        return CoachingFixtures()

    @isolated.get("/isolated-coaching")
    def example_coaching(provider: CoachingFixtures = Depends(get_coaching)):
        return provider.respond(load_fixture("safety/caution"), unavailable=True)

    isolated.dependency_overrides[get_coaching] = CoachingFixtures
    with TestClient(isolated) as client:
        request = load_fixture("movement/analyze_camera_only")
        analysis = client.post("/isolated-analysis", json=request)
        assert analysis.status_code == 200
        assert_schema(analysis.json(), "AnalysisResponse")
        assert analysis.json()["outcome"] == "abstained"
        fallback = client.get("/isolated-coaching")
        assert fallback.status_code == 200
        assert_schema(fallback.json(), "CoachingResponse")
        assert fallback.json()["outcome"] == "fallback"
    assert FixtureStore(SCENARIOS["synthetic-wearable"]).wearable() is not None
    assert VoiceFixtures().respond(load_fixture("safety/urgent"), True, {}, speak=True)["outcome"] == "blocked"
