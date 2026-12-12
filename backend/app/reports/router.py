from uuid import UUID

from fastapi import APIRouter, HTTPException, Request, Response
from fastapi.responses import JSONResponse

from ..longitudinal.analysis import LongitudinalRules
from ..personalization.data_access import CurrentUserData
from ..personalization.router import ApiError, UserIntelligenceRoute
from ..personalization.safe_gate import SafeGate
from .service import ReportBusyError, ReportGenerationError, ReportService


def create_report_router(safe_gate: SafeGate, rules: LongitudinalRules) -> APIRouter:
    router = APIRouter(prefix="/api", tags=["Reports"], route_class=UserIntelligenceRoute)
    service = ReportService(safe_gate, rules)

    def deliver(id: UUID, request: Request, access: CurrentUserData, *, by_session: bool = False) -> Response:
        if request.app.state.supabase is None:
            # The shared local demo identity cannot authorize access to personal reports.
            raise HTTPException(
                401, "A verified Supabase access token is required.", headers={"WWW-Authenticate": "Bearer"},
            )
        try:
            pdf = service.generate(access, id, by_session=by_session)
        except ReportBusyError:
            return JSONResponse(
                {"code": "report_busy", "message": "Report generation is busy. Try again shortly."},
                status_code=503, headers={"Retry-After": "2"},
            )
        except ReportGenerationError:
            return JSONResponse(
                {"code": "report_generation_failed", "message": "SafeMove could not generate this report."},
                status_code=500,
            )
        return Response(
            pdf, media_type="application/pdf",
            headers={
                "Content-Disposition": f'attachment; filename="safemove-report-{id}.pdf"',
                "X-Content-Type-Options": "nosniff",
            },
        )

    @router.get(
        "/report/{id}/pdf",
        response_class=Response,
        responses={
            200: {"content": {"application/pdf": {"schema": {"type": "string", "format": "binary"}}},
                  "description": "Movement assessment PDF attachment."},
            401: {"description": "A verified Supabase access token is required."},
            403: {"description": "A permanent SafeMove account is required."},
            404: {"model": ApiError, "description": "Report unavailable for this account."},
            422: {"model": ApiError, "description": "Invalid report ID."},
            500: {"model": ApiError, "description": "PDF generation failed."},
            503: {"model": ApiError, "description": "Report data or generation is temporarily unavailable."},
        },
    )
    def download(id: UUID, request: Request, access: CurrentUserData) -> Response:
        """Download an owned report using its server-issued report ID."""
        return deliver(id, request, access)

    @router.get("/report/{id}", response_class=Response, deprecated=True)
    def legacy_download(id: UUID, request: Request, access: CurrentUserData) -> Response:
        """Download an owned report using the legacy assessment session ID."""
        return deliver(id, request, access, by_session=True)

    return router
