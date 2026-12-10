from dataclasses import dataclass, replace
from threading import Lock
from time import monotonic
from uuid import UUID, uuid4

from ..personalization.recommendation_schemas import GuidanceRequest
from ..personalization.recommendations import FINDING_LANGUAGE, Evaluation
from ..personalization.safe_gate import ALL_MOVEMENTS, STATUS_ORDER, make_decision, urgent_decision
from ..personalization.screening_schemas import SafetyDecision


@dataclass(frozen=True)
class Conversation:
    owner: UUID
    guidance: GuidanceRequest
    expires_at: float
    result: Evaluation


def preserve_safety(previous: SafetyDecision, current: SafetyDecision) -> SafetyDecision:
    if current == previous:
        return current
    urgent = tuple(
        code for safety in (previous, current) if safety.status == "urgent" for code in safety.reason_codes
    )
    if urgent:
        return urgent_decision(tuple(dict.fromkeys(urgent)))
    strictest = max((current, previous), key=lambda decision: STATUS_ORDER.index(decision.status))
    if strictest.status == "consult":
        return strictest
    restrictions = {
        movement: tuple(sorted(set(previous.movement_restriction_reasons.get(movement, ()))
                               | set(current.movement_restriction_reasons.get(movement, ()))))
        for movement in dict.fromkeys((*previous.restricted_movements, *current.restricted_movements))
    }
    codes = {code for safety in (previous, current) if safety.status == "caution" for code in safety.reason_codes}
    if restrictions.keys() == ALL_MOVEMENTS:
        return make_decision(
            "consult", ("no_movements_available", *sorted(codes)),
            "Pause screening. Discuss your symptoms or restrictions with a qualified healthcare professional.",
        )
    return strictest.model_copy(update={
        "reason_codes": tuple(sorted(codes)) if codes else strictest.reason_codes,
        "allowed_movements": tuple(movement for movement in strictest.allowed_movements if movement not in restrictions),
        "restricted_movements": tuple(restrictions),
        "movement_restriction_reasons": restrictions,
    })


def restrict_turn(previous: Evaluation, current: Evaluation) -> Evaluation:
    safety = preserve_safety(previous.safety, current.safety)
    movement = current.decision.movement
    if safety.status in ("consult", "urgent") or (movement is not None and movement not in safety.allowed_movements):
        paused = safety.status in ("consult", "urgent")
        return Evaluation(safety, current.decision.model_copy(update={
            "status": "blocked",
            "reason_code": "safety_paused" if paused else "movement_restricted",
            "message": ("Movement guidance is paused. Follow the safety message." if paused
                        else "SAFE-GATE restricted the assessed movement."),
            "sport_context": None,
        }), ())
    previous_matches = {(match.recommendation.finding_code, match.practice.id) for match in previous.matches}
    matches = tuple(
        match for match in current.matches
        if (match.recommendation.finding_code, match.practice.id) in previous_matches
        and match.practice.required_movements.issubset(safety.allowed_movements)
    )
    if not matches and current.matches:
        return Evaluation(safety, current.decision.model_copy(update={
            "status": "no_matching_practice",
            "reason_code": "conversation_practice_restricted",
            "message": "Practice remains unavailable in this conversation. Run a new safety check before starting again.",
        }), ())
    return Evaluation(safety, current.decision, matches)


class Conversations:
    def __init__(self, lifetime_seconds: float = 1200, capacity: int = 1000):
        self.lifetime_seconds = lifetime_seconds
        self.capacity = capacity
        self.records: dict[UUID, Conversation] = {}
        self.lock = Lock()

    def start(self, owner: UUID, guidance: GuidanceRequest, result: Evaluation) -> UUID:
        analysis = guidance.analysis
        if analysis:
            analysis = analysis.model_copy(update={
                "phase": None, "metrics": None, "forecast": None,
                "reps": min(analysis.reps, 2) if analysis.reps is not None else None,
                "findings": tuple(finding for finding in analysis.findings or () if finding.code in FINDING_LANGUAGE),
            })
            guidance = guidance.model_copy(update={"analysis": analysis})
        with self.lock:
            now = monotonic()
            self.records = {key: record for key, record in self.records.items() if record.expires_at > now}
            if len(self.records) >= self.capacity:
                del self.records[next(iter(self.records))]
            session_id = uuid4()
            self.records[session_id] = Conversation(owner, guidance, now + self.lifetime_seconds, result)
            return session_id

    def get(self, session_id: UUID, owner: UUID) -> Conversation | None:
        with self.lock:
            return self._active(session_id, owner)

    def update(self, session_id: UUID, owner: UUID, result: Evaluation) -> Evaluation | None:
        with self.lock:
            record = self._active(session_id, owner)
            if not record:
                return None
            result = restrict_turn(record.result, result)
            self.records[session_id] = replace(record, result=result)
            return result

    def _active(self, session_id: UUID, owner: UUID) -> Conversation | None:
        record = self.records.get(session_id)
        if record and record.expires_at <= monotonic():
            del self.records[session_id]
            return None
        return record if record and record.owner == owner else None
