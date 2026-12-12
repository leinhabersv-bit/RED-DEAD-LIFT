from typing import Literal

from ..ai_providers.reliability import FailureCode as SharedFailureCode
from ..personalization.schemas import Schema


FailureCode = SharedFailureCode | Literal["provider_error", "provider_rejected"]


class ProviderStatus(Schema):
    provider: str
    state: Literal["mock", "unconfigured", "configured", "available", "degraded"]
    reason: str | None = None


class ProviderFailure(Exception):
    def __init__(self, code: FailureCode, *, retry_after_seconds: int | None = None):
        super().__init__(code)
        self.code = code
        self.retry_after_seconds = retry_after_seconds
