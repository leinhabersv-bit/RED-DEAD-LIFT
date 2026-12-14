from datetime import UTC, datetime
from logging import getLogger
from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Request, status
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from fastapi.routing import APIRoute

from ..longitudinal.alerts import pain_report_alert
from .assessment_evidence import AssessmentSafetyConflict
from .data_access import CurrentUserData
from .repository import DuplicateRecordError, RepositoryUnavailableError
from .safe_gate import SafeGate
from .schemas import (
    InjuryCreate,
    InjuryRecord,
    InjuryUpdate,
    PainCreate,
    PainHistory,
    PainRecord,
    ProfileCreate,
    ProfileResponse,
    ProfileUpdate,
    Schema,
)
from .service import ProfileAlreadyExistsError, RecordNotFoundError, UserIntelligenceService
from .sport_dna import SportDNA


class ApiError(Schema):
    code: str
    message: str


class UserIntelligenceRoute(APIRoute):
    def get_route_handler(self):
        handle_request = super().get_route_handler()

        async def handle(request: Request):
            private = {"Cache-Control": "private, no-store"}
            try:
                response = await handle_request(request)
                response.headers.setdefault("Cache-Control", private["Cache-Control"])
                return response
            except HTTPException as error:
                error.headers = {**private, **(error.headers or {})}
                raise
            except RepositoryUnavailableError:
                return JSONResponse(
                    status_code=503,
                    content={"code": "data_unavailable", "message": "SafeMove data is temporarily unavailable."},
                    headers=private,
                )
            except RequestValidationError as error:
                first_error = error.errors()[0]
                field = ".".join(str(part) for part in first_error["loc"])
                return JSONResponse(
                    status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                    content={"code": "validation_error", "message": f"Invalid request field '{field}'."},
                    headers=private,
                )
            except RecordNotFoundError as error:
                return JSONResponse(
                    status_code=status.HTTP_404_NOT_FOUND,
                    content={"code": "not_found", "message": str(error)},
                    headers=private,
                )
            except ProfileAlreadyExistsError as error:
                return JSONResponse(
                    status_code=status.HTTP_409_CONFLICT,
                    content={"code": "profile_already_exists", "message": str(error)},
                    headers=private,
                )
            except DuplicateRecordError as error:
                return JSONResponse(
                    status_code=status.HTTP_409_CONFLICT,
                    content={"code": "duplicate_record", "message": str(error)},
                    headers=private,
                )
            except AssessmentSafetyConflict as error:
                message = {
                    "stale_consent": "Refresh assessment consent before recording a new choice.",
                    "consent_request_conflict": "This consent request cannot be reused for a different choice.",
                    "consent_policy_changed": "Review the current assessment consent policy before granting consent.",
                    "consent_profile_required": "Complete your profile before granting assessment consent.",
                    "consent_required": "Grant current assessment consent before capturing.",
                    "attempt_used": "This capture attempt already has recorded evidence.",
                }.get(error.code, "Assessment completion is paused. Run a new safety check.")
                return JSONResponse(
                    status_code=status.HTTP_409_CONFLICT,
                    content={"code": error.code, "message": message},
                    headers=private,
                )

        return handle


def create_user_intelligence_router(sport_dna: SportDNA, safe_gate: SafeGate) -> APIRouter:
    router = APIRouter(
        prefix="/api",
        tags=["User intelligence"],
        route_class=UserIntelligenceRoute,
    )
    invalid = {"model": ApiError, "description": "Request validation failed"}

    def get_service(access: CurrentUserData) -> UserIntelligenceService:
        return UserIntelligenceService(access.repository, sport_dna)

    Service = Annotated[UserIntelligenceService, Depends(get_service)]

    @router.post(
        "/profile",
        status_code=status.HTTP_201_CREATED,
        responses={409: {"model": ApiError, "description": "Profile already exists"}, 422: invalid},
    )
    def create_profile(data: ProfileCreate, access: CurrentUserData, service: Service) -> ProfileResponse:
        return service.create_profile(access.user_id, data)

    @router.get("/profile", responses={404: {"model": ApiError, "description": "Profile not found"}})
    def get_profile(access: CurrentUserData, service: Service) -> ProfileResponse:
        return service.get_profile(access.user_id)

    @router.patch(
        "/profile",
        responses={404: {"model": ApiError, "description": "Profile not found"}, 422: invalid},
    )
    def update_profile(data: ProfileUpdate, access: CurrentUserData, service: Service) -> ProfileResponse:
        return service.update_profile(access.user_id, data)

    @router.post("/injury-history", status_code=status.HTTP_201_CREATED, responses={422: invalid})
    def add_injury(data: InjuryCreate, access: CurrentUserData, service: Service) -> InjuryRecord:
        return service.add_injury(access.user_id, data)

    @router.get("/injury-history")
    def list_injuries(access: CurrentUserData, service: Service) -> tuple[InjuryRecord, ...]:
        return service.list_injuries(access.user_id)

    @router.patch(
        "/injury-history/{injury_id}",
        responses={404: {"model": ApiError, "description": "Injury not found"}, 422: invalid},
    )
    def update_injury(injury_id: UUID, data: InjuryUpdate, access: CurrentUserData, service: Service) -> InjuryRecord:
        return service.update_injury(access.user_id, injury_id, data)

    @router.post("/pain", status_code=status.HTTP_201_CREATED, responses={422: invalid})
    def add_pain(data: PainCreate, access: CurrentUserData, service: Service) -> PainRecord:
        record = service.add_pain(access.user_id, data)
        alert = pain_report_alert(access.user_id, record, safe_gate, datetime.now(UTC))
        if alert is not None and access.repository.can_write_safety_alerts:
            try:
                access.repository.add_alerts(access.user_id, (alert,))
            except RepositoryUnavailableError:
                # The alert feed can reconcile independently from the saved symptom record.
                getLogger(__name__).warning("Could not persist alert for a submitted symptom report.")
        return record

    @router.get("/pain")
    def get_pain_history(access: CurrentUserData, service: Service) -> PainHistory:
        return service.get_pain_history(access.user_id)

    return router
