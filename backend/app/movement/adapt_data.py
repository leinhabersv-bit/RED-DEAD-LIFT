"""Minimal, private projection for approved synthetic ADAPT-DATA cases."""

from collections.abc import Mapping, Sequence
from dataclasses import dataclass, field
from datetime import datetime
from hashlib import sha256
import re
from typing import Literal
from uuid import UUID

from .bio_memory import HistoryObservation, utc_instant
from .edge_safe import Authority, evaluate_edge
from .explain_x import explain_profile
from .intervene_ai import FeedbackPolicy, create_candidates, evaluate_candidate
from .samie import Evidence, Profile
from .what_if import ScenarioResult

ENVELOPE_VERSION = "1.0"
INTERPRETATION = "synthetic_descriptive_only"
type Classification = Literal["observed", "derived", "forecast", "hypothetical"]


@dataclass(frozen=True, slots=True)
class SyntheticApproval:
    case_id: str
    evidence_ids: frozenset[str]
    scenario_ids: frozenset[UUID] = frozenset()
    include_safety_codes: bool = False

    def __post_init__(self) -> None:
        if not isinstance(self.case_id, str) or re.fullmatch(r"[a-z0-9][a-z0-9_-]{0,63}", self.case_id) is None:
            raise ValueError("invalid_synthetic_case_id")


@dataclass(frozen=True, slots=True)
class SourceFact:
    citation: str
    ancestry: tuple[str, ...]
    metric: str
    definition: str
    definition_version: str
    source_version: str
    unit: str
    region: str
    side: str | None
    classification: Classification
    value: float
    reference_revision: int | None
    reference_citation: str | None
    reference_ancestry: tuple[str, ...]
    target_ms: int | None


@dataclass(frozen=True, slots=True)
class AuthorityView:
    safety_revision: int
    consent_revision: int | None
    review_eligible: bool
    expires_at: datetime | None
    restrictions: tuple[str, ...] = ()


@dataclass(frozen=True, slots=True)
class EvidenceEnvelope:
    case_id: str
    subject: str
    session: str
    movement: str
    protocol: str
    evaluated_at: datetime
    quality: str
    facts: tuple[SourceFact, ...]
    unavailable: tuple[str, ...]
    authority: AuthorityView
    version: str = field(default=ENVELOPE_VERSION, init=False)
    interpretation: str = field(default=INTERPRETATION, init=False)


@dataclass(frozen=True, slots=True)
class BaselineDescription:
    citation: str
    text: str


@dataclass(frozen=True, slots=True)
class AdaptedEvidence:
    envelope: EvidenceEnvelope
    baseline: tuple[BaselineDescription, ...]


def _alias(case_id: str, namespace: str, value: str) -> str:
    digest = sha256(f"{case_id}|{namespace}|{value}".encode()).hexdigest()[:24]
    return f"{namespace}-{digest}"


def _fact(case_id: str, row: Evidence, classification: Classification, *,
          scenario: ScenarioResult | None = None) -> SourceFact:
    reference = row.reference
    return SourceFact(
        _alias(case_id, "scenario" if scenario else "evidence",
               str(scenario.scenario.scenario_id) if scenario else row.evidence_id),
        tuple(sorted(_alias(case_id, "observation", str(oid)) for oid in row.observation_ids)),
        row.metric.name, row.metric.definition, row.metric.version, row.algorithm_version,
        row.metric.unit, row.region, row.side, classification,
        scenario.output.value if scenario and scenario.output else row.value,
        reference.revision if reference else None,
        _alias(case_id, "reference", str(reference.baseline_id)) if reference else None,
        tuple(sorted(_alias(case_id, "observation", str(oid)) for oid in reference.contributor_ids))
        if reference else (),
        row.target_ms,
    )


def build_envelope(
    observation: HistoryObservation, profile: Profile, approval: SyntheticApproval, *,
    now: datetime, authority: Authority | None, authority_available: bool = True,
    scenarios: Sequence[ScenarioResult] = (), invalidated: frozenset[str] = frozenset(),
    reference_revisions: Mapping[UUID, int] | None = None,
    policy: FeedbackPolicy = FeedbackPolicy(),
) -> AdaptedEvidence:
    """Reduce in-process P1 results to approved facts; export no raw capture or identifiers."""
    now = utc_instant(now)
    capture = observation.evidence.capture
    if capture.data_mode != "synthetic" or profile.capture_binding != capture:
        raise ValueError("approved_synthetic_binding_required")
    edge = evaluate_edge(observation.evidence, now=now, authority=authority, profile=profile,
                         authority_available=authority_available)
    restrictions = authority.reasons(capture, now) if authority else ("authority_unavailable",)
    if not authority_available:
        restrictions += ("authority_unavailable",)
    restrictions = tuple(dict.fromkeys((*restrictions, *profile.safety_restrictions)))
    expiry = min(utc_instant(authority.expires_at), utc_instant(authority.session_expires_at), now + policy.lifetime) if (
        authority is not None and not restrictions
    ) else None

    descriptions = {item.explanation_id: item.text for item in explain_profile(profile) if item.evidence}
    known = {row.evidence_id: row for group in profile.groups for row in group.evidence}
    approved_scenarios = {entry.scenario.scenario_id: entry for entry in scenarios
                          if entry.scenario.scenario_id in approval.scenario_ids}
    if len(approved_scenarios) != sum(entry.scenario.scenario_id in approval.scenario_ids for entry in scenarios):
        raise ValueError("duplicate_approved_scenario_identity")
    facts = []
    baseline = []
    reasons = {gap.code for gap in edge.repair.gaps}
    if edge.state not in ("evidence_available", "limited_evidence"):
        reasons.add(edge.state)
    for candidate in create_candidates(profile, edge, authority=authority, policy=policy,
                                       scenarios=tuple(approved_scenarios.values())):
        if len(candidate.evidence_ids) != 1:
            continue
        source_id, = candidate.evidence_ids
        if source_id not in approval.evidence_ids or source_id not in known:
            continue
        row = known[source_id]
        if observation.observation_id not in row.observation_ids:
            reasons.add("source_observation_mismatch")
            continue
        review = evaluate_candidate(candidate, edge=edge, profile=profile, authority=authority, policy=policy,
                                    invalidated=invalidated, known_evidence=known,
                                    reference_revisions=reference_revisions)
        if review.status != "eligible_for_review":
            reasons.update(review.reasons)
            continue
        scenario = approved_scenarios.get(candidate.scenario_id) if candidate.scenario_id else None
        fact = _fact(approval.case_id, row, candidate.classification, scenario=scenario)
        facts.append(fact)
        if expiry is not None:
            expiry = min(expiry, utc_instant(row.captured_at) + policy.evidence_max_age)
        baseline.append(BaselineDescription(fact.citation, candidate.display_text if scenario or row.kind == "forecast"
                                            else descriptions[row.evidence_id]))
    if approval.evidence_ids and not facts:
        reasons.add("approved_evidence_unavailable")
    envelope = EvidenceEnvelope(
        approval.case_id, _alias(approval.case_id, "subject", str(capture.owner_id)),
        _alias(approval.case_id, "session", str(capture.session_id)), capture.movement, capture.protocol, now,
        edge.state, tuple(facts), tuple(sorted(reasons)),
        AuthorityView(capture.safety_revision, authority.consent_revision if authority else None,
                      bool(edge.capabilities) and not restrictions, expiry,
                      restrictions if approval.include_safety_codes else ()),
    )
    return AdaptedEvidence(envelope, tuple(baseline))
