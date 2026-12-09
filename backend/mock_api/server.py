"""Separate development server. The production FastAPI app never imports it."""

import asyncio
from dataclasses import dataclass
import logging
import os
from uuid import UUID

from fastapi import FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
from pydantic import ValidationError
from starlette.middleware.trustedhost import TrustedHostMiddleware
from starlette.responses import JSONResponse
import yaml

from contracts.generate import OPENAPI
from .fixtures import adapter, build_response, check_synthetic
from .responses import MockConflict, Responses
from .scenarios import SCENARIOS

MOCK_TOKEN = "mock-user"
SCENARIO_HEADER = "X-SafeMove-Mock-Scenario"
MODE_HEADER = "X-SafeMove-Mode"
MOCK_TIMEOUT_SECONDS = 5
MAX_BODY_BYTES = 2 * 1024 * 1024
LOG = logging.getLogger(__name__)
ERRORS = {
    400: ("invalid_request", "Unknown mock scenario."),
    401: ("unauthenticated", "Use the synthetic mock-user bearer token."),
    409: ("conflict", "The selected scenario restricts this operation."),
    413: ("payload_too_large", "Synthetic movement payload exceeded the mock size limit."),
    422: ("validation_failed", "Invalid synthetic request."),
    500: ("internal_error", "Synthetic server error."),
}


@dataclass(frozen=True)
class Operation:
    name: str
    public: bool
    status: int
    response_model: str
    request_model: str | None
    path: dict[str, str]
    query: dict[str, str]


def _schema_name(schema: dict) -> str:
    return schema["$ref"].split("/")[-1]


def _message_model(message: dict) -> str:
    return _schema_name(message["content"]["application/json"]["schema"])


def _operation_matches(document: dict):
    for path, methods in document["paths"].items():
        for method, details in methods.items():
            (status, response), = [(s, r) for s, r in details["responses"].items() if s.startswith("2")]
            request = details.get("requestBody")
            parameters = details.get("parameters", [])
            yield path, method, Operation(
                details["operationId"], not details.get("security", document["security"]),
                int(status), _message_model(response), _message_model(request) if request else None,
                {item["name"]: _schema_name(item["schema"]) for item in parameters if item["in"] == "path"},
                {item["name"]: _schema_name(item["schema"]) for item in parameters if item["in"] == "query"},
            )


def _error(status: int, detail: str | None = None) -> JSONResponse:
    code, message = ERRORS[status]
    payload = build_response("ApiError", {
        "code": code, "message": message, "request_id": str(UUID(int=status)),
        "details": [{"path": "/", "message": detail}] if detail else [], "retry_after_seconds": None,
    })
    headers = {"WWW-Authenticate": "Bearer"} if status == 401 else {}
    return JSONResponse(payload, status_code=status, headers=headers)


def _params(request: Request, operation: Operation) -> dict:
    path_params = {name: adapter(model).validate_python(request.path_params[name], strict=True)
                   for name, model in operation.path.items()}
    for key, raw in request.query_params.multi_items():
        if key not in operation.query or len(request.query_params.getlist(key)) != 1:
            raise ValueError("Unsupported or repeated query parameter.")
        if key == "limit":
            raw = int(raw)
        adapter(operation.query[key]).validate_python(raw, strict=True)
        if key == "cursor":
            raise ValueError("The mock pages contain at most one result and issue no cursors.")
    return path_params


async def _body(request: Request, model: str) -> dict:
    content = bytearray()
    async for chunk in request.stream():
        if len(content) + len(chunk) > MAX_BODY_BYTES:
            raise OverflowError
        content.extend(chunk)
    # Validate the wire boundary even though fixture responses are stateless.
    payload = adapter(model).validate_json(bytes(content), strict=True)
    body = payload.model_dump(mode="json")
    check_synthetic(body)
    return body


def _endpoint(operation: Operation, default_scenario: str):
    async def run(request: Request) -> JSONResponse:
        if not operation.public and request.headers.get("Authorization") != f"Bearer {MOCK_TOKEN}":
            return _error(401)
        name = request.headers.get(SCENARIO_HEADER, default_scenario)
        if name not in SCENARIOS:
            return _error(400)
        scenario = SCENARIOS[name]
        if not operation.public:
            if scenario.fault == "timeout":
                await asyncio.sleep(MOCK_TIMEOUT_SECONDS)
            elif scenario.fault:
                return _error({"invalid": 422, "unauthorized": 401, "server_error": 500}[scenario.fault])
        try:
            path = _params(request, operation)
            body = await _body(request, operation.request_model) if operation.request_model else {}
        except OverflowError:
            # Only the movement upload contract publishes 413.
            return _error(413 if operation.name == "analyzeMovement" else 422)
        except (ValidationError, ValueError):
            return _error(422)
        try:
            response = Responses(scenario).respond(operation.name, body, path)
            payload = build_response(operation.response_model, response)
        except MockConflict:
            return _error(409)
        except (ValidationError, ValueError):
            LOG.error("Response validation failed for mock operation %s", operation.name)
            return _error(500)
        return JSONResponse(payload, status_code=operation.status)
    return run


def create_app(*, default_scenario: str = "healthy-athlete") -> FastAPI:
    if os.getenv("SAFEMOVE_ENV") != "development" or os.getenv("SAFEMOVE_ENABLE_MOCK") != "1":
        raise RuntimeError("Mock server requires SAFEMOVE_ENV=development and SAFEMOVE_ENABLE_MOCK=1.")
    if default_scenario not in SCENARIOS:
        raise ValueError("Unknown default mock scenario.")

    app = FastAPI(title="SafeMove synthetic development API", docs_url=None, redoc_url=None, openapi_url=None)

    @app.middleware("http")
    async def label_mock(request: Request, call_next):
        response = await call_next(request)
        response.headers[MODE_HEADER] = "mock"
        response.headers["Cache-Control"] = "no-store"
        return response

    app.add_middleware(
        CORSMiddleware,
        allow_origins=["http://127.0.0.1:5173", "http://localhost:5173"],
        allow_methods=["GET", "PUT", "POST"],
        allow_headers=["Authorization", "Content-Type", SCENARIO_HEADER],
        expose_headers=[MODE_HEADER],
    )
    app.add_middleware(TrustedHostMiddleware, allowed_hosts=["127.0.0.1", "localhost"])
    spec = yaml.safe_load(OPENAPI.read_text(encoding="utf-8"))
    for path, method, operation in _operation_matches(spec):
        app.add_api_route(path, _endpoint(operation, default_scenario), methods=[method.upper()], name=operation.name)
    return app
