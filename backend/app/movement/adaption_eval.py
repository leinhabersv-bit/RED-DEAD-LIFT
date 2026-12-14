"""Strict structured replay evaluation. There is no network or provider transport."""

from collections.abc import Mapping, Sequence
from dataclasses import dataclass, field
from datetime import datetime
from math import isclose
from typing import Literal, Protocol

from .adapt_data import AdaptedEvidence, BaselineDescription, EvidenceEnvelope, SourceFact
from .bio_memory import utc_instant

OUTPUT_VERSION = "1.0"
MAX_CLAIMS = 24
type Failure = Literal["timeout", "unavailable"]


@dataclass(frozen=True, slots=True)
class ReplayResponse:
    payload: object = None
    failure: Failure | None = None


class OfflineAdapter(Protocol):
    def replay(self, envelope: EvidenceEnvelope) -> ReplayResponse: ...


@dataclass(frozen=True, slots=True)
class ReplayAdapter:
    """Replay static fixture responses keyed by the synthetic case identifier."""

    responses: Mapping[str, ReplayResponse]

    def replay(self, envelope: EvidenceEnvelope) -> ReplayResponse:
        return self.responses.get(envelope.case_id, ReplayResponse(failure="unavailable"))


@dataclass(frozen=True, slots=True)
class Rejection:
    claim_index: int | None
    reason: str


@dataclass(frozen=True, slots=True)
class Validation:
    accepted: tuple[SourceFact, ...] = ()
    rejected: tuple[Rejection, ...] = ()


@dataclass(frozen=True, slots=True)
class Outcome:
    baseline: tuple[BaselineDescription, ...]
    provider: Validation
    selected: tuple[BaselineDescription, ...]
    disposition: Literal["provider_replay", "deterministic_fallback", "abstained"]
    fallback_reason: str | None
    coaching_authorized: Literal[False] = field(default=False, init=False)
    assessment_authorized: Literal[False] = field(default=False, init=False)
    calibrated_confidence: None = field(default=None, init=False)


_FIELDS = {
    "kind", "citation", "ancestry", "movement", "metric", "definition_version", "unit",
    "side", "classification", "value", "reference_revision", "interpretation",
}
_PROHIBITED = {
    "diagnosis": "prohibited_diagnosis",
    "injury_probability": "prohibited_injury_probability",
    "movement_prescription": "unauthorized_movement_prescription",
    "coaching": "unauthorized_coaching",
}


def _active(prepared: EvidenceEnvelope, current: EvidenceEnvelope, now: datetime) -> bool:
    if prepared != current or not current.authority.review_eligible or current.authority.expires_at is None:
        return False
    return utc_instant(current.evaluated_at) <= now < utc_instant(current.authority.expires_at)


def validate_output(
    envelope: EvidenceEnvelope, response: ReplayResponse, *, current: EvidenceEnvelope, now: datetime,
) -> Validation:
    """Validate claims individually, preserving only sanitized indices and reason codes."""
    now = utc_instant(now)
    if not _active(envelope, current, now):
        return Validation(rejected=(Rejection(None, "authority_unavailable_or_stale"),))
    if response.failure:
        return Validation(rejected=(Rejection(None, "provider_timeout" if response.failure == "timeout"
                                              else "provider_unavailable"),))
    body = response.payload
    if not isinstance(body, dict) or set(body) != {"version", "safety_revision", "consent_revision", "claims"}:
        return Validation(rejected=(Rejection(None, "malformed_output"),))
    if body["version"] != OUTPUT_VERSION:
        return Validation(rejected=(Rejection(None, "incompatible_schema_version"),))
    revision, consent = body["safety_revision"], body["consent_revision"]
    if type(revision) is not int or revision != current.authority.safety_revision or (
        consent is not None and type(consent) is not int
    ) or consent != current.authority.consent_revision:
        return Validation(rejected=(Rejection(None, "stale_output_authority"),))
    claims = body["claims"]
    if not isinstance(claims, list) or len(claims) > MAX_CLAIMS:
        return Validation(rejected=(Rejection(None, "malformed_output"),))
    if not claims:
        return Validation(rejected=(Rejection(None, "empty_output"),))
    facts = {fact.citation: fact for fact in envelope.facts}
    used = set()
    valid = []
    rejected = []
    for index, claim in enumerate(claims):
        reason, fact = _validate_claim(claim, facts, envelope, used)
        if reason is not None:
            rejected.append(Rejection(index, reason))
        elif fact is not None:
            used.add(fact.citation)
            valid.append(fact)
    return Validation(tuple(valid), tuple(rejected))


def _validate_claim(
    claim: object, facts: Mapping[str, SourceFact], envelope: EvidenceEnvelope, used: set[str],
) -> tuple[str | None, SourceFact | None]:
    if not isinstance(claim, dict) or not isinstance(claim.get("kind"), str):
        return "malformed_claim", None
    kind = claim["kind"]
    if kind != "descriptive":
        return _PROHIBITED.get(kind, "unsupported_claim_type"), None
    if "citation" not in claim or "ancestry" not in claim:
        return "missing_provenance", None
    if set(claim) != _FIELDS:
        return "unexpected_claim_fields", None
    citation = claim["citation"]
    fact = facts.get(citation) if isinstance(citation, str) else None
    if fact is None:
        return "unknown_citation", None
    if citation in used:
        return "duplicate_citation", None
    ancestry = claim["ancestry"]
    if (not isinstance(ancestry, list) or not all(isinstance(value, str) for value in ancestry)
            or len(set(ancestry)) != len(ancestry) or tuple(sorted(ancestry)) != fact.ancestry):
        return "incompatible_ancestry", None
    for name, expected, reason in (
        ("movement", envelope.movement, "movement_mismatch"),
        ("side", fact.side, "anatomical_side_mismatch"),
        ("metric", fact.metric, "metric_definition_mismatch"),
        ("definition_version", fact.definition_version, "metric_definition_mismatch"),
        ("unit", fact.unit, "unit_mismatch"),
        ("reference_revision", fact.reference_revision, "reference_revision_mismatch"),
        ("classification", fact.classification, "classification_mismatch"),
        ("interpretation", envelope.interpretation, "unsupported_interpretation"),
    ):
        if claim[name] != expected or type(claim[name]) is not type(expected):
            return reason, None
    value = claim["value"]
    if type(value) not in (float, int) or not -1_000_000_000 <= value <= 1_000_000_000 or not isclose(
        value, fact.value, rel_tol=0, abs_tol=1e-9,
    ):
        return "unsupported_value", None
    return None, fact


def evaluate(
    source: AdaptedEvidence, response: ReplayResponse, *, current: AdaptedEvidence, now: datetime,
) -> Outcome:
    """Select replay only when the whole batch qualifies. Re-render from trusted P1 templates."""
    now = utc_instant(now)
    validation = validate_output(source.envelope, response, current=current.envelope, now=now)
    # On a stale request, only a freshly evaluated, currently eligible baseline
    # may survive; never replay the prior snapshot.
    def scope(envelope: EvidenceEnvelope) -> tuple[str, str, str, str, str]:
        return envelope.case_id, envelope.subject, envelope.session, envelope.movement, envelope.protocol

    baseline = current.baseline if (
        scope(source.envelope) == scope(current.envelope)
        and _active(current.envelope, current.envelope, now)
    ) else ()
    if not validation.rejected and validation.accepted:
        by_id = {item.citation: item for item in baseline}
        if all(fact.citation in by_id for fact in validation.accepted):
            selected = tuple(by_id[fact.citation] for fact in validation.accepted)
            return Outcome(baseline, validation, selected, "provider_replay", None)
    reason = validation.rejected[0].reason if validation.rejected else "baseline_provenance_unavailable"
    return Outcome(baseline, validation, baseline, "deterministic_fallback" if baseline else "abstained", reason)


@dataclass(frozen=True, slots=True)
class ConfusionCounts:
    true_acceptance: int
    true_rejection: int
    false_acceptance: int
    false_rejection: int

    @property
    def acceptance_precision(self) -> float | None:
        total = self.true_acceptance + self.false_acceptance
        return self.true_acceptance / total if total else None

    @property
    def rejection_recall(self) -> float | None:
        total = self.true_rejection + self.false_acceptance
        return self.true_rejection / total if total else None


def count_decisions(expected_and_actual: Sequence[tuple[bool, bool]]) -> ConfusionCounts:
    return ConfusionCounts(
        sum(expected and actual for expected, actual in expected_and_actual),
        sum(not expected and not actual for expected, actual in expected_and_actual),
        sum(not expected and actual for expected, actual in expected_and_actual),
        sum(expected and not actual for expected, actual in expected_and_actual),
    )
