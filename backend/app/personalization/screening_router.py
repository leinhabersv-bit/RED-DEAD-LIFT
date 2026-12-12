from datetime import UTC, datetime
from logging import getLogger

from fastapi import APIRouter

from ..longitudinal.alerts import screening_alert
from ..longitudinal.analysis import LongitudinalRules
from .data_access import CurrentUserData
from .repository import RepositoryUnavailableError
from .router import ApiError, UserIntelligenceRoute
from .safe_gate import SafeGate
from .screening import AdaptiveScreening
from .screening_schemas import SafetyDecision, SafetyIntake, ScreeningResult
from .sport_dna import SportDNA


def create_screening_router(
    safe_gate: SafeGate, sport_dna: SportDNA, rules: LongitudinalRules | None = None,
) -> APIRouter:
    router = APIRouter(
        prefix="/api",
        route_class=UserIntelligenceRoute,
        responses={
            422: {"model": ApiError, "description": "Request validation failed"},
            503: {"model": ApiError, "description": "Data access is unavailable"},
        },
    )

    def record_alert(access: CurrentUserData, decision: SafetyDecision) -> None:
        if not access.repository.can_write_safety_alerts:
            return
        alert = screening_alert(access.user_id, decision, datetime.now(UTC))
        if alert is not None:
            try:
                access.repository.add_alerts(access.user_id, (alert,))
            except RepositoryUnavailableError:
                # A failure to log an alert must not suppress the live safety decision.
                getLogger(__name__).warning("Could not persist alert for a safety screening decision.")

    @router.post("/safety/check", tags=["Safety"])
    def check_safety(access: CurrentUserData, data: SafetyIntake = SafetyIntake()) -> SafetyDecision:
        decision = AdaptiveScreening(access.repository, safe_gate, sport_dna, rules).check(access.user_id, data)
        record_alert(access, decision)
        return decision

    @router.post("/screening/generate", tags=["Screening"])
    def generate_screening(access: CurrentUserData, data: SafetyIntake = SafetyIntake()) -> ScreeningResult:
        result = AdaptiveScreening(access.repository, safe_gate, sport_dna, rules).generate(access.user_id, data)
        record_alert(access, result.safety)
        return result

    return router
