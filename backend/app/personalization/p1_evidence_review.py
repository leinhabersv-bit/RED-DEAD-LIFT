"""Private descriptive adapter for selected metrics from the frozen P1 revision."""

from dataclasses import dataclass, field
from datetime import datetime
from types import MappingProxyType
from typing import Annotated, Literal
from uuid import UUID

from pydantic import AwareDatetime, Field, StrictInt, model_validator

from .assessment_evidence import SafetyRevision
from .schemas import Movement, Schema, ShortText
from .screening_schemas import SafetyDecision

P1_REVISION = "06d3f4df4b2a269b43b56a24c3fb19e68fa027eb"
DEFINITION_VERSION = "1.0.0"
ObservationKind = Literal["observed", "derived", "forecast", "hypothetical", "abstained"]
AnatomicalSide = Literal["left", "right"]
PositiveRevision = Annotated[StrictInt, Field(ge=1)]
FiniteMeasurement = Annotated[float, Field(strict=True, allow_inf_nan=False)]
Provenance = Annotated[tuple[UUID, ...], Field(min_length=1, max_length=64)]


@dataclass(frozen=True, slots=True)
class ReviewMetric:
    unit: str
    side_required: bool


@dataclass(frozen=True, slots=True)
class ReviewProtocol:
    name: str
    metrics: MappingProxyType


# Deliberately selected scalar definitions, rather than a claim to implement
# all frozen P1 registry fields or a mapping to the Block A squat protocol.
PROTOCOLS = MappingProxyType({
    Movement.SQUAT: ReviewProtocol("side_unloaded_squat_v1", MappingProxyType({
        "projected_knee_angle_min": ReviewMetric("degrees", True),
        "repetition_duration": ReviewMetric("milliseconds", True),
    })),
    Movement.LUNGE: ReviewProtocol("side_unloaded_lunge_v1", MappingProxyType({
        "lead_knee_min": ReviewMetric("degrees", True),
        "repetition_duration": ReviewMetric("milliseconds", True),
    })),
    Movement.RUNNING: ReviewProtocol("side_running_v1", MappingProxyType({
        "stance_duration": ReviewMetric("milliseconds", True),
        "cycle_duration": ReviewMetric("milliseconds", True),
    })),
    Movement.JUMP: ReviewProtocol("side_jump_v1", MappingProxyType({
        "flight_duration": ReviewMetric("milliseconds", False),
        "knee_flexion_at_landing": ReviewMetric("degrees", True),
    })),
    Movement.DEADLIFT: ReviewProtocol("side_unloaded_deadlift_v1", MappingProxyType({
        "hip_angle_min": ReviewMetric("degrees", True),
        "repetition_duration": ReviewMetric("milliseconds", True),
    })),
})


class ReviewReference(Schema):
    reference_id: UUID
    revision: PositiveRevision
    metric: ShortText
    definition_version: ShortText
    side: AnatomicalSide | None
    contributor_ids: Provenance
    created_at: AwareDatetime


class FrozenEvidence(Schema):
    """Server-only proposed envelope. Neither a browser nor a provider payload."""

    subject_id: UUID
    session_id: UUID
    attempt_id: UUID
    safety_decision_id: UUID
    safety_revision: SafetyRevision
    consent_revision: PositiveRevision
    movement: Movement
    protocol: ShortText
    data_mode: Literal["synthetic"]
    view: Literal["side"]
    producer_revision: Literal["06d3f4df4b2a269b43b56a24c3fb19e68fa027eb"]
    evidence_id: ShortText
    definition_version: ShortText
    algorithm_version: ShortText
    model_version: ShortText
    kind: ObservationKind
    metric: ShortText | None = None
    unit: ShortText | None = None
    side: AnatomicalSide | None = None
    value: FiniteMeasurement | None = None
    abstention_reason: ShortText | None = None
    observation_ids: Provenance
    captured_at: AwareDatetime
    available_at: AwareDatetime
    reference: ReviewReference | None = None
    confidence: None = None

    @model_validator(mode="after")
    def validate_shape(self):
        if len(set(self.observation_ids)) != len(self.observation_ids) or any(not x.int for x in self.observation_ids):
            raise ValueError("Evidence must identify distinct source observations.")
        if self.kind == "abstained":
            if not self.abstention_reason or any(value is not None for value in (
                self.metric, self.unit, self.side, self.value, self.reference,
            )):
                raise ValueError("Abstention requires a reason and carries no measurement.")
        elif self.abstention_reason or any(value is None for value in (self.metric, self.unit, self.value)):
            raise ValueError("A descriptive observation requires a measurement definition, units and value.")
        return self


class ReviewSource(Schema):
    evidence_id: ShortText
    kind: ObservationKind
    algorithm_version: ShortText
    model_version: ShortText
    observation_ids: Provenance


class ReviewAuthority(Schema):
    """Current synthetic context supplied by an authorized internal evaluator."""

    subject_id: UUID
    session_id: UUID
    attempt_id: UUID
    safety_decision_id: UUID
    safety_revision: SafetyRevision
    consent_revision: PositiveRevision | None
    movement: Movement
    protocol: ShortText
    state: Literal["active", "stopped", "revoked"]
    capture_started_at: AwareDatetime
    expires_at: AwareDatetime
    safety: SafetyDecision
    observation_ids: Provenance
    sources: Annotated[tuple[ReviewSource, ...], Field(min_length=1, max_length=128)]
    reviewed_side: AnatomicalSide | None = None
    reference: ReviewReference | None = None


@dataclass(frozen=True, slots=True)
class EvidenceReview:
    status: Literal["descriptive_only", "withheld"]
    reason: str
    descriptive_evidence: FrozenEvidence | None = None
    coaching_authorized: Literal[False] = field(default=False, init=False)
    completion_authorized: Literal[False] = field(default=False, init=False)
    practice_eligible: Literal[False] = field(default=False, init=False)


def review_evidence(
    evidence: FrozenEvidence, authority: ReviewAuthority, *, now: datetime, require_reference: bool = False,
) -> EvidenceReview:
    if now.utcoffset() is None:
        raise ValueError("A timezone-aware review time is required.")
    if evidence.subject_id != authority.subject_id:
        return EvidenceReview("withheld", "subject_mismatch")
    if (evidence.session_id, evidence.attempt_id, evidence.safety_decision_id) != (
        authority.session_id, authority.attempt_id, authority.safety_decision_id,
    ):
        return EvidenceReview("withheld", "capture_reference_mismatch")
    if authority.state != "active" or not authority.capture_started_at <= now < authority.expires_at:
        return EvidenceReview("withheld", "capture_inactive_or_expired")
    if authority.safety.status not in ("eligible", "caution") or authority.movement not in authority.safety.allowed_movements:
        return EvidenceReview("withheld", "safety_hold")
    if authority.consent_revision is None or evidence.consent_revision != authority.consent_revision:
        return EvidenceReview("withheld", "consent_unavailable_or_changed")
    if evidence.safety_revision != authority.safety_revision:
        return EvidenceReview("withheld", "safety_revision_changed")
    protocol = PROTOCOLS[evidence.movement]
    if evidence.movement != authority.movement or evidence.protocol != protocol.name or authority.protocol != protocol.name:
        return EvidenceReview("withheld", "incompatible_movement_protocol")
    if evidence.definition_version != DEFINITION_VERSION:
        return EvidenceReview("withheld", "unsupported_definition_version")
    if not authority.capture_started_at <= evidence.captured_at <= evidence.available_at <= now:
        return EvidenceReview("withheld", "invalid_evidence_time")
    if not set(evidence.observation_ids).issubset(authority.observation_ids):
        return EvidenceReview("withheld", "source_ancestry_mismatch")
    sources = tuple(source for source in authority.sources if source.evidence_id == evidence.evidence_id)
    if len(sources) != 1 or (
        sources[0].kind, sources[0].algorithm_version, sources[0].model_version, set(sources[0].observation_ids),
    ) != (evidence.kind, evidence.algorithm_version, evidence.model_version, set(evidence.observation_ids)):
        return EvidenceReview("withheld", "source_metadata_mismatch")
    if evidence.kind in ("forecast", "hypothetical", "abstained"):
        return EvidenceReview("withheld", f"{evidence.kind}_evidence_unavailable_for_review")
    definition = protocol.metrics.get(evidence.metric)
    if definition is None or definition.unit != evidence.unit:
        return EvidenceReview("withheld", "unsupported_metric_or_unit")
    if definition.side_required:
        if evidence.side is None or evidence.side != authority.reviewed_side:
            return EvidenceReview("withheld", "anatomical_side_mismatch")
    elif evidence.side is not None:
        return EvidenceReview("withheld", "unsupported_side_for_metric")
    if evidence.value is None or evidence.value < 0 or (evidence.unit == "degrees" and evidence.value > 180):
        return EvidenceReview("withheld", "unsupported_measurement_value")
    reference = evidence.reference
    if require_reference and reference is None:
        return EvidenceReview("withheld", "reference_required")
    if reference is not None and (
        reference != authority.reference or reference.created_at >= evidence.captured_at
        or reference.metric != evidence.metric or reference.definition_version != evidence.definition_version
        or reference.side != evidence.side or len(set(reference.contributor_ids)) != len(reference.contributor_ids)
        or any(not item.int for item in reference.contributor_ids)
        or set(reference.contributor_ids).intersection(authority.observation_ids)
    ):
        return EvidenceReview("withheld", "incompatible_reference_or_ancestry")
    return EvidenceReview("descriptive_only", "calibrated_confidence_unavailable", evidence)
