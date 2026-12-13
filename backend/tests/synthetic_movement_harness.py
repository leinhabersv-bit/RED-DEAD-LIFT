"""Synthetic-only adapter for exercising P2 in-process. Never register this as a route."""

import json
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from math import cos, radians, sin
from pathlib import Path
from threading import RLock
from typing import Literal
from uuid import UUID, uuid4

from app.movement.evidence import CaptureBinding, MeasuredEvidence, MovementAnalyzer, MovementEvidence
from app.movement.squat_kernel import PROTOCOL, Leg, PoseJoint, SquatFrame
from app.movement.synthetic_squat import SyntheticSquatAnalyzer
from app.personalization.assessment_evidence import AssessmentSafetyConflict, SquatAuthorization, SquatResult
from app.personalization.recommendation_schemas import AssessmentReference
from app.personalization.repository import InMemoryUserIntelligenceRepository
from app.personalization.safe_gate import SafeGate, SafetyRules
from app.personalization.schemas import Movement
from app.personalization.screening import AdaptiveScreening
from app.personalization.service import RecordNotFoundError
from app.personalization.sport_dna import SportDNA

HANDOFF = json.loads((Path(__file__).parents[2] / "docs/examples/p2-squat-handoff.json").read_text())
FIXTURE_CONFIDENCE = HANDOFF["seed"]["analysis"]["confidence"]
CYCLE = (160, 160, 160, 143, 130, 110, 103, 100, 101, 108, 120, 141, 160, 160, 160)
Fixture = Literal["complete_squat", "missing_landmarks"]
Acceptance = Literal["require_confidence", "fixture_confidence"]


def fixture_frames(fixture: Fixture) -> tuple[SquatFrame, ...]:
    if fixture == "missing_landmarks":
        return tuple(SquatFrame(index * 100, 1.6) for index in range(len(CYCLE)))
    if fixture != "complete_squat":
        raise ValueError("Unknown server fixture.")
    return tuple(
        SquatFrame(index * 100, 1.6, left=Leg(
            PoseJoint(0.5, 0.32, 1),
            PoseJoint(0.5, 0.5, 1),
            PoseJoint(0.5 + 0.18 * sin(radians(angle)) / 1.6, 0.5 - 0.18 * cos(radians(angle)), 1),
        ))
        for index, angle in enumerate(CYCLE)
    )


@dataclass(frozen=True, slots=True)
class Attempt:
    binding: CaptureBinding
    fixture: Fixture


class SyntheticMovementRepository(InMemoryUserIntelligenceRepository):
    """Share the fixture lock with P2's existing in-memory repository."""

    def __init__(self, *, acceptance: Acceptance = "require_confidence"):
        super().__init__()
        if acceptance not in ("require_confidence", "fixture_confidence"):
            raise ValueError("Unknown synthetic acceptance policy.")
        self._lock = RLock()  # P2 seed, read and safety checks also take this lock.
        self._screening = AdaptiveScreening(self, SafeGate(SafetyRules()), SportDNA())
        self._attempts: dict[UUID, Attempt] = {}
        self._committed: dict[UUID, MovementEvidence] = {}
        self._consented: set[UUID] = set()
        self._acceptance = acceptance

    @staticmethod
    def _reference(binding: CaptureBinding, analysis_id: UUID | None = None) -> AssessmentReference:
        return AssessmentReference(session_id=binding.session_id, safety_decision_id=binding.safety_decision_id,
                                   analysis_id=analysis_id, data_mode=binding.data_mode)

    def authorize_fixture(self, authorization: SquatAuthorization, *, consent: bool) -> None:
        with self._lock:
            self.seed_squat_evidence(authorization, None)
            if consent:
                self._consented.add(authorization.session_id)

    def _check_authority(self, binding: CaptureBinding, now: datetime) -> None:
        if binding.data_mode != "synthetic" or binding.movement != "squat" or binding.protocol != PROTOCOL:
            raise RecordNotFoundError("Synthetic capture unavailable.")
        evidence = self._screening.load_evidence(binding.owner_id, self._reference(binding))
        authorization = evidence.authorization
        conflict = evidence.safety_conflict(now)
        if conflict:
            raise AssessmentSafetyConflict(conflict)
        if binding.safety_revision != authorization.safety_revision:
            raise AssessmentSafetyConflict("stale_safety")
        if binding.session_id not in self._consented:
            raise AssessmentSafetyConflict("consent_required")
        if not authorization.created_at <= binding.capture_started_at <= binding.measured_at <= now < authorization.expires_at:
            raise AssessmentSafetyConflict("stale_safety")
        decision = self._screening.check(binding.owner_id, authorization.safety_intake)
        if decision.status not in ("eligible", "caution") or Movement.SQUAT not in decision.allowed_movements:
            raise AssessmentSafetyConflict("safety_paused")

    def register_attempt(self, authorization: SquatAuthorization, fixture: Fixture) -> UUID:
        """Called by fixture setup only, with a server-provisioned session."""
        frames = fixture_frames(fixture)
        with self._lock:
            now = datetime.now(UTC)
            binding = CaptureBinding(
                uuid4(), authorization.user_id, authorization.session_id, authorization.safety_decision_id,
                authorization.safety_revision, "squat", PROTOCOL, "side", authorization.data_mode,
                now - timedelta(milliseconds=frames[-1].timestamp_ms), now,
            )
            self._check_authority(binding, now)
            self._attempts[binding.attempt_id] = Attempt(binding, fixture)
            return binding.attempt_id

    def withdraw_consent(self, session_id: UUID) -> None:
        with self._lock:
            self._consented.discard(session_id)
            self.set_state(session_id, "revoked")

    def expire_fixture(self, session_id: UUID) -> None:
        with self._lock:
            self._authorizations[session_id] = self._authorizations[session_id].model_copy(
                update={"expires_at": datetime.now(UTC) - timedelta(seconds=1)},
            )

    def set_state(self, session_id: UUID, state: Literal["stopped", "revoked"]) -> None:
        with self._lock:
            self._authorizations[session_id] = self._authorizations[session_id].model_copy(update={"state": state})

    def produce(
        self, owner: UUID, attempt_id: UUID, *, analyzer: MovementAnalyzer[tuple[SquatFrame, ...]] | None = None,
    ) -> MovementEvidence:
        with self._lock:
            attempt = self._attempts.get(attempt_id)
            if attempt is None or attempt.binding.owner_id != owner:
                raise RecordNotFoundError("Synthetic capture unavailable.")
            self._check_authority(attempt.binding, datetime.now(UTC))
            prior = self._committed.get(attempt_id)
            if prior is not None:
                return prior

        analysis = (analyzer if analyzer is not None else SyntheticSquatAnalyzer()).analyze(
            attempt.binding, fixture_frames(attempt.fixture),
        )
        with self._lock:
            now = datetime.now(UTC)
            self._check_authority(attempt.binding, now)
            prior = self._committed.get(attempt_id)
            if prior is not None:
                return prior
            evidence = MovementEvidence(uuid4(), attempt.binding, now, analysis)
            authorization = self._authorizations[attempt.binding.session_id]
            self.seed_squat_evidence(authorization, self._project(evidence))
            self._committed[attempt_id] = evidence
            return evidence

    def _project(self, evidence: MovementEvidence) -> SquatResult:
        analysis, binding = evidence.analysis, evidence.capture
        if analysis.conditions.source != "synthetic_fixture" or analysis.confidence is not None:
            raise ValueError("Kernel evidence must be synthetic and uncalibrated.")
        accepted = isinstance(analysis, MeasuredEvidence) and self._acceptance == "fixture_confidence"
        reason = (None if accepted else "uncalibrated_confidence" if isinstance(analysis, MeasuredEvidence)
                  else analysis.reason)
        metrics = tuple(
            {"name": row.name, "side": row.side, "unit": row.unit, "value": row.value}
            for row in analysis.measurements if row.unit == "degrees"
        ) if accepted else ()
        repetitions = next((row.value for row in analysis.measurements if row.name == "completed_repetitions"), None) if accepted else None
        return SquatResult.model_validate({
            **self._reference(binding, evidence.analysis_id).model_dump(), "user_id": binding.owner_id,
            "movement": binding.movement, "view": binding.view,
            "measured_at": binding.measured_at, "analyzed_at": evidence.analyzed_at,
            "source": analysis.conditions.source, "model_version": analysis.conditions.model_version,
            "protocol": binding.protocol,
            # Required by P2 even with a null score. This tag advertises the fixture-only policy.
            "scoring_version": "fixture_confidence_only" if accepted else "unscored_v1",
            "outcome": "measured" if accepted else "abstained", "abstention_reason": reason,
            "confidence": FIXTURE_CONFIDENCE if accepted else None, "score": None,
            "repetitions": repetitions, "joint_metrics": metrics, "findings": None,
        })

    def reference(self, evidence: MovementEvidence) -> AssessmentReference:
        with self._lock:
            if self._committed.get(evidence.capture.attempt_id) != evidence:
                raise RecordNotFoundError("Synthetic evidence unavailable.")
            return self._reference(evidence.capture, evidence.analysis_id)
