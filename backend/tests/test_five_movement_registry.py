from dataclasses import replace

import pytest

from app.movement.evidence import Measurement
from app.movement.measurement_registry import definition_for
from app.movement.unified_evidence import VersionedObservation, comparison_status, evaluate_offline
from five_movement_cases import cases, numeric_angle
from jump_landmark_fixture import TAKEOFF_MS
from running_landmark_fixture import LEFT, RIGHT

CASES = cases()


def evaluate(case, frames=None, **binding):
    return evaluate_offline(replace(case.binding, **binding), case.frames if frames is None else frames,
                            coordinates="normalized")


@pytest.mark.parametrize("case", CASES, ids=lambda value: value.movement)
def test_registry_geometry_phases_and_typed_evidence(case):
    result = evaluate(case)
    assert result.outcome in ("measured", "partial")
    assert len(result.observations) == case.count
    assert numeric_angle(result, case.metric) == pytest.approx(case.angle)
    first = result.observations[0]
    assert next(event.timestamp_ms for event in first.phases if event.phase == case.event) == case.time
    assert all(event.origin == "estimated" for event in result.phases)
    assert result.protocol_version == "1"
    assert result.duration_ms == case.frames[-1].timestamp_ms - case.frames[0].timestamp_ms
    assert result.conditions.source == "synthetic_fixture"
    assert result.confidence is None and result.trusted_coaching_eligible is False
    assert all(obs.trace and obs.kind == ("gait_cycle" if case.movement == "running" else "repetition")
               for obs in result.observations)
    assert evaluate(case) == result
    if case.movement == "running":
        assert numeric_angle(result, "cadence") == pytest.approx(200)
        assert sum(obs.side == "left" for obs in result.observations) == 5
        assert sum(obs.side == "right" for obs in result.observations) == 4
        assert next(e.timestamp_ms for e in result.phases if e.side == "right") == RIGHT.first_contact_ms
    if case.movement == "jump":
        assert next(e.timestamp_ms for e in result.phases if e.phase == "takeoff") == TAKEOFF_MS


@pytest.mark.parametrize("case", CASES, ids=lambda value: value.movement)
def test_invalid_capture_modes_and_protocols(case):
    assert evaluate(case, view="front").reason == "incompatible_view"
    assert evaluate(case, protocol="unapproved_variant_v1").reason == "unsupported_protocol"
    assert evaluate(case, data_mode="real").reason == "unsupported_data_mode"
    for other in CASES:
        if other is not case:
            assert evaluate(case, protocol=other.protocol).reason == "unsupported_protocol"
    malformed = evaluate(case, (case.frames[0], *case.frames))
    assert malformed.outcome == "malformed" and not malformed.observations


@pytest.mark.parametrize("case", CASES, ids=lambda value: value.movement)
def test_repeats_missing_frames_and_mirroring(case):
    frames = case.frames
    offset = frames[-1].timestamp_ms + frames[1].timestamp_ms - frames[0].timestamp_ms
    repeated = evaluate(case, (*frames, *(replace(frame, timestamp_ms=frame.timestamp_ms + offset) for frame in frames)))
    assert len(repeated.observations) > case.count
    short = evaluate(case, frames[:3])
    assert short.outcome == "abstained" and not short.observations
    assert evaluate(case, tuple(replace(frame, left={}, right={}) for frame in frames)).outcome == "abstained"
    dropped = evaluate(case, tuple(frame for frame in frames if not 350 <= frame.timestamp_ms <= 850))
    assert dropped.outcome == "abstained" or len(dropped.observations) < case.count

    def mirror(leg):
        return {joint: replace(value, x=1 - value.x) if value is not None else None for joint, value in leg.items()}

    mirrored = evaluate(case, tuple(replace(frame, left=mirror(frame.left), right=mirror(frame.right)) for frame in frames))
    assert len(mirrored.observations) == case.count
    assert numeric_angle(mirrored, case.metric) == pytest.approx(case.angle)


@pytest.mark.parametrize("case", CASES, ids=lambda value: value.movement)
def test_degenerate_geometry_and_optional_landmarks(case):
    def degenerate(leg):
        return {**leg, "knee": leg.get("hip")}

    result = evaluate(case, tuple(replace(frame, left=degenerate(frame.left), right=degenerate(frame.right))
                                  for frame in case.frames))
    assert result.outcome in ("abstained", "partial")
    assert result.confidence is None and not result.trusted_coaching_eligible


def test_comparison_requires_compatible_provenance_scope_and_units():
    squat = evaluate(CASES[0])
    baseline = VersionedObservation(squat, "reviewed-setup")
    assert comparison_status(baseline, baseline, "completed_repetitions") == "eligible"
    assert comparison_status(baseline, VersionedObservation(squat), "completed_repetitions") == "incompatible_comparison"
    assert comparison_status(baseline, VersionedObservation(evaluate(CASES[1]), "reviewed-setup"),
                             "completed_repetitions") == "incompatible_comparison"
    changed = replace(squat, conditions=replace(squat.conditions, analysis_version="other"))
    assert comparison_status(baseline, VersionedObservation(changed, "reviewed-setup"),
                             "completed_repetitions") == "incompatible_comparison"
    assert comparison_status(baseline, baseline, "cadence") == "metric_unavailable"
    with pytest.raises(ValueError, match="unit"):
        definition_for(squat.capture.protocol, Measurement("completed_repetitions", 1, "meters", "estimated"))


@pytest.mark.parametrize("case", CASES, ids=lambda value: value.movement)
def test_occluded_knee_does_not_substitute_anatomical_side(case):
    frames = tuple(replace(frame, left={**frame.left, "knee": None}) for frame in case.frames)
    result = evaluate(case, frames)
    assert result.outcome in ("measured", "partial", "abstained")
    assert result.confidence is None
    if case.movement == "squat":
        assert result.outcome == "abstained"
    elif case.movement == "deadlift":
        # This protocol selects one visible side for the entire clip.
        assert result.observations and all(row.side == "right" for row in result.observations)
    elif case.movement in ("running", "jump"):
        assert result.outcome == "partial"
