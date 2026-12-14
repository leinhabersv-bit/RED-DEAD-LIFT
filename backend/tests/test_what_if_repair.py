"""Offline sensitivity and reacquisition acceptance with authored numeric expectations."""

from dataclasses import replace
from datetime import timedelta
from uuid import UUID

import pytest

from app.movement.bio_memory import BioMemory
from app.movement.chain_x import PhaseSelection
from app.movement.repair import diagnose
from app.movement.samie import SafetySnapshot
from app.movement.what_if import Scenario, simulate
from five_movement_cases import cases
from app.movement.unified_evidence import evaluate_offline
from test_samie_risk_explain import AGE, baseline_for, observation, profile

COORD = ((PhaseSelection("upward_lift", "upright_lockout", "left", "hip", "knee"), 1),)
SAFE = SafetySnapshot(consent_active=True, session_active=True, assessment_current=True, revision=1)


def setup(index=0, metric="projected_knee_angle_min", operation="angle_delta", delta=5, **options):
    item = observation(index)
    source = next(row for group in profile(item, **options).groups for row in group.evidence if row.metric.name == metric)
    scenario = Scenario(UUID(int=500), item.subject_id, item.session_id, source.protocol, source.evidence_id,
                        item.analyzed_at, operation, delta, source.metric.unit, source.side)
    return item, scenario


def run(item, scenario, **kwargs):
    options = dict(as_of=item.analyzed_at, max_age=AGE, safety=SAFE)
    return simulate(item, scenario, **(options | kwargs))


@pytest.mark.parametrize(("idx", "metric", "op", "delta", "before", "after", "unit"), [
    (0, "projected_knee_angle_min", "angle_delta", 5, 100, 105, "degrees"),
    (1, "repetition_duration", "duration_delta", 30, 1260, 1290, "milliseconds"),
    (2, "stance_duration", "duration_delta", 10, 220, 230, "milliseconds"),
    (3, "stabilization_duration", "duration_delta", -20, 280, 260, "milliseconds"),
    (4, "hip_knee_onset_lag", "coordination_delta", -10, 20, 10, "milliseconds"),
])
def test_authored_sensitivity_examples(idx, metric, op, delta, before, after, unit):
    extra = {"coordination": COORD} if idx == 4 else {}
    item, scenario = setup(idx, metric, op, delta, **extra)
    result = run(item, scenario, **extra)
    assert result.reason is None
    assert result.source.value == pytest.approx(before)
    assert result.output.value == pytest.approx(after)
    assert result.output.metric.unit == unit
    assert result.output.simulated_only and result.simulated_only
    assert result.calibrated_confidence is None and not result.coaching_authorized
    assert result == run(item, scenario, **extra)
    assert run(item, replace(scenario, delta=delta / 2), **extra).output.value == pytest.approx((before+after)/2)


def test_anatomically_verified_bilateral_difference():
    item = observation(2)
    item, scenario = setup(2, "stance_duration", "bilateral_delta", 5,
                           bilateral_metrics=("stance_duration",), verified_side_ids=frozenset({item.observation_id}))
    # The current group comes first, so explicitly select the ASYM-X result.
    source = next(row for group in profile(item, bilateral_metrics=("stance_duration",),
                                          verified_side_ids=frozenset({item.observation_id})).groups
                  for row in group.evidence if row.source == "asym_x")
    scenario = replace(scenario, evidence_id=source.evidence_id, side=None)
    assert run(item, scenario).reason == "ineligible_source_evidence"
    result = run(item, scenario, bilateral_side_verified=True)
    assert result.output.value == result.source.value + 5
    assert result.output.metric.definition == "Anatomical left minus right in matched observations"


@pytest.mark.parametrize(("update", "reason"), [
    ({"side": "right"}, "anatomical_side_mismatch"),
    ({"unit": "meters"}, "incompatible_unit"),
    ({"protocol": "side_running_v1"}, "incompatible_protocol"),
    ({"subject_id": UUID(int=999)}, "source_identity_mismatch"),
    ({"operation": "duration_delta"}, "unsupported_metric_or_operation"),
    ({"delta": 11}, "perturbation_outside_bounds"),
    ({"delta": float("nan")}, "invalid_perturbation"),
    ({"coupled_evidence_ids": ("another_joint",)}, "coupled_perturbation_unsupported"),
])
def test_scenario_rejects_incompatible_or_out_of_bounds_sources(update, reason):
    item, scenario = setup()
    outcome = run(item, replace(scenario, **update))
    assert outcome.reason == reason and outcome.source is outcome.output is None


def test_timestamp_future_leakage_staleness_and_references():
    item, scenario = setup()
    baseline = baseline_for(item)
    result = run(item, scenario, baselines=(baseline,))
    assert result.references[0].observed_difference == 0
    assert result.references[0].simulated_difference == 5
    assert result.anatomical_explanation_id == scenario.evidence_id
    aged = run(item, scenario, baselines=(baseline,), max_age=timedelta(hours=2))
    assert aged.output and not aged.references
    assert "stale_reference" in {notice.reason for notice in aged.source_notices}
    future = run(item, scenario, baselines=(replace(baseline, created_at=item.analyzed_at+timedelta(seconds=1)),))
    assert not future.references
    assert "future_reference_creation" in {notice.reason for notice in future.source_notices}
    bad = run(item, scenario, baselines=(replace(baseline, unit="milliseconds"),))
    assert not bad.references
    assert "incompatible_reference_definition_or_statistics" in {notice.reason for notice in bad.source_notices}
    assert run(item, replace(scenario, created_at=scenario.created_at.replace(tzinfo=None))).reason == "invalid_timestamp"
    assert run(item, replace(scenario, created_at=scenario.created_at+timedelta(seconds=1))).output is None
    later = scenario.created_at+AGE+timedelta(seconds=1)
    stale = run(item, replace(scenario, created_at=later), as_of=later)
    assert stale.output is None and "stale_observation" in {notice.reason for notice in stale.source_notices}


def test_forecast_and_history_isolation(monkeypatch):
    import socket
    monkeypatch.setattr(socket, "create_connection", lambda *a, **kw: pytest.fail("Unexpected network call"))
    item, scenario = setup()
    history = BioMemory(item.subject_id, (item,))
    original = profile(item)
    result = run(item, scenario)
    for synthetic in (result, result.output):
        with pytest.raises(ValueError, match="measured_history_requires_history_observation"):
            history.append(synthetic)
    assert history.observations == (item,)
    assert profile(item) == original
    assert result.hypothetical_availability == "separate_simulated_overlay"


@pytest.mark.parametrize(("reason", "code"), [
    ("insufficient_observable_joints", "missing_landmarks"),
    ("excessive_tracking_loss", "occlusion_or_low_coverage"),
    ("incomplete_squat", "incomplete_phases"),
    ("timestamp_discontinuity", "timestamp_or_input_discontinuity"),
    ("insufficient_contiguous_tracking", "tracking_gap"),
    ("capture_too_short", "inadequate_duration"),
    ("ambiguous_side_identity", "side_ambiguity"),
])
def test_capture_diagnostics_neutral_guidance(reason, code):
    item = observation()
    clip = replace(item.evidence, reason=reason, outcome="abstained", measurements=(), observations=())
    report = diagnose(clip, safety=SAFE, requested_metrics=("projected_knee_angle_min", "invented"))
    gaps = {gap.code: gap for gap in report.gaps}
    assert {"reference_missing", "bilateral_missing", "trend_insufficient", "forecast_insufficient",
            "confidence_uncalibrated", "unsupported_metric"} <= gaps.keys()
    assert report.state == "capture_quality_options"
    assert gaps[code].suggestion
    assert gaps[code].affected_metrics == ("projected_knee_angle_min",)
    assert not report.assessment_authorized and not report.coaching_authorized


@pytest.mark.parametrize(("safety_change", "restriction"), [
    ({"urgent": True}, "urgent_safety_decision"),
    ({"consultation": True}, "professional_consultation"),
    ({"restricted": True}, "movement_restricted"),
    ({"persistent_pain": True}, "persistent_reported_pain"),
    ({"worsening_pain": True}, "worsening_reported_pain"),
    ({"consent_active": False}, "consent_missing_or_withdrawn"),
    ({"session_active": False}, "session_stopped_or_expired"),
    ({"assessment_current": False}, "assessment_authorization_stale"),
    ({"revision": 2}, "safety_revision_mismatch"),
])
def test_reacquisition_suppressed_at_boundary(safety_change, restriction):
    item, scenario = setup()
    clip = replace(item.evidence, reason="incomplete_squat", outcome="abstained", measurements=(), observations=())
    safety = replace(SAFE, **safety_change)
    result = run(item, scenario, safety=safety)
    report = diagnose(clip, safety=safety)
    assert result.safety_restrictions == report.safety_restrictions == (restriction,)
    assert not result.coaching_authorized
    assert report.state == "suppressed_by_safe_gate"
    assert all(gap.suggestion is None and gap.reacquisition_prohibited for gap in report.gaps)


def test_profile_restrictions_and_reference_diagnostics():
    item = observation()
    baseline = replace(baseline_for(item), unit="milliseconds")
    samie = profile(item, baselines=(baseline,), safety=replace(SAFE, urgent=True))
    report = diagnose(item.evidence, safety=SAFE, profile=samie)
    assert "incompatible_baseline" in {gap.code for gap in report.gaps}
    assert report.state == "suppressed_by_safe_gate"
    mismatched = profile(observation(1))
    assert "incompatible_profile" in {gap.code for gap in diagnose(item.evidence, safety=SAFE, profile=mismatched).gaps}


def test_wrong_view():
    item = observation()
    clip = replace(item.evidence, capture=replace(item.evidence.capture, view="front"))
    report = diagnose(clip, safety=SAFE)
    assert any(gap.code == "unsupported_view" and gap.suggestion for gap in report.gaps)


def test_geometry_bound_and_forecast_sources():
    item, scenario = setup(metric="projected_knee_angle_max")
    evidence = item.evidence
    metrics = tuple(replace(row, value=179) if row.name == "projected_knee_angle_max" else row
                    for row in evidence.measurements)
    item = replace(item, capture=replace(item.capture, evidence=replace(evidence, measurements=metrics, native=None)))
    assert run(item, scenario).reason == "perturbation_outside_bounds"
    assert run(item, replace(scenario, evidence_id=f"{item.observation_id}:precog:invented")).output is None


def test_truncated_real_fixture_emits_capture_gap():
    item = observation()
    clip = evaluate_offline(item.evidence.capture, cases()[0].frames[:6], coordinates="normalized")
    assert clip.outcome == "abstained"
    gaps = {gap.code for gap in diagnose(clip, safety=SAFE).gaps}
    assert gaps.intersection({"incomplete_phases", "inadequate_duration"})
