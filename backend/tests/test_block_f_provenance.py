"""Executable offline P1-to-P2 acceptance with synthetic capture receipts only."""

from datetime import timedelta
from uuid import NAMESPACE_URL, UUID, uuid5

import pytest

from app.movement.measurement_registry import definition_for
from app.movement.unified_evidence import evaluate_offline
from app.personalization.p1_evidence_review import (
    DEFINITION_VERSION, P1_REVISION, FrozenEvidence, ReviewAuthority, ReviewSource, review_evidence,
)
from app.personalization.safe_gate import make_decision
from five_movement_cases import cases

METRICS = {
    "squat": "projected_knee_angle_min",
    "lunge": "lead_knee_min",
    "running": "stance_duration",
    "jump": "flight_duration",
    "deadlift": "hip_angle_min",
}
CASES = cases()


def reviewed_fixture(case):
    result = evaluate_offline(case.binding, case.frames, coordinates="normalized")
    capture, conditions = result.capture, result.conditions
    assert capture.data_mode == "synthetic" and conditions.source == "synthetic_fixture"
    assert result.confidence is None and result.trusted_coaching_eligible is False
    assert result.outcome in ("measured", "partial")
    target = METRICS[capture.movement]
    native = result.measurements + result.observations[0].measurements
    metric, = (candidate for candidate in native if candidate.name == target)
    definition = definition_for(capture.protocol, metric)
    assert definition.unit == metric.unit and definition.movement == capture.movement

    # Fixture-only roots identify the accepted capture and each boundary frame.
    # A persisted producer must supply its own immutable source receipt.
    roots = tuple(uuid5(NAMESPACE_URL, f"{capture.attempt_id}:{edge}:{frame.timestamp_ms}")
                  for edge, frame in (("first", case.frames[0]), ("last", case.frames[-1])))
    binding = {
        "subject_id": capture.owner_id, "session_id": capture.session_id, "attempt_id": capture.attempt_id,
        "safety_decision_id": capture.safety_decision_id, "safety_revision": capture.safety_revision,
        "consent_revision": 1, "movement": capture.movement, "protocol": capture.protocol,
        "observation_ids": roots,
    }
    available = capture.measured_at + timedelta(seconds=1)
    source = ReviewSource(
        evidence_id=f"{capture.attempt_id}:{target}",
        algorithm_version=conditions.analysis_version, model_version=conditions.model_version,
        kind="observed" if metric.origin == "observed" else "derived", observation_ids=roots,
    )
    authority = ReviewAuthority(
        **binding, state="active", capture_started_at=capture.capture_started_at,
        expires_at=available + timedelta(minutes=1), reviewed_side=metric.side,
        safety=make_decision("eligible", ("fixture",), None), sources=(source,),
    )
    evidence = FrozenEvidence(
        **binding, **source.model_dump(exclude={"observation_ids"}), data_mode=capture.data_mode,
        view=capture.view, producer_revision=P1_REVISION, definition_version=DEFINITION_VERSION,
        metric=metric.name, unit=metric.unit, side=metric.side, value=metric.value,
        captured_at=capture.measured_at, available_at=available,
    )
    return evidence, authority, available


@pytest.mark.parametrize("case", CASES, ids=lambda case: case.movement)
def test_native_p1_measurements_cross_p2_as_descriptive_only(case):
    evidence, authority, now = reviewed_fixture(case)
    result = review_evidence(evidence, authority, now=now)
    assert result.status == "descriptive_only" and result.descriptive_evidence == evidence
    assert result.descriptive_evidence.confidence is None
    assert result.coaching_authorized is result.completion_authorized is result.practice_eligible is False


@pytest.mark.parametrize("case", CASES, ids=lambda case: case.movement)
@pytest.mark.parametrize(("changes", "reason"), [
    ({"subject_id": UUID(int=901)}, "subject_mismatch"),
    ({"attempt_id": UUID(int=902)}, "capture_reference_mismatch"),
    ({"state": "stopped"}, "capture_inactive_or_expired"),
    ({"consent_revision": None}, "consent_unavailable_or_changed"),
    ({"safety_revision": 999}, "safety_revision_changed"),
    ({"observation_ids": (UUID(int=903),)}, "source_ancestry_mismatch"),
])
def test_native_p1_measurements_fail_closed_with_incompatible_authority(case, changes, reason):
    evidence, authority, now = reviewed_fixture(case)
    result = review_evidence(evidence, authority.model_copy(update=changes), now=now)
    assert result.status == "withheld" and result.reason == reason
    assert result.descriptive_evidence is None
