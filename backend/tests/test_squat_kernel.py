from dataclasses import replace
from math import cos, radians, sin

import pytest

from app.movement.squat_kernel import (
    AbstainedSquat, InvalidSquatInput, Leg, MeasuredSquat, PoseJoint, SquatFrame,
    SquatRepetition, analyze_squat,
)

ASPECT = 1.6
CYCLE = [160, 160, 160, 143, 130, 110, 103, 100, 101, 108, 120, 141, 160, 160, 160]


def leg_at(angle, visibility=1):
    direction = radians(angle)
    return Leg(
        hip=PoseJoint(0.5, 0.32, visibility),
        knee=PoseJoint(0.5, 0.5, visibility),
        ankle=PoseJoint(0.5 + 0.18 * sin(direction) / ASPECT,
                        0.5 - 0.18 * cos(direction), visibility),
    )


def frames_for(angles=CYCLE):
    return [
        SquatFrame(index * 100, ASPECT, left=leg_at(angle) if angle is not None else None)
        for index, angle in enumerate(angles)
    ]


def analyze(frames, **kwargs):
    return analyze_squat(frames, **{"movement": "squat", "view": "side", **kwargs})


def assert_abstained(result, reason):
    assert isinstance(result, AbstainedSquat)
    assert result.outcome == "abstained"
    assert result.reason == reason
    assert result.confidence is None
    assert not hasattr(result, "samples")
    assert not hasattr(result, "repetitions")
    assert not hasattr(result, "score")


def test_measured_squat_preserves_projected_angles_and_observed_phase_order():
    frames = frames_for()
    result = analyze(frames)
    assert result == analyze(frames)
    assert isinstance(result, MeasuredSquat)
    assert result.repetitions == (SquatRepetition(0, 300, 600, 1000, 1200),)
    assert result.completed_repetitions == 1
    assert [sample.angle_degrees for sample in result.samples] == CYCLE
    assert [sample.timestamp_ms for sample in result.samples] == list(range(0, 1500, 100))
    assert (result.min_angle_degrees, result.max_angle_degrees) == (100, 160)
    assert result.tracking.coverage == 1
    assert result.tracking.longest_gap_ms == 100
    assert result.conditions.side == "left"
    assert result.conditions.duration_ms == 1400
    assert result.conditions.protocol == "side_unloaded_squat_v1"
    assert result.conditions.reference_aspect == ASPECT
    assert result.conditions.angle_unit == "degrees"
    assert result.conditions.scoring_version is None
    assert result.confidence is None


def test_two_complete_repetitions_and_trailing_partial_take():
    result = analyze(frames_for(CYCLE + CYCLE + CYCLE[:8]))
    assert isinstance(result, MeasuredSquat)
    assert result.completed_repetitions == 2
    assert [rep.completion_ms for rep in result.repetitions] == [1200, 2700]


@pytest.mark.parametrize(("angles", "reason"), [
    (CYCLE[:12], "incomplete_squat"),
    (CYCLE[:13], "incomplete_squat"),
    ([160] * 15, "no_squat_detected"),
    (CYCLE[:8], "capture_too_short"),
    ([], "capture_too_short"),
    ([None] * 15, "insufficient_observable_joints"),
    ([None] * 8 + CYCLE[8:], "excessive_tracking_loss"),
    (CYCLE[:7] + [None] + CYCLE[8:], "incomplete_squat"),
    (CYCLE[:7] + [147] + CYCLE[8:], "unreliable_phase_evidence"),
    ([160, 160, 160, 143, 130, 113, 106, 105, 106, 112, 121, 143, 160, 160, 160], "incomplete_squat"),
    (CYCLE[:13] + [145, 145], "incomplete_squat"),
])
def test_abstention_cases(angles, reason):
    assert_abstained(analyze(frames_for(angles)), reason)


@pytest.mark.parametrize("name", ["hip", "knee"])
def test_required_joint_never_imputed(name):
    frames = [replace(frame, left=replace(frame.left, **{name: None})) for frame in frames_for()]
    assert_abstained(analyze(frames), "insufficient_observable_joints")


def test_non_moving_occlusion_does_not_change_valid_repetition_count():
    frames = frames_for(CYCLE + [160] * 4)
    frames[-2] = replace(frames[-2], left=leg_at(160, visibility=0.649))
    measured = analyze(frames)
    assert measured.completed_repetitions == 1
    assert measured.samples[-2].angle_degrees is None
    assert measured.tracking.coverage == 18 / 19


def test_visibility_boundary_is_shared_with_replay():
    frames = [replace(frame, left=leg_at(angle, visibility=0.65))
              for frame, angle in zip(frames_for(), CYCLE, strict=True)]
    assert analyze(frames).completed_repetitions == 1


def test_side_never_switches_even_when_other_leg_has_full_tracking():
    frames = [replace(frame, right=frame.left) for frame in frames_for()]
    frames[7] = replace(frames[7], left=None)
    result = analyze(frames)
    assert result.conditions.side == "left"
    assert_abstained(result, "incomplete_squat")
    assert analyze(frames, locked_side="right").completed_repetitions == 1


def test_gap_and_aspect_change_abstain():
    frames = frames_for()
    assert_abstained(analyze([replace(frame, timestamp_ms=frame.timestamp_ms + (400 if index >= 6 else 0))
                              for index, frame in enumerate(frames)]), "excessive_tracking_loss")
    assert_abstained(analyze([*frames[:-1], replace(frames[-1], aspect=2)]), "unstable_aspect")


def test_valid_incompatible_view_and_known_movement_abstain():
    assert_abstained(analyze(frames_for(), view="front"), "incompatible_view")
    assert_abstained(analyze(frames_for(), movement="lunge"), "incompatible_movement")


@pytest.mark.parametrize("change", [
    {"timestamp_ms": 0}, {"timestamp_ms": -1}, {"timestamp_ms": True},
    {"timestamp_ms": 100.5}, {"aspect": float("nan")}, {"aspect": 0}, {"aspect": "1.6"},
    {"left": {"hip": None}}, {"left": Leg(PoseJoint(float("inf"), 0.4, 1), None, None)},
    {"left": Leg(PoseJoint(0.4, 0.4, -0.2), None, None)},
])
def test_malformed_frame_raises_distinct_input_error(change):
    frames = frames_for()
    frames[1] = replace(frames[1], **change)
    with pytest.raises(InvalidSquatInput):
        analyze(frames)


def test_invalid_metadata_and_batch_size_raise():
    for metadata in ({"movement": "other"}, {"view": "left"}, {"locked_side": "front"}):
        with pytest.raises(InvalidSquatInput):
            analyze(frames_for(), **metadata)
    with pytest.raises(InvalidSquatInput):
        analyze(frames_for([160] * 241))


def test_pause_and_irregular_sampling_use_elapsed_time():
    extended = CYCLE[:8] + [100, 100] + CYCLE[8:]
    frames = frames_for(extended)
    staggered = [replace(frame, timestamp_ms=frame.timestamp_ms + 20 * (index // 2))
                 for index, frame in enumerate(frames)]
    result = analyze(staggered)
    assert result.completed_repetitions == 1
    assert result.repetitions[0].bottom_ms == staggered[6].timestamp_ms
    assert result.repetitions[0].completion_ms == staggered[14].timestamp_ms


@pytest.mark.parametrize("batch", ["", b"", bytearray(), None])
def test_non_frame_sequence_is_invalid(batch):
    with pytest.raises(InvalidSquatInput):
        analyze(batch)


def test_inclusive_depth_and_standing_thresholds_have_stable_phase_events():
    angles = [155, 155, 155, 144, 130, 115, 105, 105, 105, 108, 115, 140, 155, 155, 155]
    result = analyze(frames_for(angles))
    assert result.repetitions == (SquatRepetition(0, 300, 600, 1000, 1200),)
    assert_abstained(analyze(frames_for([max(angle, 106) for angle in angles])), "incomplete_squat")
