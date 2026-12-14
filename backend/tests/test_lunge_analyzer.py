from dataclasses import replace
from math import atan2, degrees

import pytest

from app.movement.evidence import AbstainedEvidence
from app.movement.lunge_analyzer import PROTOCOL, MeasuredLungeEvidence
from app.movement.offline_protocols import UnavailableAnalysis, analyze_offline
from app.movement.pose_processing import InvalidPoseInput
from lunge_landmark_fixture import lunge_frames
from test_offline_pose_processing import capture

PHASES = ("setup", "forward_step", "descent", "bottom", "ascent", "recovery", "completed")


def analyze(frames, **options):
    binding = capture(**({"movement": "lunge", "protocol": PROTOCOL} | options))
    return analyze_offline(binding, frames, coordinates="normalized")


def only_metrics(rep):
    return {metric.name: metric.value for metric in rep.measurements}


@pytest.mark.parametrize("side", ["left", "right"])
def test_forward_lunge_known_geometry_and_ordered_anchors(side):
    result = analyze(lunge_frames(side))
    assert isinstance(result, MeasuredLungeEvidence), result
    assert result.confidence is None and result.findings is None
    assert result.conditions.source == "synthetic_fixture"
    assert result.conditions.tracking.coverage == 1
    rep, = result.repetitions
    assert rep.lead == side and rep.facing == 1
    assert tuple(anchor.phase for anchor in rep.anchors) == PHASES
    assert all(a.timestamp_ms < b.timestamp_ms for a, b in zip(rep.anchors, rep.anchors[1:]))
    samples = {sample.timestamp_ms: sample for sample in rep.trace}
    bottom = samples[820]
    assert bottom.lead_knee_degrees == pytest.approx(90)
    assert bottom.lead_hip_degrees == pytest.approx(90 - degrees(atan2(0.06, 0.22)))
    assert bottom.trunk_inclination_degrees == pytest.approx(degrees(atan2(0.06, 0.22)))
    assert bottom.rear_knee_degrees == pytest.approx(180 - degrees(atan2(0.02, 0.12) + atan2(0.02, 0.07)))
    metrics = only_metrics(rep)
    assert metrics["lead_knee_min"] == pytest.approx(90)
    assert metrics["lead_knee_max"] == pytest.approx(180)
    assert metrics["step_displacement"] == pytest.approx(0.21)
    assert metrics["repetition_duration"] == rep.anchors[-1].timestamp_ms - rep.anchors[1].timestamp_ms
    assert sum(metrics[f"{phase}_duration"] for phase in PHASES[1:-1]) == metrics["repetition_duration"]


def test_alternating_and_repeated_leads_have_separate_comparisons():
    result = analyze(lunge_frames("left") + lunge_frames("right", offset=1740) + lunge_frames("right", offset=3480))
    assert isinstance(result, MeasuredLungeEvidence), result
    assert [rep.lead for rep in result.repetitions] == ["left", "right", "right"]
    assert [event.repetition for event in result.phases if event.phase == "completed"] == [1, 2, 3]
    assert len(result.comparisons) == 2
    assert all(entry.left_minus_right_knee_min_degrees == pytest.approx(0) for entry in result.comparisons)
    assert any(row.name == "repeated_duration_change" and row.value == 0 for row in result.measurements)


def test_mirrored_image_keeps_anatomical_labels_and_projected_metrics():
    right = analyze(lunge_frames("right"))
    mirror = analyze(lunge_frames("right", mirrored=True))
    assert isinstance(right, MeasuredLungeEvidence) and isinstance(mirror, MeasuredLungeEvidence)
    original, = right.repetitions
    flipped, = mirror.repetitions
    assert original.anchors == flipped.anchors and flipped.facing == -1
    assert only_metrics(original) == pytest.approx(only_metrics(flipped))
    assert analyze(lunge_frames("right"), view="front") == UnavailableAnalysis("incompatible_view")
    assert analyze(lunge_frames("right"), protocol="unknown") == UnavailableAnalysis("unsupported_protocol")


@pytest.mark.parametrize(("cutoff", "reason"), [
    (600, "insufficient_capture_duration"), (730, "incomplete_descent"), (1460, "incomplete_recovery"),
])
def test_incomplete_attempts_abstain(cutoff, reason):
    frames = lunge_frames("left")
    if cutoff == 730:
        # Leave enough elapsed time to isolate phase incompleteness from the capture-duration gate.
        frames = [replace(f, timestamp_ms=f.timestamp_ms + 600) for f in frames if f.timestamp_ms < cutoff]
        frames = [replace(frames[0], timestamp_ms=t) for t in range(0, 600, 20)] + frames
    else:
        frames = [f for f in frames if f.timestamp_ms < cutoff]
    result = analyze(frames)
    assert isinstance(result, AbstainedEvidence) and result.reason == reason


def test_static_ambiguous_and_missing_landmarks_have_distinct_outcomes():
    frames = lunge_frames("left")
    standing = [replace(frames[0], timestamp_ms=frame.timestamp_ms) for frame in frames]
    assert analyze(standing).reason == "no_lunge_detected"
    ambiguous = [replace(frame, right=frame.left) for frame in frames]
    assert analyze(ambiguous).reason == "ambiguous_lead_leg"
    hidden = [replace(frame, left={}, right={}) for frame in frames]
    assert analyze(hidden).reason == "insufficient_observable_joints"


def test_occluded_rear_knee_is_optional_but_occluded_ankle_interrupts_phase():
    frames = lunge_frames("left")
    optional = [replace(frame, right={**frame.right, "knee": None}) for frame in frames]
    measured = analyze(optional)
    assert isinstance(measured, MeasuredLungeEvidence)
    assert all(sample.rear_knee_degrees is None for sample in measured.repetitions[0].trace)
    assert "rear_knee_min" not in only_metrics(measured.repetitions[0])
    hidden = [replace(frame, right={**frame.right, "ankle": None}) if 700 <= frame.timestamp_ms <= 980 else frame
              for frame in frames]
    assert analyze(hidden).reason == "excessive_tracking_loss"
    brief = [replace(frame, right={**frame.right, "ankle": None}) if frame.timestamp_ms == 840 else frame
             for frame in frames]
    assert isinstance(analyze(brief), AbstainedEvidence)


def test_temporal_gap_is_abstention_but_invalid_timestamps_are_errors():
    frames = lunge_frames("left")
    assert analyze([frame for frame in frames if not 500 <= frame.timestamp_ms <= 740]).reason == "timestamp_discontinuity"
    with pytest.raises(InvalidPoseInput):
        analyze([frames[0], frames[0], *frames[1:]])


def test_degenerate_lead_geometry_does_not_complete():
    invalid_angles = [
        replace(frame, left={**frame.left, "knee": frame.left["hip"]}) if frame.timestamp_ms >= 560 else frame
        for frame in lunge_frames("left")
    ]
    result = analyze(invalid_angles)
    assert isinstance(result, AbstainedEvidence) and result.reason == "insufficient_observable_joints"


def test_isolated_threshold_spike_does_not_confirm_bottom():
    frames = lunge_frames("left")
    shallow = next(frame for frame in frames if frame.timestamp_ms == 700)
    bottom = next(frame for frame in frames if frame.timestamp_ms == 820)
    candidate = [
        replace(shallow, timestamp_ms=frame.timestamp_ms) if 700 <= frame.timestamp_ms <= 980 else frame
        for frame in frames
    ]
    candidate[820 // 20] = bottom
    result = analyze(candidate)
    assert isinstance(result, AbstainedEvidence) and result.reason == "incomplete_descent"


def test_short_bottom_dwell_is_rejected_as_an_unreliable_transition():
    frames = lunge_frames("left")
    shallow = next(frame for frame in frames if frame.timestamp_ms == 660)
    # The first bottom frame is observable; the abrupt return to a shallow
    # angle lacks the controlled bottom and ascent required by the protocol.
    frames = [replace(shallow, timestamp_ms=frame.timestamp_ms) if 840 <= frame.timestamp_ms <= 980 else frame
              for frame in frames]
    result = analyze(frames)
    assert isinstance(result, AbstainedEvidence)


def test_incomplete_second_attempt_does_not_increment_the_count():
    frames = lunge_frames("left") + lunge_frames("right", offset=1740)[:65]
    result = analyze(frames)
    assert isinstance(result, MeasuredLungeEvidence) and len(result.repetitions) == 1
    assert result.repetitions[0].lead == "left"


def test_anatomical_label_swap_midcycle_never_completes():
    frames = [replace(frame, left=frame.right, right=frame.left) if frame.timestamp_ms >= 820 else frame
              for frame in lunge_frames("left")]
    assert isinstance(analyze(frames), AbstainedEvidence)


def test_comparison_withheld_after_facing_direction_changes():
    def mirror_in_place(landmarks):
        return {name: replace(point, x=0.72 - point.x) for name, point in landmarks.items()}

    reverse = [replace(frame, left=mirror_in_place(frame.left), right=mirror_in_place(frame.right))
               for frame in lunge_frames("right", offset=1740)]
    result = analyze(lunge_frames("left") + reverse)
    assert isinstance(result, MeasuredLungeEvidence)
    assert [rep.facing for rep in result.repetitions] == [1, -1]
    assert result.comparisons == ()


def test_overlong_held_bottom_fails_the_transition_budget():
    frames = lunge_frames("left")
    bottom = next(frame for frame in frames if frame.timestamp_ms == 980)
    held = [frame for frame in frames if frame.timestamp_ms < bottom.timestamp_ms]
    held.extend(replace(bottom, timestamp_ms=time) for time in range(bottom.timestamp_ms, 6600, 20))
    result = analyze(held)
    assert isinstance(result, AbstainedEvidence) and result.reason == "unreliable_phase_transitions"
