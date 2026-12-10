import asyncio
import json
import os
from dataclasses import dataclass, field
from typing import Literal, Protocol

import httpx
from pydantic import Field

from ...personalization.recommendation_schemas import Code, FindingCode
from ...personalization.schemas import Movement, Schema
from ..transport import ProviderFailure, ProviderStatus, post_bytes, timeout_from_env


Language = Literal["en", "es"]
CoachingTask = Literal["explain", "recommend"]
ADAPTION_CHAT_URL = "https://api.prod.adaptionlabs.ai/api/v1/chat/completions"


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

    async def infer(self, context: CoachingInput) -> object: ...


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

    async def infer(self, context: CoachingInput) -> CoachingOutput:
        return deterministic_output(context)


@dataclass
class AdaptionCoachingProvider:
    api_key: str = field(repr=False)
    model_id: str
    timeout: float = 4.0
    transport: httpx.AsyncBaseTransport | None = None
    status: ProviderStatus = field(default=ProviderStatus(provider="adaption_ai", state="configured"), init=False)

    async def infer(self, context: CoachingInput) -> object:
        payload = {
            "model": self.model_id,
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
        try:
            async with asyncio.timeout(self.timeout) as budget, httpx.AsyncClient(
                timeout=self.timeout / 2, transport=self.transport, trust_env=False,
            ) as client:
                try:
                    content = await self._request(client, payload)
                except ProviderFailure as error:
                    delay = max(0.1, error.retry_after_seconds or 0)
                    if not error.transient or asyncio.get_running_loop().time() + delay >= budget.when():
                        raise
                    await asyncio.sleep(delay)
                    content = await self._request(client, payload)
        except TimeoutError:
            raise ProviderFailure("timeout") from None
        try:
            choice, = json.loads(content)["choices"]
            message = choice["message"]
            if (choice["finish_reason"] != "stop" or message["role"] != "assistant"
                    or message.get("refusal") or message.get("tool_calls")):
                raise ValueError("Unexpected completion type.")
            return json.loads(message["content"])
        except (ValueError, KeyError, TypeError, RecursionError):
            raise ProviderFailure("invalid_response") from None

    async def _request(self, client: httpx.AsyncClient, payload: dict) -> bytes:
        return await post_bytes(
            client, ADAPTION_CHAT_URL, headers={"Authorization": f"Bearer {self.api_key}"}, payload=payload,
            media_type="application/json", max_bytes=64_000,
        )


def coaching_provider_from_env() -> CoachingProvider:
    mode = os.getenv("ADAPTION_MODE", "mock").strip()
    if mode == "mock":
        return MockCoachingProvider()
    if mode != "live":
        raise ValueError("ADAPTION_MODE must be mock or live.")
    key = os.getenv("ADAPTION_API_KEY", "").strip()
    model = os.getenv("ADAPTION_MODEL_ID", "").strip()
    if not key:
        return MockCoachingProvider(ProviderStatus(provider="adaption_ai", state="mock", reason="missing_api_key"))
    if not model:
        return MockCoachingProvider(ProviderStatus(provider="adaption_ai", state="mock", reason="missing_model_id"))
    return AdaptionCoachingProvider(key, model, timeout_from_env("ADAPTION_TIMEOUT_SECONDS", 4))
