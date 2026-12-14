from logging import getLogger

from fastapi import APIRouter, Response

from ..longitudinal.analysis import LongitudinalRules
from ..schemas.contracts import DataMode
from .assessment_authority import AssessmentIssue, AssessmentIssuance, CaptureAction, CaptureReference
from .assessment_evidence import AssessmentSafetyConflict
from .consent import AssessmentConsent, AssessmentConsentState
from .data_access import CurrentUserData
from .repository import RepositoryUnavailableError
from .router import UserIntelligenceRoute
from .safe_gate import SafeGate
from .screening import AdaptiveScreening
from .sport_dna import SportDNA
from .supabase_repository import SupabaseUserIntelligenceRepository


def create_assessment_authority_router(
    safe_gate: SafeGate, sport_dna: SportDNA, rules: LongitudinalRules | None = None,
) -> APIRouter:
    """P2 feature router for P5 integration review."""
    router = APIRouter(prefix="/api/assessment", route_class=UserIntelligenceRoute, tags=["Assessment authority"])

    def authenticated_repository(access: CurrentUserData) -> SupabaseUserIntelligenceRepository:
        if not isinstance(access.repository, SupabaseUserIntelligenceRepository):
            raise RepositoryUnavailableError
        return access.repository

    @router.get("/consent")
    def consent_state(access: CurrentUserData, data_mode: DataMode) -> AssessmentConsentState:
        return authenticated_repository(access).assessment_consent_state(access.user_id, data_mode)

    @router.post("/consent", status_code=204, response_class=Response)
    def record_consent(access: CurrentUserData, choice: AssessmentConsent) -> Response:
        authenticated_repository(access).record_assessment_consent(access.user_id, choice)
        return Response(status_code=204)

    @router.post("/issue")
    def issue(access: CurrentUserData, data: AssessmentIssue) -> AssessmentIssuance:
        repository = authenticated_repository(access)
        snapshot_error = None
        try:
            snapshot = repository.get_issuance_snapshot(access.user_id)
        except RepositoryUnavailableError as error:
            snapshot_error = error
            snapshot = None
        safety = AdaptiveScreening(repository, safe_gate, sport_dna, rules).check(access.user_id, data.safety_intake)
        if snapshot_error is not None and safety.status != "urgent":
            raise snapshot_error
        try:
            authority = repository.issue_assessment(access.user_id, snapshot, data, safety)
        except (RepositoryUnavailableError, AssessmentSafetyConflict):
            if safety.status != "urgent":
                raise
            getLogger(__name__).warning("Could not persist an urgent assessment hold.")
            authority = None
        return AssessmentIssuance(safety=safety, authority=authority)

    @router.post("/capture/{action}", status_code=204, response_class=Response)
    def end_capture(action: CaptureAction, access: CurrentUserData, reference: CaptureReference) -> Response:
        authenticated_repository(access).transition_capture(access.user_id, reference, action)
        return Response(status_code=204)

    return router
