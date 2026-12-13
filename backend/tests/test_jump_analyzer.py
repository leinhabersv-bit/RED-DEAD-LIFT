from dataclasses import replace
from math import atan2, degrees

import pytest

from app.movement.evidence import AbstainedEvidence
from app.movement.jump_analyzer import PROTOCOL, MeasuredJumpEvidence
from app.movement.offline_protocols import UnavailableAnalysis, analyze_offline
from app.movement.pose_processing import InvalidPoseInput
from jump_landmark_fixture import LANDING_MS, TAKEOFF_MS, jump_frames
from test_offline_pose_processing import capture

PHASES = ["setup", "preparation", "propulsion", "takeoff", "flight", "landing",
          "landing_absorption", "stabilization", "completed"]


def analyze(frames, **options):
    return analyze_offline(capture(**({"movement": "jump", "protocol": PROTOCOL} | options)),
                           frames, coordinates="normalized")


def timing(rep):
    return {phase.phase: phase.timestamp_ms for phase in rep.phases}


def value(rep, name, side=None):
    return next(m.value for m in rep.measurements if m.name == name and m.side == side)


def test_complete_jump_matches_independent_geometry_and_contact_oracle():
    result = analyze(jump_frames())
    assert isinstance(result, MeasuredJumpEvidence), result
    rep, = result.repetitions
    assert list(timing(rep)) == PHASES
    assert list(timing(rep).values()) == sorted(timing(rep).values())
    assert timing(rep)["takeoff"] == TAKEOFF_MS
    assert timing(rep)["landing"] == LANDING_MS
    assert value(rep, "flight_duration") == 320
    assert value(rep, "vertical_hip_displacement") == pytest.approx(.16)
    assert value(rep, "knee_flexion_at_landing", "left") == pytest.approx(0)
    bottom = next(row for row in rep.trace if row.timestamp_ms == 860)
    assert bottom.knee_flexion[0] == pytest.approx(2 * degrees(atan2(.10, .15)))
    assert bottom.hip_angle[0] == pytest.approx(180 - degrees(atan2(.10, .15)))
    assert value(rep, "landing_knee_flexion_change", "left") == pytest.approx(bottom.knee_flexion[0])
    assert result.confidence is None and result.conditions.tracking.coverage == 1
    assert all(anchor.origin == "estimated" for anchor in result.phases)


def test_repeat_consistency_and_different_depths():
    result = analyze(jump_frames() + jump_frames(offset=1300, preparation_depth=.10, landing_depth=.14))
    assert isinstance(result, MeasuredJumpEvidence)
    first, second = result.repetitions
    assert value(second, "landing_knee_flexion_max", "left") > value(first, "landing_knee_flexion_max", "left")
    assert next(m.value for m in result.measurements if m.name == "repeated_flight_duration_range") == 0
    expected = value(second, "preparation_knee_flexion_max", "left")
    assert expected != pytest.approx(value(first, "preparation_knee_flexion_max", "left"))


def test_mirroring_and_irregular_timebase():
    a, b = (analyze(jump_frames(mirror=mirror)) for mirror in (True, False))
    assert isinstance(a, MeasuredJumpEvidence) and isinstance(b, MeasuredJumpEvidence)
    assert a.phases == b.phases
    times = sorted(set(range(0, 1300, 23)) | {TAKEOFF_MS, LANDING_MS})
    result = analyze(jump_frames(times=times))
    assert isinstance(result, MeasuredJumpEvidence)
    assert value(result.repetitions[0], "flight_duration") == pytest.approx(320, abs=25)


@pytest.mark.parametrize(("end", "reason"), [
    (960, "insufficient_capture_duration"),
    (1080, "incomplete_stabilization"),
])
def test_truncated_clip_abstains(end, reason):
    result = analyze([f for f in jump_frames() if f.timestamp_ms < end])
    assert isinstance(result, AbstainedEvidence) and result.reason == reason


def test_incomplete_takeoff_and_missing_landing():
    frames = jump_frames()
    for time, reason in ((400, "incomplete_takeoff"), (580, "incomplete_jump")):
        frozen = next(f for f in frames if f.timestamp_ms == time)
        candidate = [f if f.timestamp_ms <= time else replace(frozen, timestamp_ms=f.timestamp_ms) for f in frames]
        result = analyze(candidate)
        assert isinstance(result, AbstainedEvidence) and result.reason in (reason, "ambiguous_landing")


def test_clipping_occlusion_and_raw_timestamp_gap():
    frames = jump_frames()
    clipped = [replace(f, left={**f.left, "foot_index": replace(f.left["foot_index"], y=1)})
               if f.timestamp_ms == LANDING_MS else f for f in frames]
    assert analyze(clipped).reason == "feet_out_of_frame"
    occluded = [replace(f, right={}) if 680 <= f.timestamp_ms <= 860 else f for f in frames]
    assert analyze(occluded).reason == "excessive_tracking_loss"
    assert isinstance(analyze([replace(f, right={}) if f.timestamp_ms == LANDING_MS else f
                               for f in frames]), AbstainedEvidence)
    assert analyze([f for f in frames if not 620 <= f.timestamp_ms <= 740]).reason == "timestamp_discontinuity"
    with pytest.raises(InvalidPoseInput):
        analyze([frames[0], *frames])


def test_static_stepping_and_wrong_protocol_view():
    frames = jump_frames()
    static = [replace(frames[0], timestamp_ms=f.timestamp_ms) for f in frames]
    assert analyze(static).reason == "no_jump_detected"
    def step(leg, time):
        shift = min(max(time - 400, 0) / 2400, .16)
        return {name: replace(point, x=point.x + shift) for name, point in leg.items()}
    stepping = [replace(f, left=step(frames[min(i, 19)].left, f.timestamp_ms),
                        right=frames[min(i, 19)].right) for i, f in enumerate(frames)]
    assert isinstance(analyze(stepping), AbstainedEvidence)
    assert analyze(frames, view="front") == UnavailableAnalysis("incompatible_view")
    assert analyze(frames, protocol="side_single_leg_jump_v1") == UnavailableAnalysis("unsupported_protocol")


def test_degenerate_knee_geometry_is_metric_level_unavailability():
    frames = [replace(f, left={**f.left, "knee": f.left["hip"]}) for f in jump_frames()]
    result = analyze(frames)
    assert isinstance(result, MeasuredJumpEvidence)
    rep, = result.repetitions
    assert all(row.knee_flexion[0] is None for row in rep.trace)
    assert not any(m.side == "left" and "knee" in m.name for m in rep.measurements)
    assert value(rep, "flight_duration") == 320


def test_noisy_lift_without_sustained_clearance_cannot_complete():
    frames = jump_frames()
    candidate = [f if f.timestamp_ms <= TAKEOFF_MS else
                 replace(frames[20], timestamp_ms=f.timestamp_ms) for f in frames]
    assert isinstance(analyze(candidate), AbstainedEvidence)


def test_aspect_drift_and_single_foot_lift_are_rejected():
    frames = jump_frames()
    assert analyze([replace(f, width=650) if f.timestamp_ms >= 500 else f for f in frames]).reason == "unstable_capture"
    one_foot = [replace(f, right={**f.right, **{key: frames[0].right[key] for key in ("ankle", "heel", "foot_index")}})
                for f in frames]
    assert analyze(one_foot).reason == "ambiguous_takeoff"
