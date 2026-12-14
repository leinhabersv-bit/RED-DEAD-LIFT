"""Independent status and safety expectations for offline feedback."""

from dataclasses import replace
from datetime import timedelta
from uuid import UUID

import pytest

from app.movement.chain_x import PhaseSelection
from app.movement.edge_safe import Authority, evaluate_edge, inspect_capture
from app.movement.intervene_ai import (
    FeedbackEvent, FeedbackPolicy, FeedbackState, create_candidates, evaluate_candidate, update_feedback,
)
from app.movement.samie import ForecastInput, SafetySnapshot
from five_movement_cases import cases
from precog_cases import authored
from test_samie_risk_explain import baseline_for, observation, profile
from test_what_if_repair import run, setup

SAFE = SafetySnapshot(consent_active=True, session_active=True, assessment_current=True, revision=1)


def context(index=0, **options):
    item = observation(index)
    clip, now = item.evidence, item.analyzed_at
    capture = clip.capture
    authority = Authority(
        item.subject_id, item.session_id, capture.movement, capture.protocol, SAFE,
        now - timedelta(seconds=5), now+timedelta(minutes=1), now+timedelta(minutes=2),
        capture.safety_decision_id, 1,
    )
    summary = profile(item, **({"safety": SAFE} | options))
    edge = evaluate_edge(clip, now=now, authority=authority, profile=summary)
    return item, summary, authority, edge


def candidate_for(summary, edge, authority, *, category="observation", metric=None):
    return next(row for row in create_candidates(summary, edge, authority=authority)
                if row.category == category and (metric is None or row.metric == metric))


@pytest.mark.parametrize(("index", "category", "metric"), [
    (0, "observation", "projected_knee_angle_min"),
    (1, "timing", "repetition_duration"),
    (2, "timing", "stance_duration"),
    (3, "timing", "flight_duration"),
    (4, "observation", "trunk_inclination_max"),
])
def test_five_movement_descriptive_candidates(index, category, metric):
    _, summary, authority, edge = context(index)
    candidate = candidate_for(summary, edge, authority, category=category, metric=metric)
    assert evaluate_candidate(candidate, edge=edge, profile=summary, authority=authority).status == "eligible_for_review"
    assert candidate.evidence_ids and candidate.observation_ids
    assert not edge.coaching_authorized and not edge.assessment_authorized


@pytest.mark.parametrize(("changes", "expected"), [
    ({"observation_ids": ()}, "insufficient_evidence"),
    ({"subject_id": UUID(int=911)}, "withheld"),
    ({"protocol": "side_running_v1"}, "withheld"),
    ({"side": "right"}, "unsupported"),
    ({"category": "reference"}, "insufficient_evidence"),
    ({"source_version": "forged-version"}, "unsupported"),
    ({"consent_revision": 2}, "superseded"),
    ({"classification": "forecast"}, "unsupported"),
])
def test_candidate_validation(changes, expected):
    _, summary, authority, edge = context()
    candidate = candidate_for(summary, edge, authority, metric="projected_knee_angle_min")
    decision = evaluate_candidate(replace(candidate, **changes), edge=edge, profile=summary, authority=authority)
    assert decision.status == expected


def test_age_and_reference_lifecycle():
    item = observation()
    baseline = baseline_for(item)
    _, summary, authority, edge = context(baselines=(baseline,))
    candidate = candidate_for(summary, edge, authority, category="reference")
    assert evaluate_candidate(candidate, edge=edge, profile=summary, authority=authority).status == "eligible_for_review"
    denied = evaluate_candidate(candidate, edge=edge, profile=summary, authority=authority,
                                reference_revisions={baseline.baseline_id: 2})
    assert denied.status == "superseded"
    later = replace(edge, evaluated_at=candidate.expires_at)
    assert evaluate_candidate(candidate, edge=later, profile=summary, authority=authority).status == "expired"
    assert "reference_unavailable" in evaluate_candidate(
        replace(candidate_for(summary, edge, authority, metric="projected_knee_angle_min"), category="reference"),
        edge=edge, profile=summary, authority=authority,
    ).reasons


def test_bilateral_and_coordination_feedback():
    running = observation(2)
    _, summary, authority, edge = context(2, bilateral_metrics=("stance_duration",),
                                          verified_side_ids=frozenset({running.observation_id}))
    assert candidate_for(summary, edge, authority, category="bilateral").side is None
    selection = PhaseSelection("upward_lift", "upright_lockout", "left", "hip", "knee")
    _, summary, authority, edge = context(4, coordination=((selection, 1),))
    assert candidate_for(summary, edge, authority, category="coordination").side == "left"


def test_forecast_abstention_and_hypothetical_isolation():
    item, scenario = setup()
    case = authored()
    request = replace(case.request, capture=item.evidence.capture, comparison_key=item.capture.comparison_key)
    _, summary, authority, edge = context(forecasts=(ForecastInput(request, (), tuple(case.phases)),))
    hypothetical = run(item, scenario)
    candidates = create_candidates(summary, edge, authority=authority, scenarios=(hypothetical,))
    assert not any(candidate.category == "forecast" for candidate in candidates)
    estimate, = [candidate for candidate in candidates if candidate.category == "hypothetical"]
    assert estimate.classification == "hypothetical" and estimate.display_text.startswith("Hypothetical")
    assert not any(candidate.classification == "observed" and candidate.scenario_id for candidate in candidates)
    _, summary, authority, edge = context(forecasts=(ForecastInput(request, case.samples, tuple(case.phases)),))
    forecast = candidate_for(summary, edge, authority, category="forecast")
    assert forecast.classification == "forecast" and "Experimental forecast" in forecast.display_text


def test_conflict_withholds_affected_candidate_and_retains_notice():
    item, summary, authority, edge = context()
    original = candidate_for(summary, edge, authority, metric="projected_knee_angle_min")
    from app.movement.samie import Notice
    groups = tuple(replace(group, notices=(*group.notices, Notice(
        "current", "conflicting", "different_values", original.evidence_ids,
    ))) if group.dimension == "current" else group for group in summary.groups)
    conflict = replace(summary, groups=groups)
    result = evaluate_candidate(original, edge=edge, profile=conflict, authority=authority)
    assert result.status == "conflicting"
    notice = candidate_for(conflict, edge, authority, category="conflict")
    assert notice.evidence_ids == original.evidence_ids


@pytest.mark.parametrize(("changes", "reason", "state"), [
    ({"urgent": True}, "urgent_safety_decision", "safety_restricted"),
    ({"consultation": True}, "professional_consultation", "safety_restricted"),
    ({"persistent_pain": True}, "persistent_reported_pain", "safety_restricted"),
    ({"worsening_pain": True}, "worsening_reported_pain", "safety_restricted"),
    ({"restricted": True}, "movement_restricted", "safety_restricted"),
    ({"consent_active": False}, "consent_missing_or_withdrawn", "authorization_unavailable"),
    ({"session_active": False}, "session_stopped_or_expired", "session_invalidated"),
    ({"assessment_current": False}, "assessment_authorization_stale", "authorization_unavailable"),
    ({"revision": 2}, "safety_revision_mismatch", "authorization_unavailable"),
])
def test_authority_changes_suppress_previously_eligible_candidates(changes, reason, state):
    item, summary, authority, edge = context()
    now = edge.evaluated_at
    first = update_feedback(FeedbackState(), FeedbackEvent(1, now, authority), item.evidence, summary, now=now)
    restricted = replace(authority, safety=replace(SAFE, **changes))
    second = update_feedback(first.state, FeedbackEvent(2, now, restricted), item.evidence, summary, now=now)
    assert first.state.entries and not second.state.entries
    assert second.edge.state == state and reason in second.authoritative_restrictions
    assert not second.state.assessment_authorized and not second.state.coaching_authorized
    stale = update_feedback(second.state, FeedbackEvent(1, now, authority), item.evidence, summary, now=now)
    assert stale.event_status == "stale_event" and not stale.state.entries


def test_missing_authority_and_network_unavailability(monkeypatch):
    import socket
    monkeypatch.setattr(socket, "create_connection", lambda *a, **kw: pytest.fail("Unexpected network call"))
    item, summary, authority, edge = context()
    now = edge.evaluated_at
    for auth, available in ((None, True), (authority, False)):
        result = update_feedback(FeedbackState(), FeedbackEvent(1, now, auth, available),
                                 item.evidence, summary, now=now)
        assert result.edge.state == "authorization_unavailable"
        assert not result.state.entries and not result.edge.coaching_authorized


def test_session_expiry_and_capture_binding():
    item, summary, authority, edge = context()
    expired = evaluate_edge(item.evidence, now=authority.session_expires_at, authority=authority, profile=summary)
    assert expired.state == "session_invalidated" and not expired.capabilities
    new_capture = replace(item.evidence.capture, attempt_id=UUID(int=969))
    new_clip = replace(item.evidence, capture=new_capture)
    mismatch = evaluate_edge(new_clip, now=edge.evaluated_at, authority=authority, profile=summary)
    assert "profile_capture_binding_mismatch" in mismatch.reasons
    assert not create_candidates(summary, mismatch, authority=authority)


def test_duplicate_suppression_bounded_order_and_sticky_invalidation():
    item, summary, authority, edge = context()
    now = edge.evaluated_at
    policy = FeedbackPolicy(max_candidates=5)
    first = update_feedback(FeedbackState(), FeedbackEvent(1, now, authority), item.evidence, summary,
                            now=now, policy=policy)
    assert len(first.state.entries) == len(first.state.recent) == 5
    assert any(review.reasons == ("collection_limit",) for review in first.reviews)
    repeated = update_feedback(first.state, FeedbackEvent(1, now, authority), item.evidence, summary,
                               now=now, policy=policy)
    assert repeated.event_status == "repeated" and repeated.state == first.state
    next_time = now+timedelta(seconds=1)
    duplicate = update_feedback(first.state, FeedbackEvent(2, next_time, authority), item.evidence, summary,
                                now=next_time, policy=policy)
    assert {row.candidate.candidate_id for row in duplicate.state.entries} == {
        row.candidate.candidate_id for row in first.state.entries
    }
    assert any(review.reasons == ("duplicate_source_or_notice",) for review in duplicate.reviews)
    target = next(row.candidate.evidence_ids[0] for row in first.state.entries if row.candidate.evidence_ids)
    invalidated = update_feedback(first.state, FeedbackEvent(2, next_time, authority, True, frozenset({target})),
                                  item.evidence, summary, now=next_time, policy=policy)
    future = update_feedback(invalidated.state, FeedbackEvent(3, next_time, authority), item.evidence, summary,
                             now=next_time, policy=policy)
    assert all(target not in review.candidate.evidence_ids for review in future.state.entries)
    shuffled = replace(summary, groups=tuple(replace(group, evidence=tuple(reversed(group.evidence)))
                                              for group in reversed(summary.groups)))
    assert first.state == update_feedback(FeedbackState(), FeedbackEvent(1, now, authority), item.evidence, shuffled,
                                          now=now, policy=policy).state


def test_conflicting_equal_event_fails_closed():
    item, summary, authority, edge = context()
    now = edge.evaluated_at
    first = update_feedback(FeedbackState(), FeedbackEvent(1, now, authority), item.evidence, summary, now=now)
    ambiguous = update_feedback(first.state, FeedbackEvent(1, now, authority, False),
                                item.evidence, summary, now=now)
    assert ambiguous.event_status == "conflicting_event" and not ambiguous.state.entries
    repeated = update_feedback(ambiguous.state, FeedbackEvent(1, now, authority), item.evidence, summary, now=now)
    assert repeated.state.quarantined and not repeated.state.entries


def test_pose_input_validation_and_quality_options():
    item, summary, authority, edge = context()
    clip = cases()[0]
    first = clip.frames[0]
    joints = dict(first.left)
    joints["hip"] = replace(joints["hip"], x=3)
    bad = inspect_capture(item.evidence.capture, (replace(first, left=joints),), coordinates="normalized")
    assert bad.reason == "invalid_landmark_coordinates"
    assert inspect_capture(item.evidence.capture, (first, first), coordinates="normalized").reason == "timestamp_discontinuity"
    bad_view = inspect_capture(replace(item.evidence.capture, view="front"), clip.frames, coordinates="normalized")
    assert bad_view.reason == "incompatible_view"
    report = evaluate_edge(bad_view, now=edge.evaluated_at, authority=authority)
    assert report.state == "capture_unavailable"
    for failure, code in (("insufficient_observable_joints", "missing_landmarks"),
                          ("incomplete_squat", "incomplete_phases"),
                          ("excessive_tracking_loss", "occlusion_or_low_coverage")):
        failed = replace(item.evidence, outcome="abstained", reason=failure, measurements=(), observations=())
        report = evaluate_edge(failed, now=edge.evaluated_at, authority=authority)
        assert report.state == "tracking_degraded" and code in report.reasons
        assert report.capabilities == {"capture_quality"}


def test_invalid_measurement_units_and_missing_protocol():
    item, summary, authority, edge = context()
    candidate = candidate_for(summary, edge, authority)
    row = next(row for group in summary.groups for row in group.evidence if row.evidence_id in candidate.evidence_ids)
    result = evaluate_candidate(candidate, edge=edge, profile=summary, authority=authority,
                                known_evidence={row.evidence_id: replace(row, metric=replace(row.metric, unit="meters"))})
    assert result.status == "unsupported"
    clip = inspect_capture(replace(item.evidence.capture, protocol=""), (), coordinates="normalized")
    assert clip.reason == "unsupported_protocol"


def test_age_of_authority_and_change_of_subject_keep_output_private():
    item, summary, authority, edge = context()
    now = edge.evaluated_at
    first = update_feedback(FeedbackState(), FeedbackEvent(1, now, authority), item.evidence, summary, now=now)
    short = replace(authority, expires_at=now)
    evaluated = evaluate_edge(item.evidence, now=now, authority=short, profile=summary)
    assert evaluated.state == "authorization_unavailable"
    assert "authority_stale_or_not_yet_effective" in evaluated.reasons
    foreign = observation(serial=20, owner=57)
    foreign_summary = profile(foreign, safety=SAFE)
    foreign_authority = replace(authority, subject_id=foreign.subject_id)
    next_state = update_feedback(first.state, FeedbackEvent(2, now, foreign_authority),
                                 foreign.evidence, foreign_summary, now=now)
    assert next_state.reviews
    assert all(review.candidate.subject_id == foreign.subject_id for review in next_state.reviews)


def test_duplicate_quality_notices_and_safety_unthrottled():
    item, summary, authority, edge = context()
    now = edge.evaluated_at
    failed = replace(item.evidence, outcome="abstained", reason="insufficient_observable_joints")
    policy = FeedbackPolicy(max_candidates=1)
    first = update_feedback(FeedbackState(), FeedbackEvent(1, now, authority), failed, summary,
                            now=now, policy=policy)
    assert first.state.entries[0].candidate.category == "quality"
    later = now + timedelta(seconds=1)
    second = update_feedback(first.state, FeedbackEvent(2, later, authority), failed, summary,
                             now=later, policy=policy)
    assert second.state.entries == first.state.entries
    restriction = replace(authority, safety=replace(SAFE, urgent=True, consultation=True, worsening_pain=True))
    held = update_feedback(second.state, FeedbackEvent(3, later, restriction), failed, summary,
                           now=later, policy=policy)
    assert held.authoritative_restrictions == ("urgent_safety_decision", "professional_consultation",
                                               "worsening_reported_pain")
    assert not held.state.entries


def test_expired_evidence_and_assessment_permissions_stay_separate():
    item, summary, authority, edge = context()
    later = edge.evaluated_at + timedelta(seconds=35)
    stale_edge = evaluate_edge(item.evidence, now=later, authority=authority, profile=summary)
    candidate = candidate_for(summary, stale_edge, authority)
    assert evaluate_candidate(candidate, edge=stale_edge, profile=summary, authority=authority).status == "expired"
    assert not stale_edge.assessment_authorized


def test_invalidation_capacity_fails_closed():
    item, summary, authority, edge = context()
    now = edge.evaluated_at
    policy = FeedbackPolicy(max_candidates=1)
    event = FeedbackEvent(1, now, authority, True, frozenset(f"row-{n}" for n in range(17)))
    over = update_feedback(FeedbackState(), event, item.evidence, summary, now=now, policy=policy)
    assert over.state.invalidation_overflow and not over.state.entries
    assert "invalidation_capacity_exceeded" in over.authoritative_restrictions
    future = update_feedback(over.state, FeedbackEvent(2, now, authority),
                             item.evidence, summary, now=now, policy=policy)
    assert not future.state.entries
