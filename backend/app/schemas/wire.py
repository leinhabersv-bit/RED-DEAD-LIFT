"""Wire primitives used by generated models."""

from datetime import datetime
from typing import Annotated

from pydantic import AfterValidator, BaseModel, BeforeValidator, ConfigDict


class WireModel(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)


def normalize_integer(value: object) -> object:
    # JSON Schema accepts an integral JSON number written with a fractional part.
    if isinstance(value, bool):
        raise ValueError("expected a JSON integer")
    if isinstance(value, float) and value.is_integer():
        return int(value)
    return value


def require_boolean(value: object) -> object:
    if not isinstance(value, bool):
        raise ValueError("expected a JSON boolean")
    return value


def validate_utc(value: str) -> str:
    datetime.fromisoformat(value)
    return value


JsonInteger = Annotated[int, BeforeValidator(normalize_integer)]
UtcString = Annotated[str, AfterValidator(validate_utc)]
