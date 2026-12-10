from base64 import b64encode
from typing import Literal, Self
from uuid import UUID

from fastapi import APIRouter, HTTPException, Response
from pydantic import ValidationError, model_validator
from starlette.concurrency import run_in_threadpool

from ..personalization.data_access import CurrentUserData
from ..personalization.recommendation_schemas import (
    Code, FindingCode, GuidanceRequest, GuidanceResponse, PracticeLibrary, Recommendation,
)
from ..personalization.recommendations import Evaluation, MovementGuidance
from ..personalization.router import UserIntelligenceRoute
from ..personalization.safe_gate import SafeGate
from ..personalization.schemas import Schema, SymptomText
from ..personalization.screening import AdaptiveScreening
from ..personalization.sport_dna import SportDNA
from .adaption.provider import (
    CoachingInput, CoachingOption, CoachingOutput, CoachingProvider, CoachingTask, Language, deterministic_output,
)
from .coaching_content import (
    assessment_text, finding_language, no_guidance_text, practice_text, question_intent, recommendation_text,
    safety_text, stop_text,
)
from .conversations import Conversations
from .elevenlabs.provider import ElevenLabsSpeech
from .transport import ProviderFailure, ProviderStatus


class CoachRequest(GuidanceRequest):
    language: Language = "en"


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


class SpeechRequest(CoachRequest):
    category: Literal["movement_instruction", "coaching_cue", "assessment_summary", "safety_message"]
    finding_code: FindingCode | None = None
    session_id: UUID | None = None

    @model_validator(mode="after")
    def use_one_context(self) -> Self:
        if self.session_id is not None and self.model_fields_set & {"analysis", "safety_intake"}:
            raise ValueError("Supply either conversation session_id or a fresh guidance request.")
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
    session_id: UUID | None = None

    @model_validator(mode="after")
    def choose_turn(self) -> Self:
        if (self.context is None) == (self.session_id is None):
            raise ValueError("Supply either context for a new conversation or session_id for a follow-up.")
        return self


class ChatResponse(IntegrationGuidance):
    session_id: UUID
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
    if result.safety.status == "eligible":
        source = "mock" if status.state == "mock" else "adaption_ai"
        try:
            proposed = CoachingOutput.model_validate(await provider.infer(context))
            chosen = {(selection.finding_code, selection.practice_id) for selection in proposed.selections}
            if len(chosen) != len(proposed.selections) or chosen != match_by_option.keys():
                raise ProviderFailure("invalid_response")
            output = proposed
            if source == "adaption_ai":
                status = provider.status = ProviderStatus(provider="adaption_ai", state="available")
        except (ProviderFailure, ValidationError) as error:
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


async def speech_result(result: Evaluation, data: SpeechRequest, provider: ElevenLabsSpeech) -> SpeechResponse:
    fields = guidance_fields(result, data.language)
    if data.category == "safety_message":
        text = fields["visual_safety_message"]
    elif not result.matches:
        return SpeechResponse(
            **fields, status="text_fallback", provider=provider.status,
            text=no_guidance_text(result, data.language), reason="guidance_unavailable",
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
    if provider.status.state == "unconfigured":
        return SpeechResponse(
            **fields, status="text_fallback", provider=provider.status, text=text, reason=provider.status.reason,
        )
    try:
        audio = await provider.synthesize(text)
    except ProviderFailure as error:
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


def create_integration_router(
    safe_gate: SafeGate, sport_dna: SportDNA, library: PracticeLibrary,
    coach: CoachingProvider, speech: ElevenLabsSpeech,
) -> APIRouter:
    router = APIRouter(prefix="/api", tags=["External coaching and voice"], route_class=UserIntelligenceRoute)
    conversations = Conversations()

    def evaluate(access: CurrentUserData, data: GuidanceRequest) -> Evaluation:
        screening = AdaptiveScreening(access.repository, safe_gate, sport_dna)
        return MovementGuidance(screening, library).evaluate(access.user_id, data)

    def evaluate_turn(access: CurrentUserData, session_id: UUID) -> Evaluation:
        session = conversations.get(session_id, access.user_id)
        if session is not None:
            current = evaluate(access, session.guidance)
            result = conversations.update(session_id, access.user_id, current)
            if result is not None:
                return result
        raise HTTPException(404, "Conversation unavailable. Start a new conversation with a fresh safety intake.",
                            headers={"Cache-Control": "no-store"})

    @router.post("/coach/explain")
    async def explain(data: CoachRequest, access: CurrentUserData, response: Response) -> CoachResponse:
        response.headers["Cache-Control"] = "no-store"
        result = await run_in_threadpool(evaluate, access, data)
        return await coach_result(result, "explain", data.language, coach)

    @router.post("/coach/recommend")
    async def recommend(data: CoachRequest, access: CurrentUserData, response: Response) -> CoachRecommendations:
        response.headers["Cache-Control"] = "no-store"
        result = await run_in_threadpool(evaluate, access, data)
        explanation = await coach_result(result, "recommend", data.language, coach)
        return CoachRecommendations(
            **explanation.model_dump(), recommendations=tuple(match.recommendation for match in result.matches),
        )

    @router.post("/voice/speak", responses={404: {"description": "Conversation unavailable"}})
    async def speak(data: SpeechRequest, access: CurrentUserData, response: Response) -> SpeechResponse:
        response.headers["Cache-Control"] = "no-store"
        if data.session_id is None:
            result = await run_in_threadpool(evaluate, access, data)
        else:
            result = await run_in_threadpool(evaluate_turn, access, data.session_id)
        return await speech_result(result, data, speech)

    @router.post("/voice/chat", responses={404: {"description": "Conversation unavailable"}})
    def chat(data: ChatRequest, access: CurrentUserData, response: Response) -> ChatResponse:
        response.headers["Cache-Control"] = "no-store"
        if data.context is not None:
            result = evaluate(access, data.context)
            session_id = conversations.start(access.user_id, data.context, result)
        else:
            session_id = data.session_id
            result = evaluate_turn(access, session_id)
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
            return ChatResponse(**fields, session_id=session_id, status="refused", text=text)
        if intent == "safety":
            return ChatResponse(**fields, session_id=session_id, status="answered", text=fields["visual_safety_message"])
        if not result.matches:
            return ChatResponse(**fields, session_id=session_id, status="restricted", text=no_guidance_text(result, language))
        if intent == "recommendation":
            text = " ".join(recommendation_text(match, language) for match in result.matches)
        elif intent == "cue":
            text = f"{finding_language(result.matches[0], language).cue} {stop_text(language)}"
        else:
            text = assessment_text(result, language)
        return ChatResponse(**fields, session_id=session_id, status="answered", text=text)

    return router
