"""Worker-local provider admission, circuit state, and sanitized counters."""

from collections import deque
from collections.abc import Callable, Mapping
from dataclasses import dataclass, field
import re
from threading import Lock
from typing import Literal

from .config import Provider

CircuitState = Literal["closed", "open", "half_open"]
Rejection = Literal["circuit_open", "budget_rejected", "duplicate_operation", "request_rejected"]
Event = Literal[
    "operations", "attempts", "successes", "failures", "timeouts", "rate_limits", "cancellations",
    "circuit_open", "budget_rejected", "duplicate_operation", "fallbacks",
]
EVENTS = ("operations", "attempts", "successes", "failures", "timeouts", "rate_limits", "cancellations",
          "circuit_open", "budget_rejected", "duplicate_operation", "fallbacks")
OPERATION_ID = re.compile(r"[A-Za-z0-9][A-Za-z0-9_-]{0,127}")
DEDUPE_SECONDS = 900
MAX_RESERVATIONS = 256


@dataclass(frozen=True, slots=True)
class RequestBudget:
    max_requests: int = 12
    window_seconds: int = 60
    max_in_flight: int = 1

    def __post_init__(self) -> None:
        for value, maximum in ((self.max_requests, 256), (self.window_seconds, 3600), (self.max_in_flight, 4)):
            if type(value) is not int or not 1 <= value <= maximum:
                raise ValueError("Request budget limits must be positive integers within supported bounds.")


@dataclass(frozen=True, slots=True)
class ProviderMetrics:
    circuit: CircuitState
    counters: Mapping[str, int]
    latency_samples: int
    latency_total_ms: int
    latency_max_ms: int


@dataclass(frozen=True, slots=True)
class Admission:
    generation: int
    probe: bool
    billable: bool


@dataclass(slots=True)
class _ProviderState:
    circuit: CircuitState = "closed"
    generation: int = 0
    failures: int = 0
    reopen_at: float = 0
    reservations: dict[str, float] = field(default_factory=dict)
    starts: deque[float] = field(default_factory=deque)
    in_flight: int = 0
    counters: dict[str, int] = field(default_factory=lambda: dict.fromkeys(EVENTS, 0))
    latency_samples: int = 0
    latency_total_ms: int = 0
    latency_max_ms: int = 0


class ProviderControls:
    def __init__(self, clock: Callable[[], float], budgets: Mapping[Provider, RequestBudget]) -> None:
        self._clock = clock
        self._budgets = {name: budgets.get(name, RequestBudget()) for name in ("adaption", "elevenlabs")}
        self._states: dict[Provider, _ProviderState] = {name: _ProviderState() for name in self._budgets}
        self._lock = Lock()

    def admit(self, provider: Provider, operation_id: str | None) -> Admission | Rejection:
        with self._lock:
            state = self._states[provider]
            now = self._clock()
            if state.circuit == "half_open" or (state.circuit == "open" and now < state.reopen_at):
                state.counters["circuit_open"] += 1
                return "circuit_open"
            if operation_id is not None:
                if not OPERATION_ID.fullmatch(operation_id):
                    return "request_rejected"
                budget = self._budgets[provider]
                while state.starts and now - state.starts[0] >= budget.window_seconds:
                    state.starts.popleft()
                while state.reservations and now >= next(iter(state.reservations.values())):
                    del state.reservations[next(iter(state.reservations))]
                if operation_id in state.reservations:
                    state.counters["duplicate_operation"] += 1
                    return "duplicate_operation"
                if (len(state.starts) >= budget.max_requests or state.in_flight >= budget.max_in_flight
                        or len(state.reservations) >= MAX_RESERVATIONS):
                    state.counters["budget_rejected"] += 1
                    return "budget_rejected"
                state.starts.append(now)
                state.reservations[operation_id] = now + DEDUPE_SECONDS
                state.in_flight += 1
            probe = state.circuit == "open"
            if probe:
                state.circuit = "half_open"
            state.counters["operations"] += 1
            return Admission(state.generation, probe, operation_id is not None)

    def can_retry(self, provider: Provider, admission: Admission) -> bool:
        with self._lock:
            state = self._states[provider]
            return state.generation == admission.generation and state.circuit == "closed"

    def count(self, provider: Provider, event: Event) -> None:
        with self._lock:
            self._states[provider].counters[event] += 1

    def finish(
        self, provider: Provider, admission: Admission, *, latency_ms: int,
        outcome: Literal["successes", "failures", "cancellations"],
        trip_failure: bool = False, immediate: bool = False, retry_after: float = 0,
    ) -> None:
        with self._lock:
            state = self._states[provider]
            state.counters[outcome] += 1
            state.latency_samples += 1
            state.latency_total_ms += latency_ms
            state.latency_max_ms = max(state.latency_max_ms, latency_ms)
            if admission.billable:
                state.in_flight -= 1
            if state.generation != admission.generation:
                return
            if outcome == "successes":
                state.failures = 0
                state.circuit = "closed"
            elif admission.probe or immediate or (trip_failure and state.failures >= 2):
                state.circuit = "open"
                state.generation += 1
                state.reopen_at = self._clock() + max(30, min(900, retry_after))
            elif trip_failure:
                state.failures += 1
            elif outcome == "failures":
                state.failures = 0

    def snapshot(self, provider: Provider) -> ProviderMetrics:
        with self._lock:
            state = self._states[provider]
            return ProviderMetrics(state.circuit, dict(state.counters), state.latency_samples,
                                   state.latency_total_ms, state.latency_max_ms)
