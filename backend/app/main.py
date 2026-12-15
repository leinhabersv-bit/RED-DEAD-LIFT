
import os
import re
from pathlib import Path

from fastapi import APIRouter, FastAPI, Request, Response
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from starlette._utils import get_route_path
from starlette.datastructures import MutableHeaders
from starlette.types import ASGIApp, Message, Receive, Scope, Send

from .integrations.adaption.provider import CoachingProvider, coaching_provider_from_env
from .integrations.elevenlabs.provider import ElevenLabsSpeech
from .integrations.router import create_integration_router
from .integrations.transport import ProviderStatus
from .longitudinal.analysis import LongitudinalRules
from .longitudinal.router import create_longitudinal_router
from .movement.replay_review import router as replay_review_router
from .personalization.data_access import SupabaseAccess
from .personalization.recommendation_router import create_recommendation_router
from .personalization.recommendation_schemas import PracticeLibrary
from .personalization.repository import (
    InMemoryUserIntelligenceRepository,
    RepositoryUnavailableError,
    UserIntelligenceRepository,
)
from .personalization.router import create_user_intelligence_router
from .personalization.safe_gate import SafeGate, SafetyRules
from .personalization.screening_router import create_screening_router
from .personalization.sport_dna import SportDNA
from .reports.router import create_report_router

REPORT_DOWNLOAD_PATH = re.compile(r"/api/report/[^/]+(?:/pdf)?")


class ReportPrivateFastAPI(FastAPI):
    def build_middleware_stack(self) -> ASGIApp:
        stack = super().build_middleware_stack()

        async def enforce_report_cache_policy(scope: Scope, receive: Receive, send: Send) -> None:
            # Wrap the complete stack so framework-generated 500 responses reach this policy.
            if (
                scope["type"] != "http" or scope["method"] != "GET"
                or not REPORT_DOWNLOAD_PATH.fullmatch(get_route_path(scope))
            ):
                await stack(scope, receive, send)
                return

            async def send_private(message: Message) -> None:
                if message["type"] == "http.response.start":
                    MutableHeaders(scope=message)["Cache-Control"] = "private, no-store"
                await send(message)

            await stack(scope, receive, send_private)

        return enforce_report_cache_policy


info_router = APIRouter()


@info_router.get("/")
def root():
    return {
        "message": "Welcome to SafeMove",
        "status": "running",
        "version": "0.1.0"
    }


@info_router.get("/health")
def health():
    return {
        "status": "healthy",
        "service": "safemove-api"
    }


@info_router.get("/api/info")
def project_info(request: Request, response: Response):
    response.headers["Cache-Control"] = "no-store"
    info = {
        "name": "SafeMove",
        "tagline": "Predict. Prevent. Perform.",
        "movements": ["Squat", "Lunge", "Running", "Jump", "Deadlift"],

    }
    if not request.app.state.enable_personalization:
        return {
            **info,
            "integrations": {key: "unconfigured" for key in ("adaption_ai", "elevenlabs", "supabase")},
            "provider_status": {
                key: ProviderStatus(provider=key, state="unconfigured", reason="account_service_required")
                for key in ("adaption_ai", "elevenlabs")
            },
        }

    coaching = request.app.state.coaching_provider.status
    speech = request.app.state.speech_provider.status
    supabase_state = "configured" if getattr(request.app.state, "supabase", None) is not None else "pending"
    return {
        **info,
        "integrations": {"adaption_ai": coaching.state, "elevenlabs": speech.state, "supabase": supabase_state},
        "provider_status": {"adaption_ai": coaching, "elevenlabs": speech},
    }


def create_app(
    repository: UserIntelligenceRepository | None = None,
    sport_dna: SportDNA | None = None,
    *,
    enable_personalization: bool = True,
    enable_assessment_authority: bool = False,
    safety_rules: SafetyRules | None = None,
    supabase: SupabaseAccess | None = None,
    practice_library: PracticeLibrary | None = None,
    longitudinal_rules: LongitudinalRules | None = None,
    coaching_provider: CoachingProvider | None = None,
    speech_provider: ElevenLabsSpeech | None = None,
) -> FastAPI:
    if repository is not None and supabase is not None:
        raise ValueError("Choose one data adapter.")
    # Review-only opt-in: explicit isolated Supabase adapter, never a production env flag.
    if enable_assessment_authority and (not enable_personalization or supabase is None):
        raise ValueError("Assessment authority review requires an explicit Supabase adapter and personalization.")
    app_class = ReportPrivateFastAPI if enable_personalization else FastAPI
    app = app_class(
        title="SafeMove API",
        description="Personalized movement intelligence platform",
        version="0.1.0",
    )
    extra_origins = [
        origin.strip()
        for origin in os.getenv("SAFEMOVE_CORS_ORIGINS", "").split(",")
        if origin.strip() and origin.strip() != "*"
    ]
    cors_origins = list(dict.fromkeys(["http://localhost:5173", "http://127.0.0.1:5173", *extra_origins]))
    app.add_middleware(
        CORSMiddleware,
        allow_origins=cors_origins,
        allow_credentials=True,
        allow_methods=["*"],
        allow_headers=["*"],
        expose_headers=["Content-Disposition"],
    )
    app.state.enable_personalization = enable_personalization
    app.include_router(info_router)
    app.include_router(replay_review_router)
    if not enable_personalization:
        return app

    app.state.supabase = supabase if supabase is not None or repository is not None else SupabaseAccess.from_environment()
    app.state.repository = repository
    if repository is None and app.state.supabase is None:
        app.state.repository = InMemoryUserIntelligenceRepository()
    app.state.coaching_provider = coaching_provider if coaching_provider is not None else coaching_provider_from_env()
    if speech_provider is None:
        speech_provider = ElevenLabsSpeech.from_env()
        if speech_provider.status.state == "configured":
            # Environment flags cannot enable application egress before shared admission is wired.
            speech_provider = ElevenLabsSpeech()
            speech_provider.status = ProviderStatus(
                provider="elevenlabs", state="unconfigured", reason="deployment_controls_required",
            )
    app.state.speech_provider = speech_provider

    @app.exception_handler(RepositoryUnavailableError)
    def repository_unavailable(request: Request, error: RepositoryUnavailableError) -> JSONResponse:
        return JSONResponse(
            status_code=503,
            content={"code": "data_unavailable", "message": "SafeMove data is temporarily unavailable."},
        )

    sport_dna = sport_dna if sport_dna is not None else SportDNA()
    safe_gate = SafeGate(safety_rules or SafetyRules())
    if practice_library is None:
        practice_library = PracticeLibrary.load(Path(__file__).with_name("personalization") / "practice_library.json")
    app.include_router(create_user_intelligence_router(sport_dna, safe_gate))
    longitudinal_rules = longitudinal_rules or LongitudinalRules()
    app.include_router(create_screening_router(safe_gate, sport_dna, longitudinal_rules))
    if enable_assessment_authority:
        from .personalization.assessment_authority_router import create_assessment_authority_router

        app.include_router(create_assessment_authority_router(safe_gate, sport_dna, longitudinal_rules))
    app.include_router(create_recommendation_router(safe_gate, sport_dna, practice_library, longitudinal_rules))
    app.include_router(create_longitudinal_router(safe_gate, sport_dna, longitudinal_rules))
    app.include_router(create_report_router(safe_gate, longitudinal_rules))
    app.include_router(create_integration_router(
        safe_gate, sport_dna, practice_library, app.state.coaching_provider, app.state.speech_provider, longitudinal_rules,
    ))
    return app


# Keep the public app on the agreed contract until the P2 and client contracts align.
app = create_app(enable_personalization=False)


