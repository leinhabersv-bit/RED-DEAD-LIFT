"""Deterministic offline feedback review and bounded lifecycle state."""

from collections.abc import Mapping, Sequence
from dataclasses import dataclass, field, replace
from datetime import datetime, timedelta
from typing import Literal
from uuid import UUID

from .bio_memory import utc_instant
from .edge_safe import Authority, Capability, EdgeReport, evaluate_edge, evidence_issue
from .evidence import Side
from .explain_x import explain_profile
from .samie import Evidence, Profile, Region
from .unified_evidence import OfflineEvidence
from .what_if import ScenarioResult

type Category = Literal[
    "safety", "invalidation", "quality", "capture_quality", "conflict", "observation",
    "timing", "bilateral", "coordination", "reference", "forecast", "hypothetical", "limitation",
]
type Status = Literal[
    "eligible_for_review", "withheld", "expired", "superseded", "conflicting",
    "unsupported", "insufficient_evidence", "safety_restricted",
]

_ORDER = {name: index for index, name in enumerate((
    "safety", "invalidation", "quality", "capture_quality", "conflict", "observation",
    "timing", "bilateral", "coordination", "limitation", "reference", "forecast", "hypothetical",
))}
_LIMIT = "Offline synthetic review only. P2 retains safety authority and feedback delivery permission."


@dataclass(frozen=True, slots=True)
class FeedbackPolicy:
    lifetime: timedelta = timedelta(seconds=8)
    evidence_max_age: timedelta = timedelta(seconds=30)
    duplicate_window: timedelta = timedelta(seconds=3)
    max_candidates: int = 24

    def __post_init__(self) -> None:
        if (any(not isinstance(value, timedelta) or value <= timedelta()
                for value in (self.lifetime, self.evidence_max_age, self.duplicate_window))
                or type(self.max_candidates) is not int or not 1 <= self.max_candidates <= 256):
            raise ValueError("invalid_feedback_policy")


@dataclass(frozen=True, slots=True)
class Candidate:
    candidate_id: str
    subject_id: UUID
    session_id: UUID
    movement: str
    protocol: str
    side: Side | None
    region: Region
    category: Category
    classification: Literal["observed", "derived", "forecast", "hypothetical"]
    evidence_ids: tuple[str, ...]
    observation_ids: tuple[UUID, ...]
    source: str
    source_version: str
    created_at: datetime
    expires_at: datetime
    safety_revision: int
    consent_revision: int | None
    safety_decision_id: UUID
    capture_attempt_id: UUID
    reference_revision: int | None
    display_text: str
    metric: str | None = None
    scenario_id: UUID | None = None
    limitations: str = _LIMIT


@dataclass(frozen=True, slots=True)
class Review:
    candidate: Candidate
    status: Status
    reasons: tuple[str, ...] = ()


@dataclass(frozen=True, slots=True)
class FeedbackEvent:
    """An ordered input from the offline caller, with an authoritative snapshot."""

    sequence: int
    effective_at: datetime
    authority: Authority | None
    authority_available: bool = True
    invalidated_evidence_ids: frozenset[str] = frozenset()


@dataclass(frozen=True, slots=True)
class FeedbackState:
    last_event: FeedbackEvent | None = None
    evaluated_at: datetime | None = None
    entries: tuple[Review, ...] = ()
    # Bounded delivery history for deduplicating notices across frames.
    recent: tuple[tuple[tuple, datetime, str], ...] = ()
    quarantined: bool = False
    invalidated_sources: frozenset[str] = frozenset()
    invalidation_scope: tuple[UUID, UUID] | None = None
    invalidation_overflow: bool = False
    coaching_authorized: Literal[False] = field(default=False, init=False)
    assessment_authorized: Literal[False] = field(default=False, init=False)


@dataclass(frozen=True, slots=True)
class FeedbackUpdate:
    state: FeedbackState
    edge: EdgeReport
    reviews: tuple[Review, ...]
    authoritative_restrictions: tuple[str, ...]
    event_status: Literal["applied", "repeated", "stale_event", "conflicting_event"]


def _category(row: Evidence) -> Category:
    if row.kind == "forecast":
        return "forecast"
    if row.kind == "reference":
        return "reference"
    if row.source == "asym_x":
        return "bilateral"
    if row.source == "chain_x":
        return "coordination"
    if row.metric.unit == "milliseconds":
        return "timing"
    return "observation"


def _profile_matches(edge: EdgeReport, profile: Profile) -> bool:
    capture = edge.capture
    return profile.capture_binding == capture and (profile.subject_id, profile.session_id, profile.movement, profile.protocol) == (
        capture.owner_id, capture.session_id, capture.movement, capture.protocol,
    )


def create_candidates(
    profile: Profile, edge: EdgeReport, *, authority: Authority | None,
    policy: FeedbackPolicy = FeedbackPolicy(), scenarios: Sequence[ScenarioResult] = (),
) -> tuple[Candidate, ...]:
    """Project typed evidence without accepting arbitrary coaching or provider text."""
    if not _profile_matches(edge, profile):
        return ()
    capture = edge.capture
    now = edge.evaluated_at
    expires = now + policy.lifetime
    consent_revision = authority.consent_revision if authority else None
    result = []

    def add(
        key: str, category: Category, text: str, row: Evidence | None = None, *,
        scenario_id: UUID | None = None, evidence_ids: tuple[str, ...] = (),
    ) -> None:
        classification = "hypothetical" if scenario_id else (
            "forecast" if row and row.kind == "forecast" else
            "observed" if row and row.kind == "observed" else "derived"
        )
        result.append(Candidate(
            f"{key}@{now.isoformat()}", capture.owner_id, capture.session_id, capture.movement,
            capture.protocol, row.side if row else None, row.region if row else "whole_movement",
            category, classification, (row.evidence_id,) if row else evidence_ids,
            row.observation_ids if row else (), row.source if row else "edge_safe",
            row.algorithm_version if row else "1.0.0", now, expires,
            capture.safety_revision, consent_revision, capture.safety_decision_id, capture.attempt_id,
            row.reference.revision if row and row.reference else None, text,
            row.metric.name if row else None, scenario_id,
        ))

    known = {row.evidence_id: row for group in profile.groups for row in group.evidence}
    for explanation in explain_profile(profile):
        if explanation.evidence:
            row = explanation.evidence
            text = explanation.text
            if row.kind == "forecast":
                text += " Forecast uncertainty is uncalibrated."
            add(row.evidence_id, _category(row), text, row)
        elif any(notice.status == "conflicting" for notice in explanation.notices):
            keys = tuple(sorted({key for notice in explanation.notices for key in notice.evidence_ids if key in known}))
            add(explanation.explanation_id, "conflict", "Compatible evidence contains a conflict. Inspect its sources.",
                evidence_ids=keys)
        elif explanation.missing:
            add(explanation.explanation_id, "limitation", explanation.text)
    for gap in edge.repair.gaps:
        if gap.capture_may_help:
            add(f"quality:{gap.code}", "quality", gap.withheld_because)
        if gap.suggestion:
            add(f"capture:{gap.code}", "capture_quality", gap.suggestion)
    for scenario in scenarios:
        if (scenario.output is None or scenario.source is None or scenario.reason
                or known.get(scenario.source.evidence_id) != scenario.source
                or scenario.scenario.created_at > now or not scenario.simulated_only
                or authority is None or scenario.scenario.created_at < authority.verified_at
                or scenario.scenario.evidence_id != scenario.source.evidence_id
                or scenario.output.metric != scenario.source.metric
                or scenario.safety_restrictions):
            continue
        source = scenario.source
        text = (f"Hypothetical scalar scenario: {source.metric.definition} changes from "
                f"{source.value:.6g} to {scenario.output.value:.6g} {source.metric.unit}.")
        add(f"scenario:{scenario.scenario.scenario_id}", "hypothetical", text, source,
            scenario_id=scenario.scenario.scenario_id)
    return tuple(sorted(result, key=_sort_candidate))


def _sort_candidate(candidate: Candidate) -> tuple:
    return _ORDER[candidate.category], candidate.candidate_id


def _slot(candidate: Candidate) -> tuple:
    key = candidate.candidate_id.rsplit("@", 1)[0]
    if candidate.evidence_ids:
        return (candidate.category, candidate.subject_id, candidate.session_id, candidate.protocol,
                candidate.source, candidate.metric, candidate.side, candidate.observation_ids,
                candidate.scenario_id)
    return candidate.category, candidate.subject_id, candidate.session_id, key


def evaluate_candidate(
    candidate: Candidate, *, edge: EdgeReport, profile: Profile, authority: Authority | None,
    policy: FeedbackPolicy = FeedbackPolicy(), known_evidence: Mapping[str, Evidence] | None = None,
    invalidated: frozenset[str] = frozenset(), reference_revisions: Mapping[UUID, int] | None = None,
) -> Review:
    def status(kind: Status, reason: str) -> Review:
        return Review(candidate, kind, (reason,))

    capture, now = edge.capture, edge.evaluated_at
    if (candidate.subject_id, candidate.session_id, candidate.movement, candidate.protocol) != (
        capture.owner_id, capture.session_id, capture.movement, capture.protocol,
    ) or not _profile_matches(edge, profile):
        return status("withheld", "candidate_context_mismatch")
    if candidate.capture_attempt_id != capture.attempt_id:
        return status("superseded", "capture_attempt_changed")
    if not edge.capabilities:
        return status("safety_restricted" if edge.state == "safety_restricted" else "withheld", edge.state)
    if authority is None or authority.reasons(capture, now):
        return status("withheld", "authority_unavailable_or_invalid")
    if (candidate.safety_revision, candidate.safety_decision_id, candidate.consent_revision) != (
        capture.safety_revision, capture.safety_decision_id, authority.consent_revision,
    ):
        return status("superseded", "authority_revision_changed")
    try:
        created, expires = utc_instant(candidate.created_at), utc_instant(candidate.expires_at)
    except (ValueError, TypeError):
        return status("unsupported", "invalid_candidate_timestamp")
    if expires <= created or created > now or expires - created > policy.lifetime:
        return status("unsupported", "invalid_candidate_timestamp")
    if now >= expires:
        return status("expired", "candidate_expired")
    if invalidated.intersection(candidate.evidence_ids):
        return status("withheld", "source_invalidated")
    if candidate.category == "conflict":
        return status("conflicting", "source_conflict")
    if candidate.category in ("quality", "capture_quality", "limitation"):
        if "capture_quality" not in edge.capabilities:
            return status("insufficient_evidence", "capture_quality_unavailable")
        return Review(candidate, "eligible_for_review")
    if len(candidate.evidence_ids) != 1 or not candidate.observation_ids:
        return status("insufficient_evidence", "missing_provenance")
    rows = known_evidence if known_evidence is not None else {
        row.evidence_id: row for group in profile.groups for row in group.evidence
    }
    row = rows.get(candidate.evidence_ids[0])
    if row is None:
        return status("insufficient_evidence", "source_evidence_unavailable")
    reason = evidence_issue(row, capture)
    if reason:
        return status("unsupported", reason)
    if (candidate.side, candidate.region) != (row.side, row.region):
        return status("unsupported", "unsupported_anatomical_claim")
    if (candidate.observation_ids, candidate.source, candidate.source_version, candidate.metric) != (
        row.observation_ids, row.source, row.algorithm_version, row.metric.name,
    ):
        return status("unsupported", "incompatible_provenance")
    try:
        available, measured = utc_instant(row.available_at), utc_instant(row.captured_at)
    except (TypeError, ValueError):
        return status("unsupported", "invalid_evidence_timestamp")
    if not measured <= available <= created or now - measured > policy.evidence_max_age:
        return status("expired", "evidence_stale_or_not_available_at_creation")
    if row.tracking.coverage is None or row.tracking.coverage <= 0:
        return status("insufficient_evidence", "tracking_unavailable")
    if any(row.evidence_id in notice.evidence_ids for group in profile.groups for notice in group.notices
           if notice.status == "conflicting"):
        return status("conflicting", "source_conflict")
    if row.reference:
        active_revision = (reference_revisions.get(row.reference.baseline_id) if reference_revisions is not None
                           else row.reference.revision)
        if candidate.reference_revision != active_revision or active_revision != row.reference.revision:
            return status("superseded", "reference_revision_changed")
        if row.reference.created_at > available or not row.reference.contributor_ids:
            return status("insufficient_evidence", "reference_provenance_unavailable")
    elif candidate.category == "reference" or candidate.reference_revision is not None:
        return status("insufficient_evidence", "reference_unavailable")
    if candidate.category == "hypothetical":
        if candidate.classification != "hypothetical" or candidate.scenario_id is None or row.kind not in ("observed", "derived"):
            return status("unsupported", "hypothetical_classification_mismatch")
    else:
        expected = "observed" if row.kind == "observed" else "forecast" if row.kind == "forecast" else "derived"
        if (candidate.classification, candidate.category, candidate.scenario_id) != (expected, _category(row), None):
            return status("unsupported", "evidence_classification_mismatch")
    capability: Capability = candidate.category if candidate.category in ("reference", "forecast", "hypothetical") else "descriptive"
    if capability not in edge.capabilities:
        return status("insufficient_evidence", "edge_capability_unavailable")
    return Review(candidate, "eligible_for_review")


def update_feedback(
    state: FeedbackState, event: FeedbackEvent, evidence: OfflineEvidence, profile: Profile, *,
    now: datetime, policy: FeedbackPolicy = FeedbackPolicy(), scenarios: Sequence[ScenarioResult] = (),
    reference_revisions: Mapping[UUID, int] | None = None,
) -> FeedbackUpdate:
    """Refresh a bounded review list; old inputs cannot roll authority backward."""
    now = utc_instant(now)
    if state.evaluated_at is not None:
        now = max(now, state.evaluated_at)
    effective = utc_instant(event.effective_at)
    if type(event.sequence) is not int or event.sequence < 0 or effective > now:
        raise ValueError("invalid_feedback_event")
    oversized_event = len(event.invalidated_evidence_ids) > policy.max_candidates * 16
    if oversized_event:
        event = replace(event, invalidated_evidence_ids=frozenset())
    prior = state.last_event
    event_status = "applied"
    quarantined = False
    if prior and (event.sequence < prior.sequence
                  or (event.sequence > prior.sequence and effective < utc_instant(prior.effective_at))):
        event, event_status, quarantined = prior, "stale_event", state.quarantined
    elif prior and event.sequence == prior.sequence:
        quarantined = state.quarantined or event != prior
        event, event_status = prior, "conflicting_event" if quarantined else "repeated"
    scope = (evidence.capture.owner_id, evidence.capture.session_id)
    same_scope = state.invalidation_scope == scope
    invalidated = state.invalidated_sources if same_scope else frozenset()
    overflow = same_scope and state.invalidation_overflow
    if event_status == "applied" and event.authority and (
        event.authority.subject_id, event.authority.session_id
    ) == scope:
        if oversized_event:
            overflow = True
        else:
            invalidated |= event.invalidated_evidence_ids
            overflow |= len(invalidated) > policy.max_candidates * 16
    if overflow:
        invalidated = frozenset()
    edge = evaluate_edge(evidence, now=now, authority=event.authority, profile=profile,
                         authority_available=event.authority_available and not quarantined and not overflow)
    restrictions = ()
    if event.authority is not None:
        restrictions = event.authority.reasons(evidence.capture, now)
    if not event.authority_available or event.authority is None or quarantined:
        restrictions += ("authority_unavailable",)
    if overflow:
        restrictions += ("invalidation_capacity_exceeded",)
    if _profile_matches(edge, profile):
        restrictions = tuple(dict.fromkeys((*restrictions, *profile.safety_restrictions)))
    rows = {row.evidence_id: row for group in profile.groups for row in group.evidence}
    eligible_state = bool(edge.capabilities)
    # A denied or changed authority epoch cannot revive earlier candidates.
    old_authority = prior.authority if prior else None
    changed = prior is not None and (old_authority, prior.authority_available) != (event.authority, event.authority_available)
    old = tuple(review.candidate for review in state.entries if review.status == "eligible_for_review"
                and (review.candidate.subject_id, review.candidate.session_id) == scope)
    proposed = create_candidates(profile, edge, authority=event.authority, policy=policy, scenarios=scenarios) if (
        event_status == "applied" and eligible_state
    ) else ()
    history = {key: (when, candidate_id) for key, when, candidate_id in state.recent
               if now - when < policy.duplicate_window} if not changed else {}
    reviews = []
    selected = {}
    for candidate in sorted((*old, *proposed), key=_sort_candidate):
        if candidate in old and changed:
            review = Review(candidate, "superseded", ("authority_changed",))
        elif candidate in old and candidate.created_at < effective and candidate.scenario_id:
            review = Review(candidate, "superseded", ("scenario_requires_current_event",))
        else:
            review = evaluate_candidate(candidate, edge=edge, profile=profile, authority=event.authority,
                                        policy=policy, known_evidence=rows, invalidated=invalidated,
                                        reference_revisions=reference_revisions)
        key = _slot(candidate)
        prior_notice = history.get(key)
        if review.status == "eligible_for_review":
            if key in selected or (prior_notice and prior_notice[1] != candidate.candidate_id):
                review = Review(candidate, "superseded", ("duplicate_source_or_notice",))
            elif len(selected) >= policy.max_candidates:
                review = Review(candidate, "withheld", ("collection_limit",))
            else:
                selected[key] = review
                history.setdefault(key, (now, candidate.candidate_id))
        reviews.append(review)
    bounded = tuple(sorted(selected.values(), key=lambda row: _sort_candidate(row.candidate)))
    recent = tuple((key, when, candidate_id) for key, (when, candidate_id) in sorted(
        history.items(), key=lambda item: (item[1], repr(item[0])), reverse=True,
    )[:policy.max_candidates])
    diagnostics = tuple(item for item in reviews if item.status != "eligible_for_review")
    next_state = FeedbackState(event, now, bounded, recent, quarantined, invalidated, scope, overflow)
    def priority(review: Review) -> tuple:
        if review.status == "safety_restricted":
            return 0, review.candidate.candidate_id
        if review.reasons == ("source_invalidated",) or review.status in ("expired", "unsupported"):
            return 1, review.candidate.candidate_id
        return _sort_candidate(review.candidate)

    ordered = tuple(sorted((*bounded, *diagnostics[:policy.max_candidates]), key=priority))
    return FeedbackUpdate(next_state, edge, ordered, restrictions, event_status)
