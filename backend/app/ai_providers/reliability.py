"""Bound provider attempts and validate outputs before passing them across the boundary."""

import asyncio
from collections.abc import Awaitable, Callable, Mapping
from dataclasses import dataclass
from datetime import datetime, timezone
from email.utils import parsedate_to_datetime
import logging
from threading import Lock
from time import monotonic
from typing import Literal

import httpx

from .config import Provider, ProviderSettings
from .controls import ProviderControls, ProviderMetrics, RequestBudget

FailureCode = Literal[
    "disabled", "missing_credentials", "authentication_failed", "timeout", "network_error",
    "rate_limited", "invalid_response", "request_rejected", "unavailable",
    "circuit_open", "budget_rejected", "duplicate_operation",
]
Availability = Literal["disabled", "missing_credentials", "unknown", "available", "degraded", "unavailable"]
MAX_RETRY_DELAY = 2.0
RETRYABLE_STATUS = {500, 502, 503, 504}
LOG = logging.getLogger(__name__)


@dataclass(frozen=True, slots=True)
class ProviderFailure:
    code: FailureCode
    http_status: int | None = None
    retry_after_seconds: float | None = None


@dataclass(frozen=True, slots=True)
class ProviderObservation:
    state: Availability
    attempts: int = 0
    latency_ms: int | None = None
    checked_at: datetime | None = None
    failure: ProviderFailure | None = None


@dataclass(frozen=True, slots=True)
class ProviderResult[T]:
    value: T | None
    observation: ProviderObservation

    @property
    def ok(self) -> bool:
        return self.observation.state == "available"


class InvalidProviderResponse(Exception):
    """An adapter rejected the external response without reporting raw content."""

    def __init__(self, http_status: int | None = None) -> None:
        super().__init__()
        self.http_status = http_status


async def bounded_response(
    settings: ProviderSettings, method: str, path: str, *, headers: Mapping[str, str],
    media_type: str, max_bytes: int, params: Mapping[str, str] | None = None,
    payload: Mapping[str, str] | None = None, transport: httpx.AsyncBaseTransport | None = None,
) -> httpx.Response:
    """Read only bounded, uncompressed success bodies from the configured origin."""
    if not path.startswith("/") or path.startswith("//") or "\\" in path:
        raise ValueError("Provider requests require an origin-relative path.")
    request = httpx.Request(
        method, settings.origin + path, params=params, json=payload,
        headers={**headers, "Accept": media_type, "Accept-Encoding": "identity"},
        extensions={"timeout": httpx.Timeout(settings.timeout_seconds).as_dict()},
    )
    # The transport sends once without forwarding redirects or logging the raw HTTP reason phrase.
    async with transport if transport is not None else httpx.AsyncHTTPTransport(trust_env=False) as sender:
        response = await sender.handle_async_request(request)
        response.request = request
        try:
            metadata = {"Content-Type": response.headers.get("Content-Type", "")}
            if hint := response.headers.get("Retry-After"):
                metadata["Retry-After"] = hint
            body = bytearray()
            if response.is_success:
                actual_type = metadata["Content-Type"].split(";", 1)[0].strip().lower()
                if (
                    response.status_code != httpx.codes.OK or actual_type != media_type
                    or response.headers.get("Content-Encoding", "identity").lower() != "identity"
                ):
                    raise InvalidProviderResponse(response.status_code)
                async for chunk in response.aiter_bytes():
                    if len(body) + len(chunk) > max_bytes:
                        raise InvalidProviderResponse(response.status_code)
                    body.extend(chunk)
            return httpx.Response(response.status_code, headers=metadata, content=bytes(body))
        finally:
            await response.aclose()


def configured_availability(settings: ProviderSettings) -> Availability:
    if not settings.enabled:
        return "disabled"
    return "unknown" if settings.api_key else "missing_credentials"


def _retry_after(value: str | None) -> float | None:
    if not value:
        return None
    value = value.strip()
    if value.isascii() and value.isdecimal():
        # Very long values are unambiguously over the local retry budget.
        return float(int(value)) if len(value) <= 9 else 1_000_000_000.0
    try:
        at = parsedate_to_datetime(value)
        if at.tzinfo is None:
            return None
        return max(0.0, (at - datetime.now(timezone.utc)).total_seconds())
    except (TypeError, ValueError, OverflowError):
        return None


def _http_failure(response: httpx.Response) -> ProviderFailure:
    status = response.status_code
    if status == 429:
        return ProviderFailure("rate_limited", status, _retry_after(response.headers.get("Retry-After")))
    if status in (401, 403):
        return ProviderFailure("authentication_failed", status)
    if 500 <= status:
        return ProviderFailure("unavailable", status, _retry_after(response.headers.get("Retry-After")))
    return ProviderFailure("request_rejected", status)


def _retry_delay(failure: ProviderFailure, attempt: int) -> float | None:
    if failure.code == "rate_limited" and failure.retry_after_seconds is None:
        return None
    if failure.code not in {"rate_limited", "timeout", "network_error"} and failure.http_status not in RETRYABLE_STATUS:
        return None
    delay = failure.retry_after_seconds if failure.retry_after_seconds is not None else 0.25 * (2 ** (attempt - 1))
    return delay if delay <= MAX_RETRY_DELAY else None


class ProviderExecutor:
    """Process-local availability and a bounded execution boundary for trusted adapters."""

    requires_voice_revision = False

    def __init__(self, *, clock: Callable[[], float] = monotonic,
                 budgets: Mapping[Provider, RequestBudget] | None = None) -> None:
        self._clock = clock
        self._controls = ProviderControls(clock, budgets or {})
        self._observations: dict[Provider, ProviderObservation] = {}
        self._lock = Lock()

    def metrics(self, provider: Provider) -> ProviderMetrics:
        return self._controls.snapshot(provider)

    def record_fallback(self, provider: Provider) -> None:
        self._controls.count(provider, "fallbacks")

    def availability(self, settings: ProviderSettings) -> ProviderObservation:
        state = configured_availability(settings)
        if state != "unknown":
            return ProviderObservation(state)
        with self._lock:
            return self._observations.get(settings.provider, ProviderObservation("unknown"))

    async def execute[T](
        self,
        settings: ProviderSettings,
        request: Callable[[], Awaitable[httpx.Response]],
        validate: Callable[[httpx.Response], T],
        *,
        replay_safe: bool = False,
        billable_operation_id: str | None = None,
    ) -> ProviderResult[T]:
        state = configured_availability(settings)
        if state != "unknown":
            code: FailureCode = "disabled" if state == "disabled" else "missing_credentials"
            return ProviderResult(None, ProviderObservation(state, failure=ProviderFailure(code)))

        provider = settings.provider
        admission = self._controls.admit(provider, billable_operation_id)
        if isinstance(admission, str):
            return ProviderResult(None, ProviderObservation("unavailable", failure=ProviderFailure(admission)))

        started = self._clock()
        max_attempts = 1 + settings.max_retries if replay_safe and not (admission.billable or admission.probe) else 1
        try:
            for attempt in range(1, max_attempts + 1):
                self._controls.count(provider, "attempts")
                value, failure = await self._attempt(settings, request, validate)
                if failure is None:
                    break
                if failure.code == "timeout":
                    self._controls.count(provider, "timeouts")
                elif failure.code == "rate_limited":
                    self._controls.count(provider, "rate_limits")
                delay = _retry_delay(failure, attempt)
                if attempt == max_attempts or delay is None or not self._controls.can_retry(provider, admission):
                    break
                await asyncio.sleep(delay)
                if not self._controls.can_retry(provider, admission):
                    break
        except asyncio.CancelledError:
            self._controls.finish(provider, admission, latency_ms=self._elapsed(started), outcome="cancellations")
            raise
        except BaseException:
            self._controls.finish(provider, admission, latency_ms=self._elapsed(started), outcome="failures")
            raise

        latency = self._elapsed(started)
        self._controls.finish(
            provider, admission, latency_ms=latency, outcome="failures" if failure else "successes",
            trip_failure=bool(failure and failure.code in {
                "timeout", "network_error", "rate_limited", "invalid_response", "unavailable",
            }),
            immediate=bool(failure and failure.code == "authentication_failed"),
            retry_after=(failure.retry_after_seconds or 0) if failure else 0,
        )
        return self._record(provider, latency, attempt, value, failure)

    @staticmethod
    async def _attempt[T](
        settings: ProviderSettings, request: Callable[[], Awaitable[httpx.Response]], validate: Callable[[httpx.Response], T],
    ) -> tuple[T | None, ProviderFailure | None]:
        status = None
        task = asyncio.current_task()
        cancellation_count = task.cancelling() if task else 0
        deadline = asyncio.timeout(settings.timeout_seconds)
        try:
            async with deadline:
                response = await request()
                if task and task.cancelling() > cancellation_count and not deadline.expired():
                    raise asyncio.CancelledError
                if deadline.expired():
                    raise TimeoutError
                status = response.status_code
                if response.is_success:
                    return validate(response), None
                return None, _http_failure(response)
        except (TimeoutError, httpx.TimeoutException):
            return None, ProviderFailure("timeout")
        except httpx.RequestError:
            return None, ProviderFailure("network_error")
        except InvalidProviderResponse as exc:
            return None, ProviderFailure("invalid_response", status or exc.http_status)
        except ValueError:
            return None, ProviderFailure("invalid_response", status)
        finally:
            if task and task.cancelling() > cancellation_count:
                raise asyncio.CancelledError from None

    def _elapsed(self, started: float) -> int:
        return round((self._clock() - started) * 1000)

    def _record[T](
        self, provider: Provider, latency_ms: int, attempts: int, value: T | None, failure: ProviderFailure | None,
    ) -> ProviderResult[T]:
        state: Availability = "available"
        if failure:
            state = "degraded" if failure.code in {"rate_limited", "timeout", "network_error"} else "unavailable"
        observation = ProviderObservation(
            state, attempts, latency_ms, datetime.now(timezone.utc), failure,
        )
        with self._lock:
            self._observations[provider] = observation
        LOG.info("provider=%s state=%s code=%s attempts=%d latency_ms=%d",
                 provider, state, failure.code if failure else "none", attempts, observation.latency_ms)
        return ProviderResult(value, observation)
