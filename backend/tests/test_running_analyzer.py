from dataclasses import replace
from math import atan2, degrees

import pytest

from app.movement.evidence import AbstainedEvidence
from app.movement.offline_protocols import UnavailableAnalysis, analyze_offline
from app.movement.pose_processing import InvalidPoseInput
from app.movement.running_analyzer import (
    OVERGROUND_PROTOCOL, PROTOCOL, AbstainedRunningEvidence, GaitCycle, GaitSample, MeasuredRunningEvidence,
    _cadence, _comparisons,
)
from running_landmark_fixture import LEFT, RIGHT, GaitTiming, running_frames
from test_offline_pose_processing import capture


def analyze(frames, **options):
    return analyze_offline(capture(**({"movement": "running", "protocol": PROTOCOL} | options)),
                           frames, coordinates="normalized")


def metrics(cycle):
    return {metric.name: metric.value for metric in cycle.measurements}


def test_known_timestamps_and_symmetric_cadence():
    frames = running_frames()
    result = analyze(frames)
    assert isinstance(result, MeasuredRunningEvidence), result
    assert result.cadence_steps_per_minute == pytest.approx(200)
    assert result.conditions.tracking.coverage == 1
    assert result.findings is None and result.confidence is None and result.conditions.scoring_version is None
    for gait, timing in ((result.left, LEFT), (result.right, RIGHT)):
        assert gait.reason is None and gait.tracking.coverage == 1
        assert [(cycle.contact_ms, cycle.toe_off_ms, cycle.next_contact_ms) for cycle in gait.cycles] == timing.events(
            frames[0].timestamp_ms, frames[-1].timestamp_ms
        )
        cycle = gait.cycles[0]
        measured = metrics(cycle)
        assert measured["cycle_duration"] == 600
        assert measured["stance_duration"] == 220 and measured["swing_duration"] == 380
        assert measured["stance_proportion"] == pytest.approx(100 * 220 / 600)
        assert measured["swing_proportion"] == pytest.approx(100 * 380 / 600)
        assert measured["hip_vertical_excursion"] == pytest.approx(0.03)
        assert cycle.trace[0].trunk_inclination_degrees == pytest.approx(degrees(atan2(0.03, 0.205)))
        # At contact, hip=(0.50, .415), knee=(.595, .61), ankle=(.62, .805).
        expected_flexion = degrees(atan2(0.095, 0.195) - atan2(0.025, 0.195))
        assert cycle.trace[0].knee_flexion_degrees == pytest.approx(expected_flexion)
        expected_hip = 180 - degrees(atan2(0.03, 0.205) + atan2(0.095, 0.195))
        assert cycle.trace[0].hip_included_angle_degrees == pytest.approx(expected_hip)
        events = tuple(event for event in result.phases if event.side == gait.side and event.repetition == cycle.number)
        assert [event.phase for event in events] == [
            "initial_contact", "stance", "toe_off", "swing", "subsequent_initial_contact", "completed_cycle",
        ]
        assert [(event.timestamp_ms, event.origin) for event in events] == [
            (cycle.contact_ms, "estimated"), (cycle.contact_ms, "estimated"),
            (cycle.toe_off_ms, "estimated"), (cycle.toe_off_ms, "estimated"),
            (cycle.next_contact_ms, "estimated"), (cycle.next_contact_ms, "estimated"),
        ]
    assert len(result.left.cycles) == 5 and len(result.right.cycles) == 4
    assert len(result.comparisons) == 5
    assert all(row.signed_difference_percent == pytest.approx(0) for row in result.comparisons)


def test_asymmetric_stance_and_swing_are_reported_as_signed_geometry_comparisons():
    result = analyze(running_frames(right=replace(RIGHT, stance_ms=260)))
    assert isinstance(result, MeasuredRunningEvidence)
    assert result.cadence_steps_per_minute == pytest.approx(200)
    bilateral = {row.metric: row for row in result.comparisons}
    stance = bilateral["stance_duration"]
    assert (stance.left_mean, stance.right_mean) == (220, 260)
    assert stance.signed_difference_percent == pytest.approx(200 * -40 / 480)
    swing = bilateral["swing_duration"]
    assert (swing.left_mean, swing.right_mean) == (380, 340)
    assert swing.signed_difference_percent == pytest.approx(200 * 40 / 720)


def test_mirroring_preserves_anatomical_sides_and_estimates():
    result = analyze(running_frames())
    mirrored = analyze(running_frames(mirrored=True))
    assert isinstance(result, MeasuredRunningEvidence) and isinstance(mirrored, MeasuredRunningEvidence)
    assert mirrored.phases == result.phases
    assert mirrored.cadence_steps_per_minute == result.cadence_steps_per_minute
    assert metrics(mirrored.left.cycles[0]) == pytest.approx(metrics(result.left.cycles[0]))


def test_irregular_sampling_uses_real_time_and_retains_incomplete_final_cycle():
    times = [0]
    while times[-1] < 3400:
        times.append(times[-1] + (13, 27, 19, 24)[len(times) % 4])
    result = analyze(running_frames(frame_times=times))
    assert isinstance(result, MeasuredRunningEvidence), result
    assert result.cadence_steps_per_minute == pytest.approx(200, abs=5)
    for gait, timing in ((result.left, LEFT), (result.right, RIGHT)):
        oracle = timing.events(times[0], times[-1])
        assert len(gait.cycles) == len(oracle)
        for cycle, expected in zip(gait.cycles, oracle, strict=True):
            assert tuple((cycle.contact_ms, cycle.toe_off_ms, cycle.next_contact_ms)) == pytest.approx(expected, abs=28)
            assert cycle.next_contact_ms <= times[-1]


def test_one_sided_occlusion_keeps_only_supported_metrics():
    frames = [replace(frame, right={}) for frame in running_frames()]
    result = analyze(frames)
    assert isinstance(result, MeasuredRunningEvidence)
    assert len(result.left.cycles) == 5
    assert not result.right.cycles and result.right.reason == "insufficient_observable_joints"
    assert result.right.tracking.coverage == 0 and result.conditions.tracking.coverage == 0
    assert result.comparisons == () and result.cadence_steps_per_minute is None
    assert all(metric.name != "cadence" for metric in result.measurements)


def test_degenerate_or_missing_joint_geometry_withholds_angles_but_keeps_timing():
    frames = [replace(frame, left={**frame.left, "knee": frame.left["hip"], "shoulder": None})
              for frame in running_frames()]
    result = analyze(frames)
    assert isinstance(result, MeasuredRunningEvidence)
    cycle = result.left.cycles[0]
    assert all(sample.knee_flexion_degrees is None and sample.hip_included_angle_degrees is None for sample in cycle.trace)
    assert "knee_flexion_min" not in metrics(cycle)
    assert {item.metric for item in result.comparisons} == {"cycle_duration", "stance_duration", "swing_duration"}


def test_rejects_unobservable_contacts_and_preserves_walk_and_stand_abstention():
    frames = running_frames()
    stationary = [replace(frames[0], timestamp_ms=frame.timestamp_ms) for frame in frames]
    assert analyze(stationary).reason == "stationary_input"
    ambiguous = []
    for frame in frames:
        def hover(leg):
            return {**leg, "heel": replace(leg["heel"], y=0.76), "foot_index": replace(leg["foot_index"], y=0.78)}
        ambiguous.append(replace(frame, left=hover(frame.left), right=hover(frame.right)))
    assert analyze(ambiguous).reason == "ambiguous_contact_or_toe_off"
    walking = running_frames(GaitTiming(200, 1000, 630), GaitTiming(700, 1000, 630), end_ms=4400)
    assert analyze(walking).reason == "walking_like_input"


def test_clock_discontinuity_invalid_timestamps_short_clip_and_unsupported_capture():
    frames = running_frames()
    broken = [frame for frame in frames if not 1000 <= frame.timestamp_ms <= 1160]
    result = analyze(broken)
    assert isinstance(result, AbstainedRunningEvidence) and result.reason == "timestamp_discontinuity"
    with pytest.raises(InvalidPoseInput):
        analyze([frames[0], frames[0], *frames[1:]])
    assert analyze(frames[:80]).reason == "insufficient_capture_duration"
    assert analyze(frames, view="front") == UnavailableAnalysis("incompatible_view")
    assert analyze(frames, protocol=OVERGROUND_PROTOCOL) == UnavailableAnalysis("unsupported_analyzer")
    assert analyze(frames, protocol="unknown") == UnavailableAnalysis("unsupported_protocol")


def test_too_few_completed_cycles_after_unambiguous_contacts():
    frames = running_frames()
    padded = [replace(frames[55], timestamp_ms=frame.timestamp_ms) if frame.timestamp_ms > 1100 else frame
              for frame in frames]
    result = analyze(padded)
    assert isinstance(result, AbstainedEvidence) and result.reason == "too_few_complete_cycles"


def test_spurious_single_frame_lift_and_contact_do_not_add_gait_events():
    frames = running_frames()
    def vertical_shift(leg, shift):
        return {**leg, **{joint: replace(leg[joint], y=leg[joint].y + shift) for joint in ("heel", "foot_index")}}

    # A one-frame upward spike during stance and a one-frame dip in early swing.
    # Each change is small enough to pass the maximum anchor-speed gate.
    frames[280 // 20] = replace(frames[280 // 20], left=vertical_shift(frames[280 // 20].left, -0.05))
    frames[420 // 20] = replace(frames[420 // 20], left=vertical_shift(frames[420 // 20].left, 0.055))
    result = analyze(frames)
    assert isinstance(result, MeasuredRunningEvidence)
    # The first true swing sample was occluded by the dip, so toe-off may be delayed by one frame.
    assert [cycle.contact_ms for cycle in result.left.cycles] == [200, 800, 1400, 2000, 2600]
    assert result.left.cycles[0].toe_off_ms == 440
    assert len(result.right.cycles) == 4


def test_cadence_requires_alternation_without_inserting_contacts():
    result = analyze(running_frames(right=LEFT))
    assert isinstance(result, MeasuredRunningEvidence)
    assert len(result.left.cycles) == len(result.right.cycles) == 5
    assert result.cadence_steps_per_minute is None and not result.comparisons
    assert _cadence([(0, "left"), (300, "right"), (600, "left"), (900, "right")]) is None


def test_asymmetry_with_zero_denominator_is_unavailable():
    sample = GaitSample(0, 0, 0, 0.5, 0, None, None)
    cycles = (GaitCycle("left", 1, 0, 200, 600, (sample,)), GaitCycle("left", 2, 600, 800, 1200, (sample,)))
    delta = {m.metric: m.signed_difference_percent for m in _comparisons(
        cycles, tuple(replace(cycle, side="right") for cycle in cycles),
    )}
    assert delta["knee_flexion_min"] is None and delta["knee_flexion_max"] is None
    assert delta["cycle_duration"] == 0


def test_partial_occlusion_splits_the_side_run_and_withholds_bilateral_output():
    frames = [replace(frame, right={}) if 1160 <= frame.timestamp_ms <= 1400 else frame
              for frame in running_frames()]
    result = analyze(frames)
    assert isinstance(result, MeasuredRunningEvidence)
    assert len(result.left.cycles) == 5
    assert [(cycle.contact_ms, cycle.next_contact_ms) for cycle in result.right.cycles] == [(1700, 2300), (2300, 2900)]
    assert result.right.tracking.longest_gap_ms == 280
    assert result.cadence_steps_per_minute is None and result.comparisons == ()


def test_no_anchors_and_aspect_drift_abstain():
    frames = running_frames()
    hidden = [replace(frame, left={}, right={}) for frame in frames]
    assert analyze(hidden).reason == "insufficient_observable_joints"
    unstable = [replace(frame, width=640) if frame.timestamp_ms >= 1800 else frame for frame in frames]
    assert analyze(unstable).reason == "unstable_aspect"


def test_consistency_reports_cycle_range_in_a_contiguous_run():
    frames = running_frames()
    # Add elapsed time over the middle of a single swing while preserving its endpoints' observations.
    retimed = [replace(frame, timestamp_ms=frame.timestamp_ms + min(max(frame.timestamp_ms - 660, 0), 60))
               for frame in frames]
    result = analyze(retimed)
    assert isinstance(result, MeasuredRunningEvidence)
    left = {measurement.name: measurement.value for measurement in result.measurements if measurement.side == "left"}
    assert left["max_within_run_cycle_duration_range"] == 60
    assert left["max_within_run_stance_duration_range"] == 0
