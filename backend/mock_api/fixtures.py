"""Reusable, validated fixture utilities for isolated feature tests."""

from copy import deepcopy
from functools import cache
from typing import Any

from pydantic import TypeAdapter

from backend.app.schemas import contracts
from contracts.generate import fixture_cases


@cache
def adapter(model: str) -> TypeAdapter:
    return TypeAdapter(getattr(contracts, model))


@cache
def _fixture_bank() -> dict[str, tuple[str, dict[str, Any]]]:
    return {name: (model, value) for name, model, value in fixture_cases()}


def load_fixture(name: str, *, model: str | None = None, **overrides: Any) -> dict[str, Any]:
    """Return a fresh, validated wire payload, optionally bound to a narrower model."""
    original_model, value = _fixture_bank()[name]
    payload = {**deepcopy(value), **deepcopy(overrides)}
    check_synthetic(payload)
    return build_response(model or original_model, payload)


def check_synthetic(value: Any) -> None:
    if isinstance(value, dict):
        if value.get("data_mode", "synthetic") != "synthetic":
            raise ValueError("Only synthetic data is accepted by the mock environment.")
        for item in value.values():
            check_synthetic(item)
    elif isinstance(value, list):
        for item in value:
            check_synthetic(item)


def build_response(model: str, payload: dict[str, Any]) -> dict[str, Any]:
    """Validate and serialize an independently constructed mock response."""
    check_synthetic(payload)
    schema = adapter(model)
    return schema.dump_python(schema.validate_python(payload, strict=True), mode="json")
