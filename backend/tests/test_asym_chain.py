from dataclasses import replace

import pytest

from app.movement.asym_x import compare_bilateral
from app.movement.bio_memory import MetricSelection
from app.movement.bio_twin import reference_difference
from app.movement.chain_x import PhaseSelection, coordinate, onset_consistency, session_onset_lag
from app.movement.deadlift_analyzer import HingeSample
from app.movement.unified_evidence import evaluate_offline
from running_landmark_fixture import LEFT, RIGHT, running_frames
from test_bio_history import build, record


def runner(index=8, stance=220, *, left_stance=220, occluded=False):
    item = record(index, 2)
    frames = running_frames(replace(LEFT, stance_ms=left_stance), replace(RIGHT, stance_ms=stance))
    if occluded:
        frames = [replace(frame, right={}) for frame in frames]
    evidence = evaluate_offline(item.evidence.capture, frames, coordinates="normalized")
    return replace(item, capture=replace(item.capture, evidence=evidence))


def bilateral(item, name="stance_duration"):
    return compare_bilateral(item, name, verified_side_ids=frozenset({item.observation_id}))


@pytest.mark.parametrize(("left", "right", "expected"), [(220,220,0), (240,220,200*20/460), (220,260,-200*40/480)])
def test_authored_stance_percentages(left, right, expected):
    result = bilateral(runner(8, right, left_stance=left))
    assert result.eligible and result.pairs >= 2
    assert result.left == left and result.right == right
    assert result.signed_percent == pytest.approx(expected)
    assert result.absolute_percent == pytest.approx(abs(expected))
    assert result.difference_sd == 0 and not result.trusted_coaching_eligible


def test_bilateral_rejects_unknown_anatomy_and_missing_or_unsupported_pair():
    item = runner()
    assert compare_bilateral(item, "stance_duration", verified_side_ids=frozenset()).reason == "ambiguous_side_identity"
    assert bilateral(runner(occluded=True)).reason == "insufficient_tracking"
    assert bilateral(record(8), "projected_knee_angle_min").reason == "bilateral_protocol_unavailable"
    assert bilateral(record(8, 1), "lead_knee_min").reason == "insufficient_aligned_pairs"
    assert bilateral(record(8, 3), "knee_flexion_at_landing").reason == "bilateral_protocol_unavailable"
    assert bilateral(record(8, 4), "knee_angle_min").reason == "bilateral_protocol_unavailable"
    angle = bilateral(item, "knee_flexion_max")
    assert angle.eligible and angle.percent_reason == "unsuitable_percentage_scale"
    assert angle.signed_percent is None


def test_bilateral_reference_differences_and_leakage():
    target = runner(8,260)
    rows = [runner(i) for i in range(1,6)]
    baseline = build(rows,target,MetricSelection("cadence","clip")).baseline
    difference = reference_difference(baseline,target,lambda item: bilateral(item).signed_difference)
    assert difference.reference_count == 5 and difference.reference_median == 0 and difference.difference == -40
    assert difference.baseline_id == baseline.baseline_id and difference.revision == 1
    assert reference_difference(baseline,rows[-1],lambda item: bilateral(item).signed_difference).reason == "reference_leakage"
    assert reference_difference(baseline,record(8,2,key="other"),lambda item: bilateral(item).signed_difference).reason == "incompatible_capture_context"
    assert reference_difference(baseline,record(8,2,owner=2),lambda item: bilateral(item).signed_difference).reason == "subject_mismatch"


PHASE = PhaseSelection("upward_lift","upright_lockout","left","hip","knee")


def trace_record(index=8, *, times=(0,20,40,70,100), hip=(100,110,120,130,140), knee=(130,130,140,150,160)):
    item = record(index,4)
    original, = item.evidence.observations
    phases = tuple(replace(event,timestamp_ms=times[-1] if event.phase == PHASE.end else times[0])
                   for event in original.phases if event.phase in (PHASE.start,PHASE.end))
    trace = tuple(HingeSample(t,(0,0),(0,0),(0,0),a,b,10) for t,a,b in zip(times,hip,knee,strict=True))
    evidence = replace(item.evidence, observations=(replace(original,phases=phases,trace=trace),))
    return replace(item,capture=replace(item.capture,evidence=evidence))


def test_coordination_signed_offsets_and_normalized_time():
    item = trace_record()
    result = coordinate(item,PHASE,1)
    assert result.reason is None and result.onset_lag_ms == 20
    assert result.first_change == 40 and result.second_change == 30
    assert result.normalized[1].interpolated and result.normalized[1].first == 105
    assert result.original_samples[2] == (40,120,140)
    assert result == coordinate(item,PHASE,1)
    inverse = coordinate(item,replace(PHASE,first="knee",second="hip"),1)
    assert inverse.onset_lag_ms == -20
    synchronized = coordinate(trace_record(knee=(120,130,140,150,160)),PHASE,1)
    assert synchronized.onset_lag_ms == 0 and synchronized.correlation == pytest.approx(1)
    assert not synchronized.trusted_coaching_eligible


def test_coordination_handles_gaps_flat_signals_ambiguous_peaks_and_short_traces():
    assert coordinate(trace_record(times=(0,20,40,70,200)),PHASE,1).reason == "tracking_discontinuity"
    flat = coordinate(trace_record(knee=(130,)*5),PHASE,1)
    assert flat.onset_lag_ms is None and flat.correlation is None
    plateau = coordinate(trace_record(hip=(100,100,120,140,140)),PHASE,1)
    assert plateau.peak_lag_ms is None
    assert coordinate(trace_record(times=(0,20,40),hip=(100,120,140),knee=(130,135,140)),
                      PHASE,1).reason == "insufficient_samples"
    assert coordinate(trace_record(),replace(PHASE,end="completed"),1).reason == "incompatible_phase"
    assert coordinate(trace_record(knee=(130,130,None,150,160)),PHASE,1).reason == "metric_unavailable"
    noise = coordinate(trace_record(hip=(100,105,100,100,100)),PHASE,1)
    assert noise.onset_lag_ms is None
    assert onset_consistency(trace_record(),PHASE) is None


def test_coordination_reference_uses_compatible_baseline_versions():
    target = trace_record(8,knee=(120,130,140,150,160))
    rows = [trace_record(i) for i in range(1,6)]
    baseline = build(rows,target,MetricSelection("hip_angle_min","repetition","left")).baseline
    result = reference_difference(baseline,target,lambda row: session_onset_lag(row,PHASE))
    assert (result.reference_median,result.difference,result.reference_count) == (20,-20,5)


def test_lunge_opposite_leads_preserve_anatomy_under_mirroring():
    from lunge_landmark_fixture import lunge_frames

    item = record(8,1)
    for mirror in (False, True):
        frames = lunge_frames("left", mirrored=mirror) + lunge_frames("right", offset=1740, mirrored=mirror)
        evidence = evaluate_offline(item.evidence.capture, frames, coordinates="normalized")
        result = bilateral(replace(item, capture=replace(item.capture,evidence=evidence)), "lead_knee_min")
        assert result.eligible and result.pairs == 1
        assert result.left == pytest.approx(90) and result.right == pytest.approx(90)


def test_zero_denominator_and_unequal_cycle_count_do_not_invent_pairs():
    item = runner()
    rows = tuple(replace(row, measurements=tuple(
        replace(m,value=0) if m.name == "stance_duration" else m for m in row.measurements
    )) for row in item.evidence.observations)
    evidence = replace(item.evidence,observations=rows)
    zero = bilateral(replace(item,capture=replace(item.capture,evidence=evidence)))
    assert zero.eligible and zero.percent_reason == "zero_denominator" and zero.signed_percent is None
    assert zero.pairs <= min(len(evidence.native.left.cycles), len(evidence.native.right.cycles))
