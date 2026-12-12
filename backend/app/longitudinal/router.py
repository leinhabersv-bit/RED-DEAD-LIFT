from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Depends, Response
from fastapi.exceptions import RequestValidationError

from ..personalization.data_access import CurrentUserData
from ..personalization.router import ApiError, UserIntelligenceRoute
from ..personalization.safe_gate import SafeGate
from ..personalization.schemas import Movement
from ..personalization.sport_dna import SportDNA
from .analysis import LongitudinalRules
from .schemas import Alert, Alerts, AssessmentCompletion, CompleteAssessment, PainTrends, PracticeLog, ProgressResponse
from .service import LongitudinalProgress


def create_longitudinal_router(safe_gate: SafeGate, sport_dna: SportDNA, rules: LongitudinalRules) -> APIRouter:
    router = APIRouter(
        prefix="/api", tags=["Longitudinal progress"], route_class=UserIntelligenceRoute,
        responses={422: {"model": ApiError}, 503: {"model": ApiError}},
    )

    def progress(access: CurrentUserData, response: Response) -> LongitudinalProgress:
        response.headers["Cache-Control"] = "no-store"
        return LongitudinalProgress(access.user_id, access.repository, safe_gate, sport_dna, rules)

    Service = Annotated[LongitudinalProgress, Depends(progress)]

    @router.post("/assessment/complete", responses={404: {"model": ApiError}, 409: {"model": ApiError}})
    def complete(data: CompleteAssessment, service: Service) -> AssessmentCompletion:
        return service.complete(data)

    @router.post("/progress", responses={404: {"model": ApiError}, 409: {"model": ApiError}})
    def log_practice(data: PracticeLog, service: Service) -> PracticeLog:
        return service.log_practice(data)

    @router.get("/progress")
    def get_progress(
        service: Service, baseline_session_id: UUID | None = None, reassessment_session_id: UUID | None = None,
        movement: Movement | None = None,
    ) -> ProgressResponse:
        if movement is None and (baseline_session_id is not None or reassessment_session_id is not None):
            raise RequestValidationError([{"loc": ("query", "movement")}])
        return service.read(baseline_session_id, reassessment_session_id, movement)

    @router.get("/pain/trends")
    def get_pain_trends(service: Service) -> PainTrends:
        return service.symptom_trends()

    @router.get("/alerts")
    def get_alerts(service: Service) -> Alerts:
        return service.refresh_alerts()[1]

    @router.post("/alerts/{alert_id}/acknowledge", responses={404: {"model": ApiError}})
    def acknowledge(alert_id: UUID, service: Service) -> Alert:
        return service.acknowledge(alert_id)

    return router
