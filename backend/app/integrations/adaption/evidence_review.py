"""Private, credential-free Adaption acceptance path. No transport or route wiring."""

import json
from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass, field
from datetime import datetime
from typing import Annotated, Literal
from uuid import UUID

from pydantic import AwareDatetime, Field, StrictInt, ValidationError

from ...ai_providers.reliability import InvalidProviderResponse
from ...personalization.assessment_evidence import AssessmentSafetyConflict
from ...personalization.p1_evidence_review import FrozenEvidence, ReviewAuthority, review_evidence
from ...personalization.recommendation_schemas import GuidanceRequest
from ...personalization.recommendations import MovementGuidance, PracticeMatch
from ...personalization.repository import RepositoryUnavailableError
from ...personalization.schemas import Movement, Schema
from ...personalization.screening_schemas import SafetyDecision
from ...personalization.service import RecordNotFoundError
from ..coaching_content import recommendation_text
from .provider import CoachingInput, CoachingOption, CoachingOutput, deterministic_output, validate_selection

type Lane = Literal["trusted_squat", "descriptive"]
type Locale = Literal["en", "es"]
type ReplayFailure = Literal[
    "disabled", "missing_configuration", "timeout", "cancelled", "rate_limited",
    "unavailable", "auth_rejected", "invalid_response", "wrong_model",
    "duplicate_operation", "budget_rejected", "circuit_open",
]
MAX_CLAIMS = 24
MAX_REPLY_BYTES = 16_384


class DeliveryAuthority(Schema):
    """Fresh owner-bound result of a trusted authority and consent read."""

    owner_id: UUID
    session_id: UUID
    attempt_id: UUID
    decision_id: UUID
    safety_revision: Annotated[StrictInt, Field(ge=1)]
    consent_revision: Annotated[StrictInt, Field(ge=1)] | None
    state: Literal["active", "stopped", "revoked"]
    expires_at: AwareDatetime


class ClaimOption(Schema):
    """Minimal selector payload. No value, subject, session or source UUID leaves this boundary."""

    citation: str
    metric: str
    unit: str
    side: Literal["left", "right"] | None
    classification: Literal["observed", "derived"]
    definition_version: str
    reference_revision: int | None


class DescriptiveRequest(Schema):
    locale: Literal["en"]
    movement: Movement
    protocol: str
    options: tuple[ClaimOption, ...]


class DescriptiveReply(Schema):
    locale: Literal["en"]
    citations: Annotated[tuple[str, ...], Field(max_length=MAX_CLAIMS)]


class LocalizedCoachingReply(Schema):
    locale: Locale
    output: object


@dataclass(frozen=True, slots=True)
class DescriptiveFact:
    evidence: FrozenEvidence
    required: bool = True
    requires_reference: bool = False


@dataclass(frozen=True, slots=True)
class PreparedReview:
    lane: Lane
    authority: DeliveryAuthority
    locale: str
    reason: str | None
    request: DescriptiveRequest | CoachingInput | None = None
    sources: tuple[tuple[str, FrozenEvidence], ...] = ()
    required: frozenset[str] = frozenset()
    matches: tuple[PracticeMatch, ...] = ()
    safety_snapshot: SafetyDecision | None = None
    local_descriptions: tuple[tuple[str, str], ...] = ()


@dataclass(frozen=True, slots=True)
class ReplayResponse:
    json_text: str | None = None
    failure: ReplayFailure | None = None


@dataclass(frozen=True, slots=True)
class ReplayAdapter:
    """Static fixture responses indexed by an offline case identifier."""

    cases: Mapping[str, ReplayResponse]

    def replay(self, case_id: str) -> ReplayResponse:
        return self.cases.get(case_id, ReplayResponse(failure="unavailable"))


@dataclass(frozen=True, slots=True)
class Coverage:
    offered: int
    accepted: int
    missing_required: tuple[str, ...] = ()
    omitted_optional: tuple[str, ...] = ()
    unsupported: tuple[str, ...] = ()

    @property
    def factual_coverage(self) -> float | None:
        return self.accepted / self.offered if self.offered else None


@dataclass(frozen=True, slots=True)
class ReviewResult:
    disposition: Literal["mock_replay", "deterministic_fallback", "withheld"]
    reason: str | None
    locale: str | None
    text: tuple[str, ...] = ()
    coverage: Coverage = Coverage(0, 0)
    coaching_authorized: Literal[False] = field(default=False, init=False)
    practice_authorized: Literal[False] = field(default=False, init=False)
    assessment_authorized: Literal[False] = field(default=False, init=False)
    calibrated_confidence: None = field(default=None, init=False)


def _authority_issue(authority: DeliveryAuthority, now: datetime) -> str | None:
    if now.utcoffset() is None:
        raise ValueError("Review time must include its time zone.")
    if authority.state != "active" or now >= authority.expires_at:
        return "inactive_or_expired_session"
    if authority.consent_revision is None:
        return "consent_unavailable"
    return None


def prepare_descriptive(
    authority: ReviewAuthority, facts: Sequence[DescriptiveFact], *, locale: str, now: datetime,
) -> PreparedReview:
    stamp = DeliveryAuthority(
        owner_id=authority.subject_id, session_id=authority.session_id, attempt_id=authority.attempt_id,
        decision_id=authority.safety_decision_id, safety_revision=authority.safety_revision,
        consent_revision=authority.consent_revision, state=authority.state, expires_at=authority.expires_at,
    )

    def withheld(reason: str) -> PreparedReview:
        return PreparedReview("descriptive", stamp, locale, reason)

    issue = _authority_issue(stamp, now)
    if issue:
        return withheld(issue)
    if authority.safety.status not in ("eligible", "caution") or authority.movement not in authority.safety.allowed_movements:
        return withheld("current_safety_hold")
    if locale != "en":
        return withheld("descriptive_locale_unreviewed")
    if len(facts) > MAX_CLAIMS or len({fact.evidence.evidence_id for fact in facts}) != len(facts):
        return withheld("invalid_evidence_collection")
    sources = []
    options = []
    required = set()
    for fact in sorted(facts, key=lambda item: item.evidence.evidence_id):
        row = fact.evidence
        review = review_evidence(row, authority, now=now, require_reference=fact.requires_reference)
        if review.descriptive_evidence is None:
            if fact.required:
                return withheld(review.reason)
            continue
        citation = f"fact-{len(options)+1}"
        if fact.required:
            required.add(citation)
        sources.append((citation, row))
        options.append(ClaimOption(
            citation=citation, metric=row.metric, unit=row.unit, side=row.side,
            classification=row.kind, definition_version=row.definition_version,
            reference_revision=row.reference.revision if row.reference else None,
        ))
    if not options:
        return withheld("approved_evidence_unavailable")
    return PreparedReview(
        "descriptive", stamp, locale, None,
        DescriptiveRequest(locale="en", movement=authority.movement, protocol=authority.protocol, options=tuple(options)),
        tuple(sources), frozenset(required), safety_snapshot=authority.safety,
    )


def prepare_trusted_squat(
    guidance: MovementGuidance, authority: DeliveryAuthority, request: GuidanceRequest, *, now: datetime,
) -> PreparedReview:
    """Use an existing verified assessment and approved P2 finding/practice pairs."""

    def withheld(reason: str) -> PreparedReview:
        return PreparedReview("trusted_squat", authority, request.language, reason)

    issue = _authority_issue(authority, now)
    if issue:
        return withheld(issue)
    reference = request.assessment_reference()
    if reference is None or reference.data_mode != "synthetic" or (reference.session_id, reference.safety_decision_id) != (
        authority.session_id, authority.decision_id,
    ):
        return withheld("assessment_reference_mismatch")
    try:
        result = guidance.evaluate(authority.owner_id, request)
        evidence = guidance.screening.load_evidence(authority.owner_id, reference)
    except AssessmentSafetyConflict as error:
        return withheld(error.code)
    except (RecordNotFoundError, RepositoryUnavailableError):
        return withheld("current_trusted_evidence_unavailable")
    conflict = evidence.safety_conflict(now)
    if conflict:
        return withheld(conflict)
    if (evidence.analysis is None or evidence.analysis.attempt_id != authority.attempt_id
            or evidence.analysis.analyzed_at > now
            or evidence.current_revision != authority.safety_revision
            or authority.expires_at > evidence.authorization.expires_at):
        return withheld("trusted_attempt_or_revision_mismatch")
    if result.safety.status not in ("eligible", "caution") or Movement.SQUAT not in result.safety.allowed_movements:
        return withheld("current_safety_hold")
    if (result.decision.status != "available" or result.decision.movement != Movement.SQUAT
            or not result.matches):
        return withheld("approved_practice_unavailable")
    context = CoachingInput(
        task="explain", language=request.language, movement=Movement.SQUAT, options=tuple(
            CoachingOption(finding_code=match.recommendation.finding_code, practice_id=match.practice.id)
            for match in result.matches
        ),
    )
    # Preserve deterministic guidance for caution. Replays are allowed only
    # on the same eligible path as the existing production selector.
    reason = None if result.safety.status == "eligible" else "caution_deterministic_only"
    return PreparedReview("trusted_squat", authority, request.language, reason, context,
                          matches=result.matches, safety_snapshot=result.safety)


def _baseline(prepared: PreparedReview) -> tuple[str, ...]:
    if isinstance(prepared.request, DescriptiveRequest):
        if prepared.local_descriptions:
            return tuple(text for _, text in prepared.local_descriptions)
        return tuple(
            f"Synthetic {row.movement} {row.kind} evidence: {row.metric.replace('_', ' ')} "
            f"{row.value:.6g} {row.unit}{' (' + row.side + ')' if row.side else ''}."
            for _, row in prepared.sources
        )
    if isinstance(prepared.request, CoachingInput):
        return _render_trusted(prepared, deterministic_output(prepared.request))
    return ()


def _render_trusted(prepared: PreparedReview, output) -> tuple[str, ...]:
    available = {(option.recommendation.finding_code, option.practice.id): option for option in prepared.matches}
    return tuple(recommendation_text(available[item.finding_code, item.practice_id],
                                     prepared.request.language, item.emphasis) for item in output.selections)


def _decode_reply(raw: str) -> object:
    def unique_fields(pairs: list[tuple[str, object]]) -> dict[str, object]:
        result: dict[str, object] = {}
        for key, value in pairs:
            if key in result:
                raise ValueError("Duplicate JSON field.")
            result[key] = value
        return result

    return json.loads(raw, object_pairs_hook=unique_fields)


def _accept_descriptive(prepared: PreparedReview, raw: str) -> tuple[tuple[str, ...], Coverage, str | None]:
    citations = tuple(alias for alias, _ in (prepared.local_descriptions or prepared.sources))
    count = len(citations)
    try:
        response = DescriptiveReply.model_validate(_decode_reply(raw))
    except (ValueError, RecursionError, ValidationError):
        return (), Coverage(count, 0), "invalid_descriptive_schema_or_locale"
    canonical = set(citations)
    requested = set(response.citations)
    unsupported_count = sum(citation not in canonical for citation in requested)
    # Do not echo attacker-controlled citation strings into output diagnostics.
    unsupported = tuple(f"unsupported_citation_{index+1}" for index in range(unsupported_count))
    missing = tuple(sorted(prepared.required - requested))
    optional = tuple(sorted(set(canonical) - prepared.required - requested))
    coverage = Coverage(count, len(requested.intersection(canonical)), missing, optional, unsupported)
    if unsupported:
        return (), coverage, "unsupported_citation"
    if len(requested) != len(response.citations):
        return (), coverage, "duplicate_citation"
    if missing:
        return (), coverage, "required_citation_omitted"
    if not response.citations:
        return (), coverage, "empty_selection"
    rendered = dict(zip(citations, _baseline(prepared), strict=True))
    return tuple(rendered[citation] for citation in response.citations), coverage, None


def _accept_trusted(prepared: PreparedReview, raw: str) -> tuple[tuple[str, ...], Coverage, str | None]:
    count = len(prepared.matches)
    try:
        response = LocalizedCoachingReply.model_validate(_decode_reply(raw))
        if response.locale != prepared.locale:
            return (), Coverage(count, 0), "locale_mismatch"
        output = CoachingOutput.model_validate(response.output)
    except (ValueError, RecursionError, ValidationError):
        return (), Coverage(count, 0), "unapproved_or_incomplete_practice_selection"
    offered = {(row.finding_code, row.practice_id): index for index, row in enumerate(prepared.request.options, 1)}
    selected = {(row.finding_code, row.practice_id) for row in output.selections}
    missing = tuple(f"pair-{index}" for pair, index in offered.items() if pair not in selected)
    unsupported = tuple(f"unsupported_pair_{index+1}" for index in range(len(selected - set(offered))))
    coverage = Coverage(count, len(selected.intersection(offered)), missing, unsupported=unsupported)
    try:
        validated = validate_selection(prepared.request, output)
    except InvalidProviderResponse:
        return (), coverage, "unapproved_or_incomplete_practice_selection"
    return _render_trusted(prepared, validated), coverage, None



def evaluate_replay(
    read_current: Callable[[], PreparedReview], adapter: ReplayAdapter, case_id: str, *,
    clock: Callable[[], datetime],
) -> ReviewResult:
    """Exercise fixture snapshots offline. This helper is never a delivery boundary."""
    try:
        initial = read_current()
    except (RecordNotFoundError, RepositoryUnavailableError, AssessmentSafetyConflict):
        return ReviewResult("withheld", "current_authority_unavailable", None)
    if initial.request is None:
        return ReviewResult("withheld", initial.reason or "evidence_unavailable", initial.locale)
    failure = _authority_issue(initial.authority, clock())
    if failure:
        return ReviewResult("withheld", failure, initial.locale)
    replay = ReplayResponse(failure="disabled") if initial.reason else adapter.replay(case_id)

    try:
        current = read_current()
    except (RecordNotFoundError, RepositoryUnavailableError, AssessmentSafetyConflict):
        return ReviewResult("withheld", "current_authority_unavailable", initial.locale)
    failure = _authority_issue(current.authority, clock())
    if failure or current != initial:
        return ReviewResult("withheld", failure or current.reason or "authority_or_evidence_changed", initial.locale)
    return score_replay(current, replay)


def score_replay(current: PreparedReview, replay: ReplayResponse) -> ReviewResult:
    """Render a scripted result for prepared evidence without granting delivery authority."""
    offered = len(current.local_descriptions or current.sources) or len(current.matches)
    coverage = Coverage(offered, 0)
    reason = current.reason or replay.failure
    if reason is None:
        raw = replay.json_text
        if not isinstance(raw, str) or len(raw.encode("utf-8", errors="replace")) > MAX_REPLY_BYTES:
            reason = "malformed_or_oversized_response"
        else:
            validate = _accept_descriptive if current.lane == "descriptive" else _accept_trusted
            values, coverage, reason = validate(current, raw)
            if reason is None:
                return ReviewResult("mock_replay", None, current.locale, values, coverage)
    fallback = _baseline(current)
    return ReviewResult("deterministic_fallback" if fallback else "withheld", reason, current.locale, fallback, coverage)
