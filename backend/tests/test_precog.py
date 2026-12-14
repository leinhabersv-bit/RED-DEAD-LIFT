from dataclasses import replace

import pytest

from app.movement.evidence import PhaseEvent
from app.movement.precog import ConfirmedPhase, ProjectedSample, compare_forecast, forecast, from_landmarks
from precog_cases import authored
from test_bio_history import build, record


@pytest.mark.parametrize("movement", range(5))
@pytest.mark.parametrize("horizon", [200,300,500])
def test_causal_linear_forecasts_match_held_out_equations(movement, horizon):
    case = authored(movement, horizon=horizon)
    result = forecast(case.request,case.samples,case.phases)
    assert result.predicted == pytest.approx(case.expected)
    assert result.model == "velocity" and result.target_ms == 500+horizon
    assert result.uncertainty.prediction_interval is None and result.uncertainty.confidence is None
    assert result == forecast(case.request,case.samples,case.phases)
    assert not result.trusted_coaching_eligible


@pytest.mark.parametrize(("pattern","reason"), [
    ("reversal","ambiguous_movement_transition"),("periodic","ambiguous_movement_transition"),
    ("gap","excessive_timestamp_gap"),("short","insufficient_observation_history"),
    ("occlusion","low_tracking_coverage"),("transition","insufficient_observation_history"),
    ("side_switch","anatomical_side_discontinuity"),
])
def test_abstention_gates(pattern,reason):
    case = authored(pattern=pattern)
    result = forecast(case.request,case.samples,case.phases)
    assert result.reason == reason and result.predicted is None


def test_future_samples_and_unconfirmed_phases_cannot_change_output():
    case = authored()
    baseline = forecast(case.request,case.samples,case.phases)
    future = ConfirmedPhase(PhaseEvent("bottom",450,1,"left"),540)
    for value in (120,None,float("nan")):
        samples = (*case.samples,ProjectedSample(600,"right",value))
        assert forecast(case.request,samples,(*case.phases,future)) == baseline


def test_baselines_and_numerical_bounds():
    constant = authored(pattern="constant")
    assert forecast(constant.request,constant.samples,constant.phases).model == "persistence"
    accelerated = authored(pattern="accelerating")
    a = forecast(accelerated.request,accelerated.samples,accelerated.phases,model="regularized_acceleration")
    b = forecast(accelerated.request,accelerated.samples,accelerated.phases,model="persistence")
    assert abs(a.predicted-accelerated.expected) < abs(b.predicted-accelerated.expected)
    case = authored()
    assert forecast(replace(case.request,horizon_ms=400),case.samples,case.phases).reason == "unsupported_horizon"
    assert forecast(replace(case.request,metric="hip_angle"),case.samples,case.phases).reason == "incompatible_measurement_definition"
    assert forecast(case.request,(*case.samples,case.samples[-1]),case.phases).reason == "invalid_timestamps"
    impossible = tuple(replace(sample,value=150+.05*sample.timestamp_ms) for sample in case.samples)
    assert forecast(case.request,impossible,case.phases,model="velocity").reason == "invalid_forecast_output"


def test_landmark_entry_retains_knee_angle_convention():
    from five_movement_cases import squat_frames
    case = authored()
    result = from_landmarks(replace(case.request,origin_ms=600,horizon_ms=200),squat_frames(),case.phases,model="persistence")
    assert result.predicted == pytest.approx(103, abs=1e-7)


def test_reference_rejects_analysis_not_available_at_origin():
    target = record(8)
    baseline = build([record(i) for i in range(1,6)],target).baseline
    case = authored()
    result = forecast(replace(case.request,capture=target.evidence.capture,comparison_key="same-setup"),
                      case.samples,case.phases)
    reference = compare_forecast(result,target,baseline)
    assert reference.forecast.reason == "incompatible_reference_context"


def test_compatible_reference_uses_prior_phase_offsets_and_rejects_future_creation():
    from datetime import timedelta
    from app.movement.squat_kernel import KneeSample

    target = record(8)
    case = authored()
    conditions = replace(target.evidence.conditions,last_frame_ms=500)
    target = replace(target,capture=replace(target.capture,evidence=replace(
        target.evidence,conditions=conditions,duration_ms=500,native=None)))
    rows = []
    for index in range(1,6):
        row = record(index)
        rep = row.evidence.observations[0]
        rep = replace(rep, phases=(PhaseEvent("descent",0,1,"left"), PhaseEvent("bottom",1100,1,"left")),
                      trace=(KneeSample(500,50),KneeSample(800,55)))
        rows.append(replace(row,capture=replace(row.capture,evidence=replace(row.evidence,observations=(rep,)))))
    baseline = build(rows,target).baseline
    request = replace(case.request,capture=target.evidence.capture,comparison_key="same-setup")
    result = forecast(request,case.samples,case.phases)
    references = compare_forecast(result,target,baseline)
    assert (references.observed.reference_count,references.observed.difference) == (5,5)
    assert references.forecast.difference == pytest.approx(9)
    assert references.forecast.baseline_id == baseline.baseline_id
    future = replace(baseline,created_at=target.analyzed_at+timedelta(seconds=1))
    assert compare_forecast(result,target,future).forecast.reason == "reference_leakage"
