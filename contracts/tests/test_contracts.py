"""Exercise the schema, generated bindings, fixtures, and current HTTP boundary."""

from copy import deepcopy
from pathlib import Path
from typing import Any

from fastapi.testclient import TestClient
from jsonschema import Draft202012Validator
from openapi_spec_validator import OpenAPIV31SpecValidator
from pydantic import TypeAdapter, ValidationError
import pytest
import yaml

from app.main import app
from app.schemas import contracts as models
from contracts.generate import BUNDLE, REF_PREFIX, ROOT, fixture_cases, outputs

OPENAPI = ROOT / "contracts/openapi.yaml"
DOCUMENT = yaml.safe_load(OPENAPI.read_text(encoding="utf-8"))
SCHEMA = yaml.safe_load(BUNDLE.read_text(encoding="utf-8"))
OPERATIONS = [
    (path, method, operation)
    for path, methods in DOCUMENT["paths"].items()
    for method, operation in methods.items()
]
CASES = list(fixture_cases())
CASES_BY_NAME = {name: value for name, _, value in CASES}


def validator(model: str) -> Draft202012Validator:
    return Draft202012Validator(
        {"$defs": SCHEMA["$defs"], "$ref": f"{REF_PREFIX}{model}"},
        format_checker=Draft202012Validator.FORMAT_CHECKER,
    )


def model_name(content: dict[str, Any]) -> str:
    uri, separator, pointer = content["application/json"]["schema"]["$ref"].partition("#")
    assert (OPENAPI.parent / uri).resolve() == BUNDLE
    assert separator and pointer.startswith("/$defs/")
    return pointer.removeprefix("/$defs/")


def assert_synthetic(value: Any) -> None:
    if isinstance(value, dict):
        if "data_mode" in value:
            assert value["data_mode"] == "synthetic"
        for nested in value.values():
            assert_synthetic(nested)
    elif isinstance(value, list):
        for item in value:
            assert_synthetic(item)


def test_schema_documents_and_generation():
    Draft202012Validator.check_schema(SCHEMA)
    assert DOCUMENT["openapi"].startswith("3.1.")
    OpenAPIV31SpecValidator(DOCUMENT, base_uri=OPENAPI.as_uri()).validate()
    for path, expected in outputs().items():
        assert path.read_text(encoding="utf-8") == expected, f"Binding drift: {path}"


def test_every_endpoint_has_validated_payload_examples():
    covered = {name for _, name, _ in CASES}
    for _, _, operation in OPERATIONS:
        assert operation["x-status"] in {"planned", "implemented"}
        if operation["x-status"] == "planned":
            assert operation.get("security", DOCUMENT["security"]) == [{"bearerAuth": []}]
            assert {"401", "403", "429", "500", "503"} <= operation["responses"].keys()
        else:
            assert operation["security"] == []
        if "requestBody" in operation:
            assert model_name(operation["requestBody"]["content"]) in covered
        for response in operation["responses"].values():
            if "$ref" in response:
                target = response["$ref"].removeprefix("#/components/responses/")
                response = DOCUMENT["components"]["responses"][target]
            assert model_name(response["content"]) in covered


def test_live_operations_match_fastapi():
    expected = {
        (path, method) for path, method, operation in OPERATIONS
        if operation["x-status"] == "implemented"
    }
    actual = {(path, method) for path, methods in app.openapi()["paths"].items() for method in methods}
    assert actual == expected
    with TestClient(app) as client:
        for path, method, operation in OPERATIONS:
            if (path, method) in expected:
                request_fixture = f"http/{path.rsplit('/', 1)[-1]}_request"
                request = {"json": CASES_BY_NAME[request_fixture]} if "requestBody" in operation else {}
                response = client.request(method, path, **request)
                assert response.status_code == 200
                payload = response.json()
                name = model_name(operation["responses"]["200"]["content"])
                validator(name).validate(payload)
                TypeAdapter(getattr(models, name)).validate_python(payload)
                assert payload == CASES_BY_NAME[f"http/{path.rsplit('/', 1)[-1] or 'root'}"]


@pytest.mark.parametrize("label,model,value", CASES, ids=[label for label, _, _ in CASES])
def test_fixture_matches_both_validators(label, model, value):
    assert_synthetic(value)
    validator(model).validate(value)
    adapter = TypeAdapter(getattr(models, model))
    assert adapter.dump_python(adapter.validate_python(value), mode="json") == value, label


def invalid_model(model, value):
    assert not validator(model).is_valid(value)
    with pytest.raises(ValidationError):
        TypeAdapter(getattr(models, model)).validate_python(value)


@pytest.mark.parametrize(
    ("name", "valid_values", "invalid_values"),
    [
        ("Confidence", [0, 1], [-0.01, 1.01, True, "0.5", float("inf")]),
        ("PainIntensity", [0, 10, 3.0], [-1, 11, 2.5, True, "3"]),
        ("Score", [0, 100], [-1, 101]),
        ("Degrees", [-360, 360], [-361, 361]),
        ("HorizonMilliseconds", [1, 5000], [0, 5001]),
        ("Rotation", [0, 90, 180, 270, 90.0], [45, False, "90"]),
        ("Movement", ["squat", "lunge", "running", "jump", "deadlift"], ["Squat", "row"]),
        ("SafetyStatus", ["eligible", "caution", "consult", "urgent"], ["cleared"]),
        ("UtcTimestamp", ["2026-02-28T00:00:00Z"], ["2026-02-30T00:00:00Z", "2026-02-28T00:00:00+00:00"]),
    ],
)
def test_boundaries_and_enum_consistency(name, valid_values, invalid_values):
    schema = validator(name)
    adapter = TypeAdapter(getattr(models, name))
    for value in valid_values:
        schema.validate(value)
        assert adapter.validate_python(value, strict=True) == value
    for value in invalid_values:
        # Infinity is not a JSON value, so only the Python boundary sees it.
        if value == float("inf"):
            with pytest.raises(ValidationError):
                adapter.validate_python(value, strict=True)
        else:
            assert not schema.is_valid(value)
            with pytest.raises(ValidationError):
                adapter.validate_python(value, strict=True)


@pytest.mark.parametrize("size", [32, 34])
def test_frame_requires_exactly_33_slots(size):
    frame = deepcopy(CASES_BY_NAME["movement/frame"])
    frame["landmarks"] = (frame["landmarks"] * 2)[:size]
    invalid_model("LandmarkFrame", frame)


def test_invalid_landmark_and_explicit_missing_value():
    frame = deepcopy(CASES_BY_NAME["movement/frame"])
    del frame["landmarks"][0]["position"]
    invalid_model("LandmarkFrame", frame)
    frame["landmarks"][0]["position"] = None
    validator("LandmarkFrame").validate(frame)
    models.LandmarkFrame.model_validate(frame)
    frame["landmarks"][0]["visibility"] = 1.01
    invalid_model("LandmarkFrame", frame)
    frame = deepcopy(CASES_BY_NAME["movement/frame"])
    frame["landmarks"][0]["position"]["y"] = "0.25"
    invalid_model("LandmarkFrame", frame)


def test_required_fields_and_unknown_fields():
    request = deepcopy(CASES_BY_NAME["movement/analyze_camera_only"])
    del request["wearable"]
    invalid_model("AnalyzeRequest", request)
    request["wearable"] = None
    request["patient_name"] = "unexpected"
    invalid_model("AnalyzeRequest", request)


def test_abstention_and_prediction_do_not_become_observations():
    result = deepcopy(CASES_BY_NAME["movement/low_confidence"])
    result["score"] = {"value": 80, "confidence": 0.3, "origin": "estimated"}
    invalid_model("AnalysisResponse", result)
    forecast = deepcopy(CASES_BY_NAME["movement/forecast"])
    forecast["points"][0]["joint_angles"][0]["origin"] = "observed"
    invalid_model("ForecastResponse", forecast)


@pytest.mark.parametrize("status", ["consult", "urgent"])
@pytest.mark.parametrize(
    "model,case",
    [
        ("ScreeningResponse", "coaching/adaptive_screening"),
        ("CoachingResponse", "coaching/personalized_recommendations"),
        ("ExplainResponse", "coaching/explanation"),
        ("VoiceResult", "coaching/voice_coaching"),
        ("VoiceResult", "coaching/provider_unavailable"),
    ],
)
def test_safety_hold_cannot_carry_actionable_or_fallback_payload(status, model, case):
    body = {**CASES_BY_NAME[case], "safety": CASES_BY_NAME[f"safety/{status}"]}
    invalid_model(model, body)


def test_safety_decision_consistency():
    consult = deepcopy(CASES_BY_NAME["safety/consult"])
    consult["permitted_movements"] = ["squat"]
    invalid_model("SafetyDecision", consult)
    urgent = deepcopy(CASES_BY_NAME["safety/urgent"])
    urgent["alert"]["severity"] = "caution"
    invalid_model("SafetyDecision", urgent)
    eligible = deepcopy(CASES_BY_NAME["safety/eligible"])
    eligible["critical_information_complete"] = False
    invalid_model("SafetyDecision", eligible)
    blocked = deepcopy(CASES_BY_NAME["coaching/coaching_hold"])
    blocked["recommendations"] = []
    invalid_model("CoachingResponse", blocked)
