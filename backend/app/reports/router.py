from uuid import UUID

from fastapi import APIRouter, HTTPException, Request, Response
from fastapi.responses import JSONResponse

from ..longitudinal.analysis import LongitudinalRules
from ..personalization.data_access import CurrentUserData
from ..personalization.router import ApiError, UserIntelligenceRoute
from ..personalization.safe_gate import SafeGate
from .service import ReportGenerationError, ReportService


def create_report_router(safe_gate: SafeGate, rules: LongitudinalRules) -> APIRouter:
    router = APIRouter(prefix="/api", tags=["Reports"], route_class=UserIntelligenceRoute)
    service = ReportService(safe_gate, rules)

    @router.get(
        "/report/{id}",
        response_class=Response,
        responses={
            200: {"content": {"application/pdf": {}}, "description": "Movement assessment PDF download."},
            401: {"description": "A verified Supabase access token is required."},
            403: {"description": "A permanent SafeMove account is required."},
            404: {"model": ApiError, "description": "Report unavailable for this account."},
            422: {"model": ApiError, "description": "Invalid assessment ID."},
            500: {"model": ApiError, "description": "PDF generation failed."},
            503: {"model": ApiError, "description": "Report data is temporarily unavailable."},
        },
    )
    def download(id: UUID, request: Request, access: CurrentUserData) -> Response:
        """Download the report for an assessment owned by the signed-in user."""
        if request.app.state.supabase is None:
            # The shared local demo identity cannot authorize access to personal reports.
            raise HTTPException(
                401, "A verified Supabase access token is required.", headers={"WWW-Authenticate": "Bearer"},
            )
        try:
            pdf = service.generate(access, id)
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

    return router
