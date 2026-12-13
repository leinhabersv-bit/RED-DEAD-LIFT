import json
from dataclasses import replace
from datetime import UTC, datetime
from pathlib import Path
from uuid import UUID

import pytest

from app.movement.evidence import AbstainedEvidence, CaptureBinding, MeasuredEvidence
from app.movement.offline_protocols import UnavailableAnalysis, analyze_offline
from app.movement.pose_processing import (
    ImageFrame, InvalidPoseInput, Landmark, TrackingPolicy, normalize_frames,
    projected_joint_angle, track_side,
)
from app.movement.synthetic_squat import SyntheticSquatAnalyzer
from synthetic_movement_harness import fixture_frames

POLICY = TrackingPolicy(("hip", "knee", "ankle"), 0.6, 120, 2, 0.01, maximum_speed_per_second=4)
LANDMARKS = {"hip": Landmark(0.4, 0.3, 1), "knee": Landmark(0.5, 0.5, 1), "ankle": Landmark(0.5, 0.8, 1)}
GOLDEN = json.loads((Path(__file__).parent / "fixtures" / "p1_movement_keyframes.json").read_text())


def frame(time, *, left=LANDMARKS, right=LANDMARKS):
    return ImageFrame(time, 640, 480, left, right)


def capture(**changes):
    now = datetime(2026, 1, 1, tzinfo=UTC)
    return replace(CaptureBinding(
        UUID(int=1), UUID(int=2), UUID(int=3), UUID(int=4), 1,
        "squat", "side_unloaded_squat_v1", "side", "synthetic", now, now,
    ), **changes)


@pytest.mark.parametrize("frames", [
    "invalid", [None], [frame(True)], [frame(4), frame(4)], [frame(5), frame(4)],
    [frame(-1)], [frame(120_001)], [replace(frame(0), width=0)],
    [replace(frame(0), height=True)],
    [frame(0, left={"hip": (0.4, 0.3, 1)})],
    [frame(0, left={"invented": None})],
    [frame(0, left={"hip": Landmark(float("nan"), 0.5, 1)})],
    [frame(0, left={"hip": Landmark(0.4, 0.3, float("inf"))})],
    [frame(0, left={"hip": Landmark(0.4, 0.3, True)})],
    [frame(0, left={"hip": Landmark(0.4, 1.1, 1)})],
])
def test_rejects_invalid_pose_input(frames):
    with pytest.raises(InvalidPoseInput):
        normalize_frames(frames, coordinates="normalized")


def test_pixel_normalization_and_aspect_corrected_angle():
    pixels = {name: Landmark(p.x * 640, p.y * 480, p.visibility) for name, p in LANDMARKS.items()}
    normalized, = normalize_frames([frame(10, left=pixels, right={})], coordinates="pixels")
    reference, = normalize_frames([frame(10, right={})], coordinates="normalized")
    points = tuple(normalized.point("left", joint, 0.65) for joint in POLICY.required_joints)
    assert normalized == reference
    assert points[0] == pytest.approx((0.4 * 640 / 480, 0.3))
    assert projected_joint_angle(*points) == pytest.approx(146.309932)
    assert projected_joint_angle(points[1], points[1], points[2]) is None


def test_tracking_does_not_switch_sides_across_missing_samples():
    frames = normalize_frames([
        frame(0), frame(40, left={}), frame(80, left={"hip": None}),
        frame(120), frame(160),
    ], coordinates="normalized")
    result = track_side(frames, POLICY)
    assert result.side == "left" and result.reason is None
    assert [[sample.timestamp_ms for sample in run] for run in result.segments] == [[0], [120, 160]]
    assert (result.tracking.usable_frames, result.tracking.coverage, result.tracking.longest_gap_ms) == (3, 0.6, 120)
    right = track_side(frames, POLICY, side="right")
    assert right.side == "right" and right.tracking.coverage == 1


def test_tracking_handles_unseen_joints_and_material_gaps():
    low = {**LANDMARKS, "hip": Landmark(0.4, 0.3, 0.01)}
    frames = normalize_frames([frame(0, left=low), frame(150, left=low), frame(200), frame(240)],
                              coordinates="normalized")
    assert track_side(frames, POLICY, side="left").reason == "excessive_tracking_loss"
    assert track_side(frames[:2], POLICY, side="left").reason == "insufficient_observable_joints"
    assert track_side(frames[:2], POLICY, side="left").tracking.longest_gap_ms == 150
    disjoint = track_side(normalize_frames([frame(0), frame(250)], coordinates="normalized"), POLICY)
    assert disjoint.reason == "excessive_tracking_loss"
    assert [len(run) for run in disjoint.segments] == [1, 1]
    assert track_side(frames[2:3], POLICY).reason == "insufficient_contiguous_tracking"


def test_noise_is_not_bridged_and_aspect_changes_abstain():
    spike = {**LANDMARKS, "hip": Landmark(0.75, 0.3, 1)}
    frames = normalize_frames([frame(0), frame(30, left=spike), frame(60), frame(90)], coordinates="normalized")
    result = track_side(frames, POLICY)
    assert [[p.timestamp_ms for p in run] for run in result.segments] == [[0], [60, 90]]
    unstable = normalize_frames([frame(0), replace(frame(30), width=750)], coordinates="normalized")
    assert track_side(unstable, POLICY).reason == "unstable_aspect"


def test_squat_dispatch_reuses_the_same_kernel_for_measured_and_abstention():
    binding = capture()
    squat = fixture_frames("complete_squat")
    images = []
    for sample in squat:
        legs = [
            {name: Landmark(joint.x, joint.y, joint.visibility)
             for name in ("hip", "knee", "ankle") if (joint := getattr(leg, name)) is not None} if leg else {}
            for leg in (sample.left, sample.right)
        ]
        images.append(ImageFrame(sample.timestamp_ms, round(900 * sample.aspect), 900, *legs))
    result = analyze_offline(binding, images, coordinates="normalized")
    assert isinstance(result, MeasuredEvidence)
    assert result == SyntheticSquatAnalyzer().analyze(binding, squat)
    assert result.confidence is None and result.conditions.scoring_version is None
    incomplete = analyze_offline(binding, images[:12], coordinates="normalized")
    assert isinstance(incomplete, AbstainedEvidence) and incomplete.reason == "incomplete_squat"
    assert analyze_offline(replace(binding, view="front"), images, coordinates="normalized") == UnavailableAnalysis(
        "incompatible_view"
    )
    assert analyze_offline(replace(binding, data_mode="real"), images, coordinates="normalized") == UnavailableAnalysis(
        "unsupported_data_mode"
    )
    assert analyze_offline(replace(binding, movement="jump"), images, coordinates="normalized") == UnavailableAnalysis(
        "unsupported_protocol"
    )


@pytest.mark.parametrize("case", GOLDEN["cases"], ids=lambda case: case["movement"])
def test_candidate_golden_keyframes_normalize_without_fabricating_measurements(case):
    def landmarks(row):
        return {joint: Landmark(*point, 1)
                for joint, point in zip(GOLDEN["landmark_order"], row, strict=bool(row))}

    frames = [ImageFrame(t, *GOLDEN["image_dimensions"], landmarks(left), landmarks(right))
              for t, left, right in case["keyframes"]]
    batch = normalize_frames(frames, coordinates=GOLDEN["coordinate_space"])
    observed_timestamps = {sample.timestamp_ms for sample in batch}
    assert set(case["oracle"]["events_ms"].values()) <= observed_timestamps
    if case["movement"] == "jump":
        events = case["oracle"]["events_ms"]
        assert events["landing"] - events["takeoff"] == case["oracle"]["flight_duration_ms"]
    result = analyze_offline(capture(movement=case["movement"], protocol=case["protocol"], view=case["view"]),
                             frames, coordinates="normalized")
    if case["movement"] in ("lunge", "running", "jump", "deadlift"):
        assert isinstance(result, AbstainedEvidence)
    else:
        assert result == UnavailableAnalysis("unsupported_analyzer")
