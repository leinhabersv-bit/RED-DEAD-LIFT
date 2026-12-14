"""Authored synthetic expectations for the private P1.15 handoff."""

from dataclasses import replace
from datetime import timedelta
from decimal import Decimal
from uuid import UUID

import pytest

from app.movement import bio_twin, chain_x
from app.movement.bio_memory import BioMemory, HistoryObservation, MetricSelection
from app.movement.cross_motion import FeatureRequest
from app.movement.explain_x import explain_profile
from app.movement.risk_map import map_evidence
from app.movement.samie import (
    RESEARCH_WEIGHT_TOTAL, ForecastInput, SafetySnapshot, build_profile,
)
from app.movement.unified_evidence import VersionedObservation, evaluate_offline
from five_movement_cases import cases
from precog_cases import authored

AGE = timedelta(days=7)


def observation(index=0, *, serial=10, days=0, owner=2, session=3, offset=None):
    case = cases()[index]
    measured = case.binding.measured_at + timedelta(days=days)
    start = measured - timedelta(milliseconds=offset if offset is not None else case.frames[-1].timestamp_ms)
    binding = replace(case.binding, attempt_id=UUID(int=serial), owner_id=UUID(int=owner),
                      session_id=UUID(int=session), measured_at=measured, capture_started_at=start)
    coordinates = "normalized"
    value = evaluate_offline(binding, case.frames, coordinates=coordinates)
    return HistoryObservation(UUID(int=serial), measured, VersionedObservation(value, "reviewed fixture geometry"))


def profile(item=None, **kwargs):
    item = item or observation()
    options = dict(as_of=item.analyzed_at, max_age=AGE)
    return build_profile(item, **(options | kwargs))


def group(output, name):
    return next(row for row in output.groups if row.dimension == name)


def reasons(output, name):
    return {row.reason for row in group(output, name).notices}


@pytest.mark.parametrize(("index", "expected", "region"), [
    (0, {"repetition_duration", "projected_knee_angle_min", "completed_repetitions"}, "knee"),
    (1, {"repetition_duration", "lead_knee_min", "trunk_inclination_max"}, "trunk"),
    (2, {"cycle_duration", "stance_duration", "knee_flexion_max"}, "knee"),
    (3, {"flight_duration", "stabilization_duration", "vertical_hip_displacement"}, "hip"),
    (4, {"hip_angle_min", "knee_angle_min", "repetition_duration", "trunk_inclination_max"}, "trunk"),
])
def test_five_authored_movements(index, expected, region):
    item = observation(index)
    output = profile(item)
    current = group(output, "current")
    assert expected <= {row.metric.name for row in current.evidence}
    assert output.independent_observation_ids == (item.observation_id,)
    assert output.scalar is output.calibrated_confidence is None
    mapped = map_evidence(output)
    assert region in {row.region for row in mapped.regions}
    assert "ankle" in mapped.unavailable_regions
    assert "forecast_missing" in reasons(output, "forecast")
    assert group(output, "exposure").status == "insufficient"
    assert "eligible_personal_reference_missing" in reasons(output, "current")
    assert RESEARCH_WEIGHT_TOTAL == Decimal(".95")


def baseline_for(target):
    history = BioMemory(target.subject_id, tuple(
        observation(serial=serial, days=serial-20, session=serial) for serial in range(15, 20)
    ))
    return bio_twin.create_baseline(
        history, target, MetricSelection("projected_knee_angle_min", "clip", "left"),
        baseline_id=UUID(int=90), created_at=target.analyzed_at - timedelta(hours=1),
    ).baseline


def test_reference_lineage_and_deduplication():
    target = observation()
    baseline = baseline_for(target)
    output = profile(target, additional=(target, target), baselines=(baseline,),
                     cross_requests=(FeatureRequest("squat.knee_min", "left"),))
    rows = group(output, "current").evidence
    row = next(row for row in rows if row.kind == "reference")
    assert row.value == 0 and row.direction == "unchanged"
    assert row.reference.contributor_ids == tuple(UUID(int=i) for i in range(15, 20))
    assert row.lineage[0] in {r.evidence_id for r in rows if r.kind != "reference"}
    assert output.independent_observation_ids == (target.observation_id,)
    assert output.cross_motion.recurring == ()


@pytest.mark.parametrize(("mutation", "expected"), [
    ("revision", "invalid_baseline_revision_or_state"),
    ("future", "future_reference_creation"),
    ("leak", "ineligible_reference_or_contributor_leakage"),
    ("definitions", "incompatible_reference_definition_or_statistics"),
    ("side", "ineligible_reference_or_contributor_leakage"),
    ("versions", "conflicting_reference_revisions_or_identity"),
])
def test_references_fail_closed(mutation, expected):
    target = observation()
    baseline = baseline_for(target)
    alternatives = {
        "revision": (replace(baseline, revision=0),),
        "future": (replace(baseline, created_at=target.analyzed_at + timedelta(seconds=1)),),
        "leak": (replace(baseline, reference=(*baseline.reference, target)),),
        "definitions": (replace(baseline, selection=MetricSelection("projected_knee_angle_max", "clip", "left")),),
        "side": (replace(baseline, selection=replace(baseline.selection, side="right")),),
        "versions": (baseline, replace(baseline, revision=2)),
    }
    output = profile(target, baselines=alternatives[mutation])
    assert expected in reasons(output, "current")
    assert all(row.reference is None for row in group(output, "current").evidence)


def test_rejects_subject_protocol_future_and_stale_sources():
    target = observation()
    foreign = observation(serial=18, owner=99)
    output = profile(target, additional=(foreign, observation(1, serial=14),
                    observation(serial=22, days=1), observation(serial=28, days=-8)))
    assert {"subject_mismatch", "incompatible_session_or_protocol", "future_observation",
            "stale_observation"} <= reasons(output, "current")
    assert output.independent_observation_ids == (target.observation_id,)
    rejected, = (notice for notice in group(output, "current").notices if notice.reason == "subject_mismatch")
    assert rejected.observation_ids == rejected.evidence_ids == ()
    explanation = next(row for row in explain_profile(output) if row.explanation_id == "current:availability")
    assert "subject mismatch" in explanation.text
    assert foreign.observation_id not in explanation.observation_ids
    assert str(foreign.observation_id) not in repr(map_evidence(output))
    with pytest.raises(ValueError, match="invalid_observation_identity"):
        replace(target, observation_id=UUID(int=0))


def test_source_conflict_and_stable_order():
    target = observation()
    second = observation(serial=20)
    duplicate_id = replace(second, observation_id=target.observation_id)
    first = profile(target, additional=(second, duplicate_id))
    assert first == profile(target, additional=(duplicate_id, second))
    assert "contradictory_source_identity" in reasons(first, "current")
    assert target.observation_id not in first.independent_observation_ids


def test_coverage_abstention_side_and_phase():
    item = observation()
    value = item.evidence
    conditions = replace(value.conditions, tracking=replace(value.conditions.tracking, coverage=.40))

    def modified(**changes):
        return replace(item, capture=replace(item.capture, evidence=replace(value, native=None, **changes)))

    assert "insufficient_tracking_coverage" in reasons(profile(modified(conditions=conditions)), "current")
    denied = modified(outcome="abstained", reason="synthetic_abstention", measurements=(), observations=())
    assert reasons(profile(denied), "current") >= {"synthetic_abstention"}
    first = value.observations[0]
    assert "inconsistent_phase_or_side" in reasons(profile(modified(
        observations=(replace(first, side="right"),),
    )), "current")


@pytest.mark.parametrize("n", [0, 2])
def test_forecast_segregation_and_abstention(n):
    target = observation(n)
    case = authored(n)
    request = replace(case.request, capture=target.evidence.capture,
                      comparison_key=target.capture.comparison_key)
    input_row = ForecastInput(request, case.samples, tuple(case.phases))
    output = profile(target, forecasts=(input_row, input_row))
    row, = group(output, "forecast").evidence
    assert row.kind == "forecast" and row.target_ms == 800 and row.confidence is None
    assert row.value == pytest.approx(64)
    assert row.support_ms[1] == 500
    assert output.independent_observation_ids == (target.observation_id,)
    assert group(output, "forecast").status == "uncalibrated"
    assert any("Experimental forecast" in e.text for e in explain_profile(output))
    denied = profile(target, forecasts=(replace(input_row, samples=()),))
    assert not group(denied, "forecast").evidence
    assert group(denied, "forecast").notices


def test_bilateral_running_and_single_side_lunge():
    running = observation(2)
    result = profile(running, bilateral_metrics=("stance_duration",),
                     verified_side_ids=frozenset({running.observation_id}))
    row, = group(result, "bilateral").evidence
    assert row.metric.unit == "milliseconds" and row.side is None
    assert not group(profile(running, bilateral_metrics=("stance_duration",)), "bilateral").evidence
    assert not group(profile(observation(1), bilateral_metrics=("lead_knee_min",)), "bilateral").evidence


def test_coordination_and_sparse_cross_relationships():
    deadlift = observation(4)
    selected = chain_x.PhaseSelection("upward_lift", "upright_lockout", "left", "hip", "knee")
    output = profile(deadlift, coordination=((selected, 1),),
                     cross_requests=(FeatureRequest("running.stance", "left"),))
    assert group(output, "coordination").evidence
    assert output.cross_motion.recurring == ()
    assert output.cross_motion.missing_requests == (FeatureRequest("running.stance", "left"),)


@pytest.mark.parametrize(("changes", "reason"), [
    ({"urgent": True}, "urgent_safety_decision"),
    ({"consultation": True}, "professional_consultation"),
    ({"persistent_pain": True}, "persistent_reported_pain"),
    ({"worsening_pain": True}, "worsening_reported_pain"),
    ({"restricted": True}, "movement_restricted"),
    ({"consent_active": False}, "consent_missing_or_withdrawn"),
    ({"session_active": False}, "session_stopped_or_expired"),
    ({"assessment_current": False}, "assessment_authorization_stale"),
    ({"revision": 2}, "safety_revision_mismatch"),
])
def test_safety_cannot_be_overridden(changes, reason):
    target = observation()
    safety = replace(SafetySnapshot(consent_active=True, session_active=True,
                                    assessment_current=True, revision=1), **changes)
    case = authored()
    forecast = ForecastInput(replace(case.request, capture=target.evidence.capture,
                                     comparison_key=target.capture.comparison_key), case.samples, tuple(case.phases))
    output = profile(target, safety=safety, forecasts=(forecast,), baselines=(baseline_for(target),))
    assert group(output, "current").evidence and group(output, "forecast").evidence
    assert output.safety_restrictions == (reason,)
    assert output.coaching_authorized is False
    if "pain" in reason:
        assert "reported_pain_remains_authoritative" in reasons(output, "current")


def test_repeated_and_reordered_explanations_are_grounded():
    a, b, c = observation(), observation(serial=11), observation(serial=12)
    one = explain_profile(profile(a, additional=(b, c)))
    assert one == explain_profile(profile(a, additional=(c, b)))
    assert one == explain_profile(profile(a, additional=(b, c)))
    duration = next(item for item in one if item.evidence and item.evidence.source == "phase_x")
    assert "setup-to-completion" in duration.text
    assert duration.evidence.metric.unit == "milliseconds"
    assert duration.observation_ids == (a.observation_id,)


def test_preserves_conflicting_values_and_maps_conflict_to_knee():
    first, second = observation(), observation(serial=11)
    metrics = tuple(replace(m, value=110) if m.name == "projected_knee_angle_min" else m
                    for m in second.evidence.measurements)
    second = replace(second, capture=replace(second.capture, evidence=replace(
        second.evidence, measurements=metrics, native=None,
    )))
    output = profile(first, additional=(second,))
    assert group(output, "current").status == "conflicting"
    values = {round(r.value) for r in group(output, "current").evidence if r.metric.name == "projected_knee_angle_min"}
    assert values == {100, 110}
    assert "conflicting_evidence" in next(region.categories for region in map_evidence(output).regions
                                          if region.region == "knee" and region.side == "left")


def test_causal_prefix_does_not_use_future_observation_samples():
    item = observation()
    case = authored()
    supplied = ForecastInput(replace(case.request, capture=item.evidence.capture,
                                     comparison_key=item.capture.comparison_key), case.samples, tuple(case.phases))
    future = replace(supplied, samples=(*supplied.samples, replace(supplied.samples[-1], timestamp_ms=650, value=175)))
    assert profile(item, forecasts=(supplied,)) == profile(item, forecasts=(future,))
    invalid = replace(supplied, request=replace(supplied.request, origin_ms=5000))
    assert not group(profile(item, forecasts=(invalid,)), "forecast").evidence


def test_within_session_change_remains_descriptive():
    item = observation()
    frames = tuple(replace(frame, timestamp_ms=frame.timestamp_ms + n * 1500)
                   for n in range(6) for frame in cases()[0].frames)
    binding = replace(item.evidence.capture,
                      capture_started_at=item.captured_at - timedelta(milliseconds=frames[-1].timestamp_ms))
    evidence = evaluate_offline(binding, frames, coordinates="normalized")
    item = replace(item, capture=replace(item.capture, evidence=evidence))
    result = profile(item, trend_requests=(FeatureRequest("squat.duration", "left"),),
                     verified_side_ids=frozenset({item.observation_id}))
    row, = group(result, "within_session").evidence
    assert (row.kind, row.value, row.direction) == ("trend", 0, "stable")
    assert "Within-session change" in next(e.text for e in explain_profile(result) if e.evidence == row)


@pytest.mark.parametrize(("reference_now", "reference_later", "observed_sign", "forecast_sign"), [
    (50, 70, "higher", "lower"),
    (60, 55, "lower", "higher"),
])
def test_phase_matched_reference_conflict(reference_now, reference_later, observed_sign, forecast_sign):
    from app.movement.squat_kernel import KneeSample

    target = observation()
    original = target.evidence
    cutoff = original.capture.capture_started_at + timedelta(milliseconds=500)
    prefix = replace(target, analyzed_at=cutoff, capture=replace(target.capture, evidence=replace(
        original, capture=replace(original.capture, measured_at=cutoff), observations=(), duration_ms=500, native=None,
        conditions=replace(original.conditions, first_frame_ms=0, last_frame_ms=500),
    )))
    historical = []
    for serial in range(15, 20):
        item = observation(serial=serial, days=serial-20, session=serial)
        rep = item.evidence.observations[0]
        phases = tuple(replace(phase, timestamp_ms=t) for phase, t in zip(
            rep.phases, (0, 0, 900, 1000, 1200), strict=True,
        ))
        rep = replace(rep, phases=phases, trace=(KneeSample(500, reference_now), KneeSample(800, reference_later)))
        historical.append(replace(item, capture=replace(item.capture, evidence=replace(
            item.evidence, observations=(rep,), native=None,
        ))))
    baseline = bio_twin.create_baseline(
        BioMemory(target.subject_id, tuple(historical)), target,
        MetricSelection("projected_knee_angle_min", "clip", "left"),
        baseline_id=UUID(int=91), created_at=target.analyzed_at - timedelta(hours=1),
    ).baseline
    case = authored()
    supplied = ForecastInput(replace(case.request, capture=prefix.evidence.capture,
                                     comparison_key=target.capture.comparison_key), case.samples, tuple(case.phases), prefix)
    output = profile(target, forecasts=(supplied,), baselines=(baseline,))
    observed, = (row for row in group(output, "current").evidence if row.source == "precog_reference")
    predicted, = (row for row in group(output, "forecast").evidence if row.source == "precog_reference")
    assert (observed.direction, predicted.direction) == (observed_sign, forecast_sign)
    assert observed.value == pytest.approx(55 - reference_now)
    assert predicted.value == pytest.approx(64 - reference_later)
    assert "opposite_reference_directions" in reasons(output, "forecast")
    assert output.independent_observation_ids == (target.observation_id,)
