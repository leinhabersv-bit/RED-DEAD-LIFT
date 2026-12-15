"""Private Block D acceptance service. Synthesis requires an injected mock transport."""

from dataclasses import dataclass, field
from datetime import UTC
from hashlib import sha256
from threading import Lock
from time import monotonic
from typing import Literal
from uuid import UUID, uuid4

import httpx
from pydantic import SecretStr, ValidationError
from starlette.concurrency import run_in_threadpool

from ..ai_providers.config import ProviderSettings
from ..ai_providers.reliability import ProviderExecutor
from ..ai_providers.safety import CoachingContext, CoachingRevision
from ..ai_providers.voice import ApprovedVoiceLine, ElevenLabsVoice
from ..personalization.assessment_evidence import AssessmentEvidence, AssessmentSafetyConflict
from ..personalization.data_access import UserDataAccess
from ..personalization.recommendation_schemas import AssessmentReference, PracticeLibrary
from ..personalization.repository import RepositoryUnavailableError
from ..personalization.safe_gate import SafeGate
from ..personalization.screening import AdaptiveScreening
from ..personalization.service import RecordNotFoundError
from ..personalization.sport_dna import SportDNA
from ..schemas.contracts import EligibleDecision, MovementAnalysis
from .adaption.evidence_review import Lane, PreparedReview
from .adaption.review_delivery import UnverifiedDelivery, _resolve
from .coaching_content import question_intent, recommendation_text, safety_text, stop_text

type Locale = Literal["en", "es"]
type Snapshot = tuple[AssessmentEvidence, PreparedReview]
AUTHORITY_ERRORS = (
    UnverifiedDelivery, ValidationError, RecordNotFoundError, RepositoryUnavailableError,
    AssessmentSafetyConflict, PermissionError, httpx.RequestError, TimeoutError,
)
MAX_TURNS = 128


@dataclass(frozen=True, slots=True)
class Turn:
    status: Literal["text", "mock_audio", "withheld", "restart", "busy", "duplicate", "refused"]
    intent: str | None = None
    text: str | None = field(default=None, repr=False)
    audio: bytes | None = field(default=None, repr=False)
    cue_id: str | None = None
    practice_ids: tuple[str, ...] = ()


@dataclass(slots=True)
class Context:
    owner: UUID
    reference: AssessmentReference
    attempt_id: UUID
    lane: Lane
    snapshot: Snapshot = field(repr=False)
    expires_at: float
    voice_opt_in: bool
    seen: set[UUID] = field(default_factory=set)
    active_turn: UUID | None = None


LIMITS = {
    "en": "This synthetic assessment does not establish medical recovery or clearance.",
    "es": "Esta evaluación sintética no determina la recuperación ni la autorización médica.",
}
PROGRESS = {
    "en": "A comparable, authorized prior measurement is unavailable in this conversation.",
    "es": "Esta conversación no dispone de una medición anterior comparable y autorizada.",
}
SAFETY_CUE = {locale: ApprovedVoiceLine(stop_text(locale)) for locale in ("en", "es")}


def _answer(snapshot: Snapshot, question: str, locale: Locale) -> Turn:
    row, prepared = snapshot
    normalized = " ".join(question.casefold().strip("¿?¡!. ").split())
    if normalized == ("how has my movement changed" if locale == "en" else "cómo ha cambiado mi movimiento"):
        return Turn("text", "progress", PROGRESS[locale])
    if normalized == ("what are the assessment limitations" if locale == "en" else "cuáles son los límites de la evaluación"):
        return Turn("text", "limitations", LIMITS[locale])
    intent = question_intent(question, locale)
    if intent == "safety":
        return Turn("text", intent, safety_text(prepared.safety_snapshot, locale))
    if intent == "observation" and prepared.local_descriptions:
        if locale == "en":
            text = " ".join(text for _, text in prepared.local_descriptions)
        else:
            sides = {"left": "izquierda", "right": "derecha"}
            values = {(metric.name, metric.side): metric.value for metric in row.analysis.joint_metrics}
            text = " ".join(
                f"Flexión de rodilla registrada en la sentadilla sintética: "
                f"{values[option.metric, option.side]:.6g} grados ({sides[option.side]})."
                for option in prepared.request.options
            )
        return Turn("text", intent, text)
    if intent == "recommendation" and prepared.matches:
        return Turn("text", intent,
                    " ".join(recommendation_text(match, locale) for match in prepared.matches),
                    practice_ids=tuple(match.practice.id for match in prepared.matches))
    if intent == "cue" and prepared.matches:
        return Turn("text", intent, SAFETY_CUE[locale].text, cue_id="stop_on_symptoms")
    if intent == "observation" and prepared.matches:
        return Turn("text", intent, LIMITS[locale])
    return Turn("refused", intent, LIMITS[locale])


def _voice_context(snapshot: Snapshot) -> CoachingContext:
    row, prepared = snapshot
    analysis = row.analysis
    authority = prepared.authority
    safety = EligibleDecision(
        id=str(authority.decision_id), status="eligible", assessed_at=analysis.analyzed_at.astimezone(UTC).isoformat().replace("+00:00", "Z"),
        session_id=str(authority.session_id), permitted_movements=["squat"], restricted_movements=[],
        restrictions=[], reasons=["Current synthetic squat is eligible."], referral=None, alert=None,
        critical_information_complete=True, data_mode="synthetic",
    )
    measured = MovementAnalysis(
        movement="squat", session_id=str(authority.session_id), analysis_id=str(analysis.analysis_id),
        analyzed_at=analysis.analyzed_at.astimezone(UTC).isoformat().replace("+00:00", "Z"), data_mode="synthetic",
        outcome="measured", confidence=analysis.confidence, score=None, repetitions=None, phases=[], angles=[],
        findings=[], stability=None, baseline=None, exposure=[], cross_movement=None, suggestions=[], ghost=None,
    )
    return CoachingContext(safety, measured, "squat")


class OfflineCoaching:
    def __init__(
        self, safe_gate: SafeGate, sport_dna: SportDNA, library: PracticeLibrary, *,
        transport: httpx.MockTransport | None = None, executor: ProviderExecutor | None = None,
        lifetime: float = 1200, capacity: int = 1000,
    ):
        if transport is not None and not isinstance(transport, httpx.MockTransport):
            raise ValueError("Offline coaching requires a mock transport.")
        if lifetime <= 0 or capacity < 1:
            raise ValueError("Conversation lifetime and capacity must be positive.")
        self._rules = (safe_gate, sport_dna)
        self._library = library
        self._lifetime = lifetime
        self._capacity = capacity
        self._lock = Lock()
        self._records: dict[UUID, Context] = {}
        self._voice = None if transport is None else ElevenLabsVoice(
            ProviderSettings("elevenlabs", True, SecretStr("offline-fixture"), max_retries=0,
                             model_id="fixture_model", voice_id="fixture_voice"),
            executor if executor is not None else ProviderExecutor(),
            {"stop_" + locale: line for locale, line in SAFETY_CUE.items()},
            allow_synthesis=True, transport=transport,
        )

    def _read(self, access, reference, attempt_id, lane) -> Snapshot:
        return _resolve(access, AdaptiveScreening(access.repository, *self._rules),
                        self._library, reference, attempt_id, lane, "en")

    def start(
        self, access: UserDataAccess, reference: AssessmentReference, attempt_id: UUID,
        *, movement: str, lane: Lane, voice_opt_in: bool = False,
    ) -> UUID | None:
        if movement != "squat" or reference.data_mode != "synthetic" or reference.analysis_id is None:
            return None
        try:
            snapshot = self._read(access, reference, attempt_id, lane)
        except AUTHORITY_ERRORS:
            return None
        with self._lock:
            now = monotonic()
            self._records = {key: value for key, value in self._records.items() if now < value.expires_at}
            if len(self._records) >= self._capacity:
                return None
            key = uuid4()
            self._records[key] = Context(access.user_id, reference, attempt_id, lane, snapshot,
                                         now + self._lifetime, voice_opt_in is True)
            return key

    def invalidate(self, access: UserDataAccess, conversation_id: UUID) -> None:
        """Stop or withdraw voice opt-in. A fresh conversation requires an explicit choice."""
        with self._lock:
            record = self._records.get(conversation_id)
            if record and record.owner == access.user_id:
                del self._records[conversation_id]

    def _active(self, key: UUID, record: Context) -> bool:
        with self._lock:
            return self._records.get(key) is record and monotonic() < record.expires_at

    async def turn(
        self, access: UserDataAccess, conversation_id: UUID, reference: AssessmentReference,
        request_id: UUID, question: str, *, locale: str, want_audio: bool = False,
    ) -> Turn:
        if locale not in ("en", "es") or not 1 <= len(question) <= 400:
            return Turn("refused")
        with self._lock:
            record = self._records.get(conversation_id)
            if (record is None or record.owner != access.user_id or record.reference != reference
                    or monotonic() >= record.expires_at):
                return Turn("restart")
            if request_id in record.seen:
                return Turn("duplicate")
            if record.active_turn is not None:
                return Turn("busy")
            if len(record.seen) >= MAX_TURNS:
                del self._records[conversation_id]
                return Turn("restart")
            record.seen.add(request_id)
            record.active_turn = request_id
        try:
            initial = await run_in_threadpool(self._read, access, reference, record.attempt_id, record.lane)
            if initial != record.snapshot or not self._active(conversation_id, record):
                raise UnverifiedDelivery
            output = _answer(initial, question, locale)
            if (want_audio and record.voice_opt_in and self._voice and output.cue_id
                    and initial[1].safety_snapshot.status == "eligible"):
                operation_id = sha256(f"{conversation_id}:{request_id}".encode()).hexdigest()
                revision = CoachingRevision("current", lambda: "current" if self._active(conversation_id, record) else None)
                result = await self._voice.synthesize(_voice_context(initial), "stop_" + locale,
                                                      operation_id=operation_id, revision=revision)
                if result.ok and result.value:
                    output = Turn("mock_audio", output.intent, output.text, result.value, output.cue_id)
            current = await run_in_threadpool(self._read, access, reference, record.attempt_id, record.lane)
            if current != initial or not self._active(conversation_id, record):
                raise UnverifiedDelivery
            return output
        except AUTHORITY_ERRORS:
            self.invalidate(access, conversation_id)
            return Turn("withheld")
        finally:
            with self._lock:
                record.active_turn = None
