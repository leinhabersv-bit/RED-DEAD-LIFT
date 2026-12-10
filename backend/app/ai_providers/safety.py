"""Gate provider enhancements using trusted safety and movement outputs."""

from collections.abc import Awaitable, Callable, Mapping
from dataclasses import dataclass
import re
from typing import Literal

from ..schemas.contracts import AnalysisResponse, Movement, SafetyDecision
from .reliability import ProviderResult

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
class Guidance[T]:
    source: Literal["provider_selection", "local_fallback", "unavailable", "blocked"]
    gate: Gate
    value: T | None = None


async def select_guidance[T](
    context: CoachingContext,
    approved: Mapping[str, T],
    *,
    fallback_id: str | None = None,
    choose: Callable[[tuple[str, ...]], Awaitable[ProviderResult[str]]] | None = None,
) -> Guidance[T]:
    """Accept a provider's choice only from the server-approved options for this context."""

    gate = context.gate()
    if gate != "allowed":
        return Guidance("blocked", gate)
    # Snapshot the trusted catalog. The adapter receives option IDs, not clinical records.
    options = dict(approved)
    if not all(OPTION_ID.fullmatch(option) for option in options):
        raise ValueError("Use approved catalog identifiers for provider selection.")
    if choose and options:
        result = await choose(tuple(options))
        if result.ok and isinstance(result.value, str) and result.value in options:
            return Guidance("provider_selection", gate, options[result.value])
    if fallback_id is not None and fallback_id in options:
        return Guidance("local_fallback", gate, options[fallback_id])
    return Guidance("unavailable", gate)


async def optional_audio(
    context: CoachingContext,
    synthesize: Callable[[], Awaitable[ProviderResult[bytes]]] | None = None,
) -> bytes | None:
    """Enhance an already available visual instruction with independently requested audio."""

    if context.gate() != "allowed" or synthesize is None:
        return None
    result = await synthesize()
    return result.value if result.ok and isinstance(result.value, bytes) and result.value else None
