from dataclasses import replace
from math import atan2, degrees

import pytest

from app.movement.deadlift_analyzer import PROTOCOL, MeasuredDeadliftEvidence
from app.movement.evidence import AbstainedEvidence
from app.movement.offline_protocols import UnavailableAnalysis, analyze_offline
from app.movement.pose_processing import InvalidPoseInput
from deadlift_landmark_fixture import hinge_frames
from test_offline_pose_processing import capture


def analyze(frames, **options):
    return analyze_offline(capture(**({"movement": "deadlift", "protocol": PROTOCOL} | options)),
                           frames, coordinates="normalized")


def metrics(rep):
    return {row.name: row.value for row in rep.measurements}


def test_complete_hinge_matches_authored_geometry():
    result = analyze(hinge_frames())
    assert isinstance(result, MeasuredDeadliftEvidence), result
    rep, = result.repetitions
    assert [e.phase for e in rep.phases] == [
        "setup", "upward_lift", "upright_lockout", "lowering", "return_to_setup", "completed",
    ]
    assert all(a.timestamp_ms < b.timestamp_ms for a, b in zip(rep.phases, rep.phases[1:]))
    setup = rep.trace[0]
    assert setup.trunk_inclination == pytest.approx(degrees(atan2(.20, .10)))
    assert setup.hip_angle == pytest.approx(180 - degrees(atan2(.20, .10) + atan2(.05, .14)))
    assert setup.knee_angle == pytest.approx(180 - degrees(atan2(.05, .14) + atan2(.02, .16)))
    assert metrics(rep)["hip_angle_max"] == pytest.approx(180)
    assert metrics(rep)["hip_vertical_excursion"] == pytest.approx(.10)
    assert metrics(rep)["shoulder_vertical_excursion"] == pytest.approx(.20)
    assert "knee_minus_hip_half_extension_time" in metrics(rep)
    assert rep.projected_pattern == "hip_dominant_projection"
    assert result.confidence is None and result.conditions.tracking.coverage == 1


def test_repeated_depths_produce_observable_consistency_range():
    result = analyze(hinge_frames() + hinge_frames(offset=1280, depth=.04))
    assert isinstance(result, MeasuredDeadliftEvidence)
    shallow, deep = result.repetitions
    change = abs(metrics(deep)["hip_angle_min"] - metrics(shallow)["hip_angle_min"])
    assert change > 5
    assert next(m.value for m in result.measurements if m.name == "repeated_hip_angle_min_range") == change


def test_mirror_and_variable_timing():
    positive = analyze(hinge_frames())
    mirrored = analyze(hinge_frames(mirror=True))
    assert isinstance(mirrored, MeasuredDeadliftEvidence)
    assert positive.phases == mirrored.phases
    assert metrics(positive.repetitions[0]) == pytest.approx(metrics(mirrored.repetitions[0]))
    irregular = analyze(hinge_frames(times=sorted(set(range(0, 1280, 23)) | {180,500,700,1020})))
    assert isinstance(irregular, MeasuredDeadliftEvidence)


@pytest.mark.parametrize(("freeze", "reason"), [
    (180, "incomplete_lift"), (360, "incomplete_lockout"), (620, "incomplete_lowering"), (860, "incomplete_return"),
])
def test_partial_cycle_never_counts(freeze, reason):
    frames = hinge_frames()
    fixed = next(f for f in frames if f.timestamp_ms == freeze)
    result = analyze([f if f.timestamp_ms <= freeze else replace(fixed,timestamp_ms=f.timestamp_ms) for f in frames])
    assert isinstance(result, AbstainedEvidence) and result.reason == reason


def test_short_static_and_squat_like_inputs():
    frames = hinge_frames()
    assert analyze(frames[:45]).reason == "insufficient_capture_duration"
    upright = frames[25]
    assert analyze([replace(upright,timestamp_ms=f.timestamp_ms) for f in frames]).reason == "static_or_no_hinge_detected"
    squat = [replace(f, left={**f.left,"shoulder":replace(f.left["hip"],y=f.left["hip"].y-.2),
                               "knee":replace(f.left["knee"],x=.68)},
                     right={}) for f in frames]
    assert analyze(squat).reason == "ambiguous_or_squat_like_pattern"


def test_missing_degenerate_or_split_anatomical_tracking():
    frames = hinge_frames()
    assert analyze([replace(f,left={},right={}) for f in frames]).reason == "insufficient_observable_joints"
    invalid = [replace(f,left={**f.left,"knee":f.left["hip"]},right={}) for f in frames]
    assert analyze(invalid).reason == "degenerate_joint_geometry"
    split = [replace(f,left={} if f.timestamp_ms >= 600 else f.left,
                     right={} if f.timestamp_ms < 600 else f.right) for f in frames]
    assert analyze(split).reason == "anatomical_side_discontinuity"
    occluded = [replace(f,left={},right={}) if 460 <= f.timestamp_ms <= 580 else f for f in frames]
    assert analyze(occluded).reason == "excessive_tracking_loss"


def test_timestamp_gap_view_variant_and_camera_aspect():
    frames = hinge_frames()
    assert analyze([f for f in frames if not 420 <= f.timestamp_ms <= 560]).reason == "timestamp_discontinuity"
    with pytest.raises(InvalidPoseInput):
        analyze([frames[0], *frames])
    assert analyze(frames, view="front") == UnavailableAnalysis("incompatible_view")
    assert analyze(frames, protocol="side_loaded_deadlift_v1") == UnavailableAnalysis("unsupported_protocol")
    assert analyze([replace(f,width=660) if f.timestamp_ms >= 400 else f for f in frames]).reason == "unstable_capture"


def test_brief_upright_threshold_crossing_cannot_complete():
    frames = hinge_frames()
    partial = frames[19]
    noisy = [replace(partial,timestamp_ms=f.timestamp_ms) if 400 <= f.timestamp_ms <= 740 and f.timestamp_ms != 500 else f
             for f in frames]
    assert isinstance(analyze(noisy), AbstainedEvidence)
