from base64 import b64encode
from datetime import UTC, datetime
from hashlib import sha256
from typing import Literal, Self
from uuid import UUID

from fastapi import APIRouter, HTTPException, Response
from pydantic import ValidationError, model_validator
from starlette.concurrency import run_in_threadpool

from ..ai_providers.reliability import InvalidProviderResponse
from ..personalization.data_access import CurrentUserData
from ..personalization.recommendation_schemas import (
    Code, FindingCode, GuidanceRequest, GuidanceResponse, PracticeLibrary, Recommendation,
)
from ..personalization.recommendations import Evaluation, MovementGuidance
from ..personalization.router import UserIntelligenceRoute
from ..personalization.safe_gate import SafeGate
from ..personalization.schemas import Schema, SymptomText
from ..longitudinal.analysis import LongitudinalRules
from ..personalization.screening import AdaptiveScreening
from ..personalization.sport_dna import SportDNA
from .adaption.provider import (
    CoachingInput, CoachingOption, CoachingProvider, CoachingTask, Language, deterministic_output, validate_selection,
)
from .coaching_content import (
    assessment_text, finding_language, no_guidance_text, practice_text, question_intent, recommendation_text,
    safety_text, stop_text,
)
from .conversations import Conversations
from .elevenlabs.provider import ElevenLabsSpeech
from .transport import ProviderFailure, ProviderStatus


class CoachingExplanation(Schema):
    finding_code: FindingCode
    practice_id: Code
    text: str


class IntegrationGuidance(GuidanceResponse):
    language: Language
    visual_safety_message: str


class CoachResponse(IntegrationGuidance):
    source: Literal["adaption_ai", "mock", "deterministic_fallback", "safe_gate"]
    provider: ProviderStatus
    summary: str
    explanations: tuple[CoachingExplanation, ...] = ()


class CoachRecommendations(CoachResponse):
    recommendations: tuple[Recommendation, ...]


class SpeechRequest(GuidanceRequest):
    category: Literal["movement_instruction", "coaching_cue", "assessment_summary", "safety_message"]
    finding_code: FindingCode | None = None
    conversation_id: UUID | None = None

    @model_validator(mode="after")
    def use_one_context(self) -> Self:
        if self.conversation_id is not None and self.model_fields_set & {
            "session_id", "safety_decision_id", "analysis_id", "data_mode",
            "finding_id", "analysis", "safety_intake", "goal",
        }:
            raise ValueError("Supply either a conversation_id or a fresh guidance request.")
        return self


class SpeechResponse(IntegrationGuidance):
    status: Literal["audio", "text_fallback"]
    provider: ProviderStatus
    text: str
    audio_base64: str | None = None
    media_type: Literal["audio/mpeg"] | None = None
    reason: str | None = None
    retry_after_seconds: int | None = None


class ChatRequest(Schema):
    language: Language = "en"
    question: SymptomText
    context: GuidanceRequest | None = None
    conversation_id: UUID | None = None

    @model_validator(mode="after")
    def choose_turn(self) -> Self:
        if (self.context is None) == (self.conversation_id is None):
            raise ValueError("Supply either context for a new conversation or conversation_id for a follow-up.")
        return self


class ChatResponse(IntegrationGuidance):
    conversation_id: UUID
    status: Literal["answered", "restricted", "refused"]
    text: str


def guidance_fields(result: Evaluation, language: Language) -> dict:
    return {
        "safety": result.safety,
        "decision": result.decision,
        "language": language,
        "visual_safety_message": safety_text(result.safety, language),
    }


async def coach_result(
    result: Evaluation, task: CoachingTask, language: Language, provider: CoachingProvider,
    *, allow_provider: bool = True, operation_id: str | None = None,
) -> CoachResponse:
    fields = guidance_fields(result, language)
    if not result.matches:
        return CoachResponse(**fields, source="safe_gate", provider=provider.status, summary=no_guidance_text(result, language))
    context = CoachingInput(task=task, language=language, movement=result.decision.movement, options=tuple(
        CoachingOption(finding_code=match.recommendation.finding_code, practice_id=match.practice.id)
        for match in result.matches
    ))
    match_by_option = {(match.recommendation.finding_code, match.practice.id): match for match in result.matches}
    source = "safe_gate"
    status = provider.status
    output = deterministic_output(context)
    if result.safety.status == "eligible" and allow_provider:
        source = "deterministic_fallback" if status.state == "unconfigured" else (
            "mock" if status.state == "mock" else "adaption_ai"
        )
    if source in ("mock", "adaption_ai"):
        try:
            output = validate_selection(context, await provider.infer(context, operation_id=operation_id))
            if source == "adaption_ai":
                status = provider.status = ProviderStatus(provider="adaption_ai", state="available")
        except (ProviderFailure, InvalidProviderResponse, ValidationError) as error:
            code = error.code if isinstance(error, ProviderFailure) else "invalid_response"
            status = provider.status = ProviderStatus(provider="adaption_ai", state="degraded", reason=code)
            source = "deterministic_fallback"

    explanations = []
    for selection in output.selections:
        match = match_by_option[selection.finding_code, selection.practice_id]
        explanations.append(CoachingExplanation(
            finding_code=selection.finding_code, practice_id=selection.practice_id,
            text=recommendation_text(match, language, selection.emphasis),
        ))
    return CoachResponse(
        **fields, source=source, provider=status, explanations=tuple(explanations),
        summary=assessment_text(result, language),
    )


async def speech_result(
    result: Evaluation, data: SpeechRequest, provider: ElevenLabsSpeech, *, owner: UUID, allow_provider: bool = True,
) -> SpeechResponse:
    fields = guidance_fields(result, data.language)
    if data.category == "safety_message":
        text = fields["visual_safety_message"]
    elif not result.matches:
        return SpeechResponse(
            **fields, status="text_fallback", provider=provider.status,
            text=no_guidance_text(result, data.language),
            reason="guidance_unavailable" if allow_provider else "safety_changed",
        )
    elif data.category == "assessment_summary":
        text = assessment_text(result, data.language)
    else:
        match = next((match for match in result.matches
                      if data.finding_code is None or match.recommendation.finding_code == data.finding_code), None)
        if match is None:
            text = ("Esta observación no está disponible para la práctica." if data.language == "es"
                    else "This finding is unavailable for coaching.")
            return SpeechResponse(**fields, status="text_fallback", provider=provider.status,
                                  text=text, reason="finding_unavailable")
        if data.category == "coaching_cue":
            text = f"{finding_language(match, data.language).cue} {stop_text(data.language)}"
        else:
            text = practice_text(match, data.language)
            if text is None:
                return SpeechResponse(
                    **fields, status="text_fallback", provider=provider.status, reason="translation_unavailable",
                    text="Las instrucciones de esta práctica están disponibles en inglés.",
                )
    if result.safety.status == "caution" and data.category != "safety_message":
        text = f"{fields['visual_safety_message']} {text}"
    if not allow_provider or provider.status.state == "unconfigured":
        return SpeechResponse(
            **fields, status="text_fallback", provider=provider.status, text=text,
            reason=provider.status.reason if allow_provider else "safety_changed",
        )
    try:
        scope = data.conversation_id or data.session_id
        operation = f"{owner}:{scope}:{data.safety_decision_id}:{data.language}:{data.category}:{text}"
        audio = await provider.synthesize(text, operation_id=sha256(operation.encode()).hexdigest())
    except ProviderFailure as error:
        provider.executor.record_fallback("elevenlabs")
        status = provider.status = ProviderStatus(provider="elevenlabs", state="degraded", reason=error.code)
        return SpeechResponse(
            **fields, status="text_fallback", provider=status, text=text, reason=error.code,
            retry_after_seconds=error.retry_after_seconds,
        )
    status = provider.status = ProviderStatus(provider="elevenlabs", state="available")
    return SpeechResponse(
        **fields, status="audio", provider=status, text=text,
        audio_base64=b64encode(audio).decode("ascii"), media_type="audio/mpeg",
    )


def _capability_status(capability: str, status: ProviderStatus, checked_at: str) -> dict:
    if status.state in ("available", "configured", "mock"):
        availability = "available"
        failure = None
    elif status.state == "degraded":
        availability = "degraded"
        code = status.reason if status.reason in ("missing_credentials", "timeout", "rate_limited", "invalid_response", "unavailable") else "unavailable"
        failure = {
            "code": code,
            "retryable": code in ("timeout", "rate_limited", "unavailable"),
            "retry_after_seconds": None,
            "message": status.reason or "Provider degraded.",
        }
    else:
        availability = "unavailable"
        code = "missing_credentials" if status.reason in ("missing_api_key", "missing_model_id", "missing_voice_id") else "unavailable"
        failure = {
            "code": code,
            "retryable": False,
            "retry_after_seconds": None,
            "message": status.reason or "Provider unconfigured.",
        }
    return {
        "capability": capability,
        "provider_name": status.provider,
        "availability": availability,
        "checked_at": checked_at,
        "model_version": None,
        "failure": failure,
    }


def create_integration_router(
    safe_gate: SafeGate, sport_dna: SportDNA, library: PracticeLibrary,
    coach: CoachingProvider, speech: ElevenLabsSpeech, rules: LongitudinalRules | None = None,
) -> APIRouter:
    router = APIRouter(prefix="/api", tags=["External coaching and voice"], route_class=UserIntelligenceRoute)
    conversations = Conversations()

    def evaluate(access: CurrentUserData, data: GuidanceRequest) -> Evaluation:
        screening = AdaptiveScreening(access.repository, safe_gate, sport_dna, rules)
        return MovementGuidance(screening, library).evaluate(access.user_id, data)

    def evaluate_turn(access: CurrentUserData, conversation_id: UUID) -> Evaluation:
        conversation = conversations.get(conversation_id, access.user_id)
        if conversation is not None:
            current = evaluate(access, conversation.guidance)
            result = conversations.update(conversation_id, access.user_id, current)
            if result is not None:
                return result
        raise HTTPException(404, "Conversation unavailable. Start a new conversation with a fresh safety intake.",
                            headers={"Cache-Control": "no-store"})

    async def explain_current(
        access: CurrentUserData, data: GuidanceRequest, task: CoachingTask,
    ) -> tuple[Evaluation, CoachResponse]:
        result = await run_in_threadpool(evaluate, access, data)
        operation_id = None
        if result.matches and result.safety.status == "eligible" and data.session_id and data.analysis_id:
            # These references have already passed owner and safety checks in evaluate().
            operation = f"{access.user_id}:{data.session_id}:{data.analysis_id}:{task}:{data.language}:{data.finding_id}"
            operation_id = sha256(operation.encode()).hexdigest()
        explanation = await coach_result(result, task, data.language, coach, operation_id=operation_id)
        if result.matches and result.safety.status == "eligible":
            current = await run_in_threadpool(evaluate, access, data)
            if current != result:
                result = current
                explanation = await coach_result(result, task, data.language, coach, allow_provider=False)
        return result, explanation

    @router.post("/coach/explain")
    async def explain(data: GuidanceRequest, access: CurrentUserData, response: Response) -> CoachResponse:
        response.headers["Cache-Control"] = "no-store"
        _, explanation = await explain_current(access, data, "explain")
        return explanation

    @router.post("/coach/recommend")
    async def recommend(data: GuidanceRequest, access: CurrentUserData, response: Response) -> CoachRecommendations:
        response.headers["Cache-Control"] = "no-store"
        result, explanation = await explain_current(access, data, "recommend")
        return CoachRecommendations(
            **explanation.model_dump(), recommendations=tuple(match.recommendation for match in result.matches),
        )

    @router.post("/voice/speak", responses={404: {"description": "Conversation unavailable"}})
    async def speak(data: SpeechRequest, access: CurrentUserData, response: Response) -> SpeechResponse:
        response.headers["Cache-Control"] = "no-store"

        def current() -> Evaluation:
            if data.conversation_id is None:
                return evaluate(access, data)
            return evaluate_turn(access, data.conversation_id)

        result = await run_in_threadpool(current)
        rendered = await speech_result(result, data, speech, owner=access.user_id)
        if result.matches or rendered.status == "audio":
            rechecked = await run_in_threadpool(current)
            if rechecked != result:
                return await speech_result(rechecked, data, speech, owner=access.user_id, allow_provider=False)
        return rendered

    @router.post("/voice/chat", responses={404: {"description": "Conversation unavailable"}})
    def chat(data: ChatRequest, access: CurrentUserData, response: Response) -> ChatResponse:
        response.headers["Cache-Control"] = "no-store"
        if data.context is not None:
            result = evaluate(access, data.context)
            conversation_id = conversations.start(access.user_id, data.context, result)
        else:
            conversation_id = data.conversation_id
            result = evaluate_turn(access, conversation_id)
        language = data.language
        fields = guidance_fields(result, language)
        intent = question_intent(data.question, language)
        if intent == "unsupported":
            text = (
                "Puedo explicar las observaciones, las indicaciones y las restricciones de la evaluación. "
                "Para un diagnóstico o una autorización médica, consulta a un profesional de la salud."
                if language == "es" else
                "I can explain assessment observations, coaching cues, and restrictions. "
                "Ask a qualified healthcare professional for a diagnosis or medical clearance."
            )
            return ChatResponse(**fields, conversation_id=conversation_id, status="refused", text=text)
        if intent == "safety":
            return ChatResponse(**fields, conversation_id=conversation_id, status="answered", text=fields["visual_safety_message"])
        if not result.matches:
            return ChatResponse(**fields, conversation_id=conversation_id, status="restricted", text=no_guidance_text(result, language))
        if intent == "recommendation":
            text = " ".join(recommendation_text(match, language) for match in result.matches)
        elif intent == "cue":
            text = f"{finding_language(result.matches[0], language).cue} {stop_text(language)}"
        else:
            text = assessment_text(result, language)
        return ChatResponse(**fields, conversation_id=conversation_id, status="answered", text=text)

    @router.get("/integrations/status")
    def integration_status(access: CurrentUserData, response: Response) -> dict:
        _ = access.user_id
        response.headers["Cache-Control"] = "no-store"
        checked_at = datetime.now(UTC).isoformat().replace("+00:00", "Z")
        data_mode = "mock" if coach.status.state == "mock" else "real"
        return {
            "capabilities": [
                _capability_status("coaching_explanation", coach.status, checked_at),
                _capability_status("coaching_recommendation", coach.status, checked_at),
                _capability_status("text_to_speech", speech.status, checked_at),
                _capability_status("conversational_coaching", coach.status, checked_at),
            ],
            "data_mode": data_mode,
        }

    return router
