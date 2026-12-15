import json
import os
from dataclasses import dataclass, field
from typing import Literal, Protocol

import httpx
from pydantic import Field

from ...ai_providers.config import ProviderConfiguration, ProviderConfigurationError, ProviderSettings
from ...ai_providers.reliability import InvalidProviderResponse, ProviderExecutor, bounded_response
from ...personalization.recommendation_schemas import Code, FindingCode
from ...personalization.schemas import Movement, Schema
from ..transport import ProviderFailure, ProviderStatus


Language = Literal["en", "es"]
CoachingTask = Literal["explain", "recommend"]
ADAPTION_CHAT_PATH = "/api/v1/chat/completions"


class CoachingOption(Schema):
    finding_code: FindingCode
    practice_id: Code


class CoachingInput(Schema):
    task: CoachingTask
    language: Language
    movement: Movement
    options: tuple[CoachingOption, ...]


class CoachingSelection(CoachingOption):
    emphasis: Literal["observation", "focus"]


class CoachingOutput(Schema):
    selections: tuple[CoachingSelection, ...] = Field(min_length=1, max_length=len(FindingCode))


class CoachingProvider(Protocol):
    status: ProviderStatus

    async def infer(self, context: CoachingInput, *, operation_id: str | None = None) -> object: ...


def validate_selection(context: CoachingInput, candidate: object) -> CoachingOutput:
    output = CoachingOutput.model_validate(candidate)
    expected = {(option.finding_code, option.practice_id) for option in context.options}
    selected = {(option.finding_code, option.practice_id) for option in output.selections}
    if selected != expected or len(selected) != len(output.selections):
        raise InvalidProviderResponse
    return output


def deterministic_output(context: CoachingInput) -> CoachingOutput:
    return CoachingOutput(selections=tuple(
        CoachingSelection(
            finding_code=option.finding_code, practice_id=option.practice_id,
            emphasis="observation" if context.task == "explain" else "focus",
        )
        for option in context.options
    ))


@dataclass
class MockCoachingProvider:
    status: ProviderStatus = ProviderStatus(provider="adaption_ai", state="mock", reason="mock_mode")

    async def infer(self, context: CoachingInput, *, operation_id: str | None = None) -> CoachingOutput:
        return deterministic_output(context)


@dataclass
class UnavailableCoachingProvider:
    status: ProviderStatus

    async def infer(self, context: CoachingInput, *, operation_id: str | None = None) -> object:
        raise ProviderFailure("provider_rejected")


@dataclass
class AdaptionCoachingProvider:
    settings: ProviderSettings
    executor: ProviderExecutor
    transport: httpx.AsyncBaseTransport | None = None
    status: ProviderStatus = field(default=ProviderStatus(provider="adaption_ai", state="configured"), init=False)

    def __post_init__(self) -> None:
        if (self.settings.provider != "adaption" or not self.settings.model_id
                or ":" in self.settings.model_id or "/" in self.settings.model_id):
            raise ProviderConfigurationError("ADAPTION_MODEL_ID must identify a direct hosted model.")

    async def infer(self, context: CoachingInput, *, operation_id: str | None = None) -> CoachingOutput:
        if not operation_id:
            self.executor.record_fallback("adaption")
            raise ProviderFailure("request_rejected")
        payload = {
            "model": self.settings.model_id,
            "stream": False,
            "store": False,
            "max_completion_tokens": 768,
            "response_format": {
                "type": "json_schema",
                "json_schema": {"name": "coaching_selection", "schema": CoachingOutput.model_json_schema(), "strict": True},
            },
            "messages": [
                {
                    "role": "system",
                    "content": (
                        "Order every supplied finding and practice pair once for the coaching task. "
                        "For each pair choose whether to lead with the observation or the practice focus. "
                        "Return only selections. Never supply advice, eligibility, or additional options."
                    ),
                },
                {"role": "user", "content": context.model_dump_json()},
            ],
        }
        async def request() -> httpx.Response:
            assert self.settings.api_key is not None
            return await bounded_response(
                self.settings, "POST", ADAPTION_CHAT_PATH,
                headers={"Authorization": f"Bearer {self.settings.api_key.get_secret_value()}"}, payload=payload,
                media_type="application/json", max_bytes=64_000, transport=self.transport,
            )

        def validate(response: httpx.Response) -> CoachingOutput:
            try:
                body = response.json()
                if body["model"] != self.settings.model_id:
                    raise InvalidProviderResponse
                choice, = body["choices"]
                message = choice["message"]
                if (choice["finish_reason"] != "stop" or message["role"] != "assistant"
                        or message.get("refusal") or message.get("tool_calls") or message.get("function_call")):
                    raise InvalidProviderResponse
                return validate_selection(context, json.loads(message["content"]))
            except (ValueError, KeyError, TypeError, RecursionError):
                raise InvalidProviderResponse from None

        result = await self.executor.execute(
            self.settings, request, validate, billable_operation_id=operation_id,
        )
        if result.value is None:
            self.executor.record_fallback("adaption")
            failure = result.observation.failure
            raise ProviderFailure(failure.code if failure else "provider_error")
        return result.value


def coaching_provider_from_env() -> CoachingProvider:
    mode = os.getenv("ADAPTION_MODE", "").strip().lower()
    if os.getenv("VERCEL_ENV") == "production" and (
        mode == "mock" or os.getenv("SAFEMOVE_ENV", "").strip().lower() == "mock"
        or os.getenv("SAFEMOVE_ENABLE_MOCK", "").strip().lower() in {"1", "true"}
    ):
        return UnavailableCoachingProvider(ProviderStatus(
            provider="adaption_ai", state="unconfigured", reason="invalid_configuration",
        ))
    if mode == "mock":
        return MockCoachingProvider()
    try:
        config = ProviderConfiguration.from_mapping(os.environ, only="adaption")
    except ProviderConfigurationError:
        reason = "invalid_configuration"
    else:
        if config.environment == "mock" or (not mode and not config.adaption.enabled and os.getenv("VERCEL_ENV") != "production"):
            return MockCoachingProvider()
        if mode not in ("", "live"):
            reason = "invalid_configuration"
        elif not config.adaption.enabled:
            reason = "disabled"
        elif not config.adaption.api_key:
            reason = "missing_api_key"
        elif not config.adaption.model_id:
            reason = "missing_model_id"
        else:
            reason = "deployment_controls_required"
    # The product stays off until P5 wires shared admission across workers.
    return UnavailableCoachingProvider(ProviderStatus(provider="adaption_ai", state="unconfigured", reason=reason))
