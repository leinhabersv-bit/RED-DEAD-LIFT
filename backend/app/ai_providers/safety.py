"""Gate provider enhancements using trusted safety and movement outputs."""

from collections.abc import Awaitable, Callable, Mapping
from dataclasses import dataclass
import re
from typing import Literal

from ..schemas.contracts import AnalysisResponse, Movement, SafetyDecision
from .reliability import ProviderExecutor, ProviderResult

Gate = Literal["allowed", "safety_hold", "assessment_unavailable", "abstained", "restricted"]
OPTION_ID = re.compile(r"[a-z][a-z0-9_]{0,63}")


@dataclass(frozen=True, slots=True)
class CoachingContext:
    safety: SafetyDecision | None
    analysis: AnalysisResponse | None
    movement: Movement

    def gate(self) -> Gate:
        if self.safety is None or self.safety.status in {"consult", "urgent"}:
            return "safety_hold"
        if self.movement not in self.safety.permitted_movements or self.movement in self.safety.restricted_movements:
            return "restricted"
        if self.analysis is None or self.analysis.movement != self.movement or (
            self.safety.session_id is not None and self.safety.session_id != self.analysis.session_id
        ):
            return "assessment_unavailable"
        return "abstained" if self.analysis.outcome == "abstained" else "allowed"


@dataclass(frozen=True, slots=True)
class CoachingRevision:
    """Opaque server revision covering assessment, safety and cue approval."""

    expected: str
    current: Callable[[], str | None]

    def gate(self, context: CoachingContext) -> Gate:
        gate = context.gate()
        if gate == "allowed" and (not self.expected or self.current() != self.expected):
            return "assessment_unavailable"
        return gate


@dataclass(frozen=True, slots=True)
class ProviderSelection:
    option_id: str
    revision: str


@dataclass(frozen=True, slots=True)
class Guidance[T]:
    source: Literal["provider_selection", "local_fallback", "unavailable", "blocked"]
    gate: Gate
    value: T | None = None


async def select_guidance[T](
    context: CoachingContext,
    approved: Mapping[str, T],
    *,
    fallback_id: str | None = None,
    choose: Callable[[tuple[str, ...]], Awaitable[ProviderResult[str] | ProviderResult[ProviderSelection]]] | None = None,
    revision: CoachingRevision | None = None,
    executor: ProviderExecutor | None = None,
) -> Guidance[T]:
    """Accept a provider's choice only from the server-approved options for this context."""

    gate = revision.gate(context) if revision else context.gate()
    if gate != "allowed":
        return Guidance("blocked", gate)
    # Snapshot the trusted catalog. The adapter receives option IDs, not clinical records.
    options = dict(approved)
    if not all(OPTION_ID.fullmatch(option) for option in options):
        raise ValueError("Use approved catalog identifiers for provider selection.")
    if choose and options:
        result = await choose(tuple(options))
        gate = revision.gate(context) if revision else context.gate()
        if gate != "allowed":
            return Guidance("blocked", gate)
        value = result.value
        if revision:
            value = value.option_id if isinstance(value, ProviderSelection) and value.revision == revision.expected else None
        if result.ok and isinstance(value, str) and value in options:
            return Guidance("provider_selection", gate, options[value])
    if fallback_id is not None and fallback_id in options:
        if executor:
            executor.record_fallback("adaption")
        return Guidance("local_fallback", gate, options[fallback_id])
    return Guidance("unavailable", gate)


async def optional_audio(
    context: CoachingContext,
    synthesize: Callable[[], Awaitable[ProviderResult[bytes]]] | None = None,
    *,
    revision: CoachingRevision | None = None,
    executor: ProviderExecutor | None = None,
) -> bytes | None:
    """Enhance an already available visual instruction with independently requested audio."""

    if (revision.gate(context) if revision else context.gate()) != "allowed":
        return None
    if synthesize is not None:
        result = await synthesize()
        if (revision.gate(context) if revision else context.gate()) != "allowed":
            return None
        if result.ok and isinstance(result.value, bytes) and result.value:
            return result.value
    if executor:
        executor.record_fallback("elevenlabs")
    return None
