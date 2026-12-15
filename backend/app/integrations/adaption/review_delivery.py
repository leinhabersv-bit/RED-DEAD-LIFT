"""Private repository-backed delivery for existing synthetic squat records."""

from datetime import UTC, datetime
from typing import Literal
from uuid import UUID

from httpx import RequestError
from pydantic import ValidationError

from ...personalization.assessment_authority import IssuanceSnapshot
from ...personalization.assessment_evidence import AssessmentEvidence, AssessmentSafetyConflict
from ...personalization.data_access import UserDataAccess
from ...personalization.recommendation_schemas import AssessmentReference, GuidanceRequest, PracticeLibrary
from ...personalization.recommendations import MovementGuidance
from ...personalization.repository import RepositoryUnavailableError
from ...personalization.safe_gate import SafeGate
from ...personalization.schemas import Movement
from ...personalization.screening import AdaptiveScreening
from ...personalization.service import RecordNotFoundError
from ...personalization.sport_dna import SportDNA
from .evidence_review import (
    ClaimOption, DeliveryAuthority, DescriptiveRequest, Lane, PreparedReview, ReplayAdapter,
    ReplayResponse, ReviewResult, prepare_trusted_squat, score_replay,
)


class UnverifiedDelivery(Exception):
    pass


def _snapshot(access: UserDataAccess) -> IssuanceSnapshot:
    # Block A already implements this owner-scoped read in the Supabase repository.
    read = getattr(access.repository, "get_issuance_snapshot", None)
    if not callable(read):
        raise UnverifiedDelivery
    state = read(access.user_id)
    if not isinstance(state, IssuanceSnapshot):
        raise UnverifiedDelivery
    state = IssuanceSnapshot.model_validate(state.model_dump(), strict=True)
    if type(state.consent_event_id) is not int or state.consent_event_id < 1:
        raise UnverifiedDelivery
    return state


def _resolve(
    access: UserDataAccess, screening: AdaptiveScreening, library: PracticeLibrary,
    reference: AssessmentReference, attempt_id: UUID, lane: Lane, locale: Literal["en", "es"],
) -> tuple[AssessmentEvidence, PreparedReview]:
    before = _snapshot(access)
    row = screening.load_evidence(access.user_id, reference)
    if not isinstance(row, AssessmentEvidence):
        raise UnverifiedDelivery
    row = AssessmentEvidence.model_validate(row.model_dump(), strict=True)
    analysis = row.analysis
    authorization = row.authorization
    now = datetime.now(UTC)
    if (
        not row.matches(access.user_id, reference) or row.safety_conflict(now)
        or row.current_revision != before.safety_revision or analysis is None
        or analysis.attempt_id != attempt_id or analysis.source != "synthetic_fixture"
        or analysis.protocol != "bodyweight_v1" or analysis.outcome != "measured"
    ):
        raise UnverifiedDelivery
    stamp = DeliveryAuthority(
        owner_id=access.user_id, session_id=reference.session_id, decision_id=reference.safety_decision_id,
        attempt_id=attempt_id, safety_revision=before.safety_revision, consent_revision=before.consent_event_id,
        state=authorization.state, expires_at=authorization.expires_at,
    )
    if lane == "trusted_squat":
        request = GuidanceRequest(**reference.model_dump(), language=locale)
        prepared = prepare_trusted_squat(MovementGuidance(screening, library), stamp, request, now=now)
    elif lane == "descriptive" and locale == "en":
        safety = screening.check(access.user_id, authorization.safety_intake)
        if safety.status not in ("eligible", "caution") or Movement.SQUAT not in safety.allowed_movements:
            raise UnverifiedDelivery
        # Native Block A metric, with no mapping to the separate frozen P1 protocol.
        metrics = sorted(
            (metric for metric in analysis.joint_metrics if metric.name == "knee_flexion"
             and metric.side in ("left", "right") and 0 <= metric.value <= 180),
            key=lambda metric: metric.side,
        )
        if analysis.view != "side" or not metrics:
            raise UnverifiedDelivery
        options = tuple(
            ClaimOption(citation=f"fact-{index}", metric=metric.name, unit=metric.unit,
                        side=metric.side, classification="observed", definition_version=analysis.scoring_version,
                        reference_revision=None)
            for index, metric in enumerate(metrics, 1)
        )
        prepared = PreparedReview(
            lane, stamp, locale, None,
            DescriptiveRequest(locale="en", movement=Movement.SQUAT, protocol=analysis.protocol, options=options),
            required=frozenset({options[0].citation}), safety_snapshot=safety,
            local_descriptions=tuple(
                (option.citation, f"Synthetic squat recorded knee flexion: {metric.value:.6g} degrees ({metric.side}).")
                for option, metric in zip(options, metrics, strict=True)
            ),
        )
    else:
        raise UnverifiedDelivery
    if (
        prepared.request is None or _snapshot(access) != before
        or screening.load_evidence(access.user_id, reference) != row
        or datetime.now(UTC) >= authorization.expires_at
    ):
        raise UnverifiedDelivery
    return row, prepared


def deliver_replay(
    access: UserDataAccess, safe_gate: SafeGate, sport_dna: SportDNA, library: PracticeLibrary,
    reference: AssessmentReference, attempt_id: UUID, lane: Lane, locale: Literal["en", "es"],
    adapter: ReplayAdapter, case_id: str,
) -> ReviewResult:
    """Resolve authority from the authenticated repository before replay and before releasing text."""
    withheld = ReviewResult("withheld", "current_authority_unverified_or_changed", locale)
    if reference.data_mode != "synthetic" or reference.analysis_id is None:
        return withheld
    screening = AdaptiveScreening(access.repository, safe_gate, sport_dna)
    try:
        initial = _resolve(access, screening, library, reference, attempt_id, lane, locale)
        prepared = initial[1]
        replay = ReplayResponse(failure="disabled") if prepared.reason else adapter.replay(case_id)
        result = score_replay(prepared, replay)
        current = _resolve(access, screening, library, reference, attempt_id, lane, locale)
        return result if current == initial else withheld
    except (UnverifiedDelivery, ValidationError, RecordNotFoundError, RepositoryUnavailableError,
            AssessmentSafetyConflict, PermissionError, RequestError, TimeoutError):
        return withheld
