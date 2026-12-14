from dataclasses import replace
from uuid import UUID

import pytest

from app.movement.bio_memory import MetricSelection
from app.movement.cross_motion import (
    FEATURES, FeaturePoint, FeatureRequest, FeatureSeries, comparison_reason, extract, summarize,
)
from app.movement.fatigue_sense import analyze, describe
from test_bio_history import SELECTIONS, build, record

REQUESTS = (
    FeatureRequest("squat.duration", "left"), FeatureRequest("lunge.knee_range", "left"),
    FeatureRequest("running.stance", "left"), FeatureRequest("jump.settling"),
    FeatureRequest("deadlift.hip_range", "left"),
)


@pytest.mark.parametrize(("case", "expected"), [(0,1200), (1,90), (2,220), (3,None), (4,83.088772881)])
def test_five_feature_mappings(case, expected):
    item = record(8, case)
    feature = extract(item, REQUESTS[case], verified_side_ids=frozenset({item.observation_id}))
    assert feature.reason is None
    if expected is not None:
        assert feature.points[0].value == pytest.approx(expected)
    assert feature == extract(item, REQUESTS[case], verified_side_ids=frozenset({item.observation_id}))
    if REQUESTS[case].side:
        assert extract(item,REQUESTS[case]).reason == "ambiguous_side_identity"


def test_raw_features_do_not_compare_across_protocols_or_subjects():
    squat, run = record(8), record(9,2)
    ids = frozenset({squat.observation_id,run.observation_id})
    a = extract(squat,REQUESTS[0],verified_side_ids=ids)
    b = extract(run,FeatureRequest("running.duration","left"),verified_side_ids=ids)
    assert FEATURES[a.request.name].unit == FEATURES[b.request.name].unit
    assert comparison_reason(a,b) == "incompatible_feature"
    assert extract(squat,b.request,verified_side_ids=ids).reason == "incompatible_protocol"
    assert comparison_reason(a,replace(a,request=FeatureRequest(a.request.name,"right"))) == "incompatible_feature"
    assert comparison_reason(a,replace(a,context=(*a.context,"changed analyzer"))) == "incompatible_feature"
    assert summarize((squat,record(9,owner=2)),REQUESTS,verified_side_ids=ids).reason == "subject_mismatch"


def test_cross_motion_recurrence_uses_each_protocols_own_reference():
    jump = record(8,3,value=360)
    run = record(9,2)
    evidence = replace(run.evidence, observations=tuple(replace(row, measurements=tuple(
        replace(m,value=240) if m.name == "stance_duration" else m for m in row.measurements
    )) for row in run.evidence.observations))
    run = replace(run,capture=replace(run.capture,evidence=evidence))
    jump_ref = [record(i,3) for i in range(1,6)]
    run_ref = [record(i,2) for i in range(10,15)]
    # Assign distinct fixture identities but earlier capture times for the running reference.
    run_ref = [replace(row, analyzed_at=jump_ref[i].analyzed_at,
                       capture=replace(row.capture,evidence=replace(row.evidence,capture=replace(
                           row.evidence.capture,measured_at=jump_ref[i].captured_at,
                           capture_started_at=jump_ref[i].captured_at)))) for i,row in enumerate(run_ref)]
    reqs = (FeatureRequest("jump.flight"), REQUESTS[2])
    baselines = {"jump.flight": build(jump_ref,jump,SELECTIONS[3]).baseline,
                 "running.stance": build(run_ref,run,SELECTIONS[2]).baseline}
    all_rows = [jump,run,*run_ref,*jump_ref]
    ids = frozenset(row.observation_id for row in all_rows)
    result = summarize((run,jump),reqs,baselines=baselines,verified_side_ids=ids)
    assert [entry.reference.difference for entry in result.features] == [40,20]
    assert result.recurring == (("movement_timing","above_own_reference",(jump.observation_id,run.observation_id)),)
    assert result == summarize((jump,run),reqs,baselines=baselines,verified_side_ids=ids)
    assert summarize((jump,), reqs).missing_requests == (reqs[1],)
    assert summarize((jump_ref[-1],),reqs,baselines=baselines).features[0].reference.reason == "reference_leakage"


def authored(values, times=None):
    times = times or [1000*i for i in range(len(values))]
    return FeatureSeries(REQUESTS[0],UUID(int=1),UUID(int=2),UUID(int=3),None,
                         tuple(FeaturePoint(i,t,v) for i,(t,v) in enumerate(zip(times,values,strict=True),1)))


def test_independently_authored_temporal_changes():
    rising = describe(authored([100,110,120,130,140,150],[0,1000,2000,4000,5000,6000]))
    assert (rising.early_median,rising.late_median,rising.signed_change,rising.slope_per_repetition) == (110,140,30,10)
    assert rising.percent_change == pytest.approx(300/11)
    assert rising.slope_per_second == pytest.approx(8)
    assert rising.direction == "increasing" and rising.deviation_pattern == "none"
    assert describe(authored([100,110,120,160,170,180])).deviation_pattern == "sustained"
    assert describe(authored([150,140,130,120,110,100])).direction == "decreasing"
    assert describe(authored([100]*6)).direction == "stable"
    outlier = describe(authored([100,100,100,100,100,800]))
    assert outlier.direction == "stable" and outlier.deviation_pattern == "isolated"
    assert outlier.early_iqr == 0 and outlier.late_iqr == 350
    assert describe(authored([0,0,0,20,20,20])).percent_reason == "zero_reference"
    assert describe(replace(authored([100,110,120,130,140,150]),request=REQUESTS[1])).percent_reason == "unsuitable_percentage_scale"
    assert not rising.trusted_coaching_eligible and rising.confidence is None


def test_missing_repetitions_and_quality_gates():
    samples = authored([100]*7)
    assert describe(replace(samples,points=samples.points[:5])).reason == "insufficient_repetitions"
    assert describe(replace(samples, expected_points=8)).reason == "missing_repetition_metrics"
    assert describe(replace(samples,points=(*samples.points[:2],*samples.points[3:]))).reason == "discontinuous_repetitions"
    item = record(8)
    conditions = replace(item.evidence.conditions,tracking=replace(item.evidence.conditions.tracking,coverage=.4))
    bad = replace(item,capture=replace(item.capture,evidence=replace(item.evidence,conditions=conditions,native=None)))
    assert analyze(bad,REQUESTS[0],verified_side_ids=frozenset({bad.observation_id})).reason == "insufficient_tracking"


def test_six_registry_squats_and_frozen_historical_reference():
    from five_movement_cases import squat_frames
    from app.movement.bio_twin import freeze
    from app.movement.unified_evidence import evaluate_offline

    frames = tuple(replace(frame, timestamp_ms=frame.timestamp_ms + n * 1500)
                   for n in range(6) for frame in squat_frames())

    def session(index):
        item = record(index)
        evidence = evaluate_offline(item.evidence.capture, frames, coordinates="normalized")
        return replace(item,capture=replace(item.capture,evidence=evidence))

    target = session(8)
    history = [session(i) for i in range(1,6)]
    baseline = freeze(build(history,target).baseline,at=target.analyzed_at)
    result = analyze(target, REQUESTS[0], baseline=baseline,
                     verified_side_ids=frozenset(row.observation_id for row in (*history,target)))
    assert result.reason is None and result.direction == "stable"
    assert result.early_median == result.late_median == 1500
    assert result.reference.reference_median == 1500 and result.reference.difference == 0
    assert result.reference.revision == baseline.revision and baseline.state == "frozen"
