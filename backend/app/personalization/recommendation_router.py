from fastapi import APIRouter

from ..longitudinal.analysis import LongitudinalRules
from .data_access import CurrentUserData
from .recommendation_schemas import CoachingResponse, GuidanceRequest, PlanResponse, PracticeLibrary, RecommendationResponse
from .recommendations import MovementGuidance
from .router import ApiError, UserIntelligenceRoute
from .safe_gate import SafeGate
from .screening import AdaptiveScreening
from .sport_dna import SportDNA


def create_recommendation_router(
    safe_gate: SafeGate, sport_dna: SportDNA, library: PracticeLibrary, rules: LongitudinalRules | None = None,
) -> APIRouter:
    router = APIRouter(
        prefix="/api",
        tags=["Movement guidance"],
        route_class=UserIntelligenceRoute,
        responses={
            404: {"model": ApiError, "description": "Assessment evidence is unavailable"},
            422: {"model": ApiError, "description": "Request validation failed"},
            503: {"model": ApiError, "description": "Data access is unavailable"},
        },
    )

    def guidance(access: CurrentUserData) -> MovementGuidance:
        return MovementGuidance(AdaptiveScreening(access.repository, safe_gate, sport_dna, rules), library)

    @router.post("/recommendations")
    def recommend(access: CurrentUserData, data: GuidanceRequest = GuidanceRequest()) -> RecommendationResponse:
        return guidance(access).recommend(access.user_id, data)

    @router.post("/coach/session")
    def coach(access: CurrentUserData, data: GuidanceRequest = GuidanceRequest()) -> CoachingResponse:
        return guidance(access).coach(access.user_id, data)

    @router.post("/plan/generate")
    def generate_plan(access: CurrentUserData, data: GuidanceRequest = GuidanceRequest()) -> PlanResponse:
        return guidance(access).plan(access.user_id, data)

    return router
