from typing import Literal

from ..schemas.contracts import DataMode
from .schemas import Schema, ShortText


class AssessmentConsent(Schema):
    """Explicit choice only. The database supplies identity and recording time."""

    status: Literal["granted", "withdrawn"]
    policy_version: ShortText
    scope: Literal["assessment"]
    data_mode: DataMode
