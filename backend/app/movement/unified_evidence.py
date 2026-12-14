"""Private PHASE-X and TRUST-GATE projection of the existing offline registry."""

from collections.abc import Sequence
from dataclasses import dataclass, replace
from math import isfinite
from typing import Literal

from .deadlift_analyzer import HingeSample, MeasuredDeadliftEvidence
from .evidence import AnalysisConditions, AnalysisEvidence, CaptureBinding, Measurement, PhaseEvent, Side
from .jump_analyzer import JumpSample, MeasuredJumpEvidence
from .lunge_analyzer import LungeSample, MeasuredLungeEvidence
from .measurement_registry import MEASUREMENTS, definition_for
from .offline_protocols import UnavailableAnalysis, analyze_offline
from .pose_processing import ImageFrame, InvalidPoseInput
from .running_analyzer import GaitSample, MeasuredRunningEvidence
from .squat_kernel import KneeSample
from .synthetic_squat import MeasuredSquatEvidence

type TraceSample = KneeSample | LungeSample | GaitSample | JumpSample | HingeSample
type Outcome = Literal["malformed", "unavailable", "abstained", "partial", "measured"]

PHASES = {
    "squat": ("setup", "descent", "bottom", "ascent", "completion"),
    "lunge": ("setup", "forward_step", "descent", "bottom", "ascent", "recovery", "completed"),
    "running": ("initial_contact", "stance", "toe_off", "swing", "subsequent_initial_contact", "completed_cycle"),
    "jump": ("setup", "preparation", "propulsion", "takeoff", "flight", "landing",
             "landing_absorption", "stabilization", "completed"),
    "deadlift": ("setup", "upward_lift", "upright_lockout", "lowering", "return_to_setup", "completed"),
}
# Optional measurements that convey missing evidence rather than a requirement to
# repeat the movement or a condition that applies only to a particular pattern.
OPTIONAL = {
    "squat": (),
    "lunge": ("rear_knee_min",),
    "running": ("cadence", "knee_flexion_min", "hip_included_angle_min", "trunk_inclination_min"),
    "jump": ("knee_flexion_at_landing", "landing_knee_flexion_max", "landing_hip_angle_max", "landing_trunk_inclination_max"),
    "deadlift": ("knee_minus_hip_half_extension_time",),
}


@dataclass(frozen=True, slots=True)
class MovementObservation:
    kind: Literal["repetition", "gait_cycle"]
    index: int
    side: Side | None
    phases: tuple[PhaseEvent, ...]
    trace: tuple[TraceSample, ...]
    measurements: tuple[Measurement, ...]
    pattern: str | None = None


@dataclass(frozen=True, slots=True)
class OfflineEvidence:
    capture: CaptureBinding
    duration_ms: int | None
    outcome: Outcome
    reason: str | None
    conditions: AnalysisConditions | None = None
    measurements: tuple[Measurement, ...] = ()
    observations: tuple[MovementObservation, ...] = ()
    available_metrics: tuple[str, ...] = ()
    unavailable_metrics: tuple[str, ...] = ()
    confidence: None = None
    trusted_coaching_eligible: Literal[False] = False
    native: AnalysisEvidence | None = None

    @property
    def protocol_version(self) -> str | None:
        suffix = self.capture.protocol.rsplit("_v", 1)[-1]
        return suffix if suffix.isdecimal() and suffix != self.capture.protocol else None

    @property
    def phases(self) -> tuple[PhaseEvent, ...]:
        return tuple(sorted((event for item in self.observations for event in item.phases),
                            key=lambda event: event.timestamp_ms))


def evaluate_offline(
    capture: CaptureBinding, frames: Sequence[ImageFrame], *,
    coordinates: Literal["pixels", "normalized"],
) -> OfflineEvidence:
    try:
        result = analyze_offline(capture, frames, coordinates=coordinates)
    except InvalidPoseInput:
        return OfflineEvidence(capture, None, "malformed", "invalid_pose_input")
    if isinstance(result, UnavailableAnalysis):
        return OfflineEvidence(capture, None, "unavailable", result.reason)
    conditions = result.conditions
    start, end = conditions.first_frame_ms, conditions.last_frame_ms
    duration = end - start if start is not None and end is not None else None
    names = {key[1] for key in MEASUREMENTS if key[0] == capture.protocol}
    if result.outcome == "abstained":
        return OfflineEvidence(capture, duration, "abstained", result.reason, conditions,
                               unavailable_metrics=tuple(sorted(names)), native=result)

    traces: dict[tuple[Side | None, int], tuple[tuple[TraceSample, ...], tuple[Measurement, ...], str | None]] = {}
    if isinstance(result, MeasuredSquatEvidence):
        starts = {(event.side, event.repetition): event.timestamp_ms for event in result.phases if event.phase == "setup"}
        traces = {(event.side, event.repetition): (
            tuple(row for row in result.trace if starts[event.side, event.repetition] <= row.timestamp_ms <= event.timestamp_ms),
            (), None,
        ) for event in result.phases if event.phase == "completion"}
    elif isinstance(result, MeasuredRunningEvidence):
        traces = {(cycle.side, cycle.number): (cycle.trace, cycle.measurements, None)
                  for gait in (result.left, result.right) for cycle in gait.cycles}
    elif isinstance(result, MeasuredLungeEvidence):
        traces = {(rep.anchors[0].side, rep.anchors[0].repetition): (rep.trace, rep.measurements, None)
                  for rep in result.repetitions}
    elif isinstance(result, (MeasuredJumpEvidence, MeasuredDeadliftEvidence)):
        traces = {(rep.phases[0].side, rep.phases[0].repetition):
                  (rep.trace, rep.measurements, getattr(rep, "projected_pattern", None)) for rep in result.repetitions}

    phases: dict[tuple[Side | None, int], list[PhaseEvent]] = {}
    for event in result.phases:
        phases.setdefault((event.side, event.repetition), []).append(replace(event, origin="estimated"))
    if not phases or phases.keys() != traces.keys() or start is None or end is None:
        raise ValueError("Measured evidence must contain phase anchors and matching observations.")
    observations = []
    partial = False
    for (side, index), anchors in phases.items():
        if tuple(event.phase for event in anchors) != PHASES[capture.movement] or any(
            not start <= event.timestamp_ms <= end for event in anchors
        ) or any(b.timestamp_ms < a.timestamp_ms for a, b in zip(anchors, anchors[1:])):
            raise ValueError("Invalid movement phase sequence.")
        trace, metrics, pattern = traces[side, index]
        if not trace or any(not start <= row.timestamp_ms <= end for row in trace) or any(
            b.timestamp_ms <= a.timestamp_ms for a, b in zip(trace, trace[1:])
        ):
            raise ValueError("Invalid measurement trace.")
        observations.append(MovementObservation("gait_cycle" if capture.movement == "running" else "repetition",
                                                index, side, tuple(anchors), trace, metrics, pattern))
        partial |= any(getattr(row, field, 0) is None for row in trace for field in (
            "angle_degrees", "rear_knee_degrees", "knee_flexion_degrees", "hip_included_angle_degrees",
            "trunk_inclination_degrees",
        ))
    present = set()
    for metric in (*result.measurements, *(m for item in observations for m in item.measurements)):
        definition_for(capture.protocol, metric)
        if not isfinite(metric.value):
            raise ValueError("Non-finite movement metric.")
        present.add(metric.name)
    partial |= bool(set(OPTIONAL[capture.movement]) - present)
    if isinstance(result, MeasuredRunningEvidence):
        partial |= not result.left.cycles or not result.right.cycles
    if isinstance(result, MeasuredJumpEvidence):
        partial |= any(any(value is None for value in (*row.knee_flexion, *row.hip_angle, *row.trunk_inclination))
                       for item in result.repetitions for row in item.trace)
    return OfflineEvidence(capture, duration, "partial" if partial else "measured",
                           "partial_metric_availability" if partial else None, conditions, result.measurements,
                           tuple(observations), tuple(sorted(present)), tuple(sorted(names - present)), native=result)


@dataclass(frozen=True, slots=True)
class VersionedObservation:
    """BIO-TWIN baseline or BIO-MEMORY history item supplied by a future owner-scoped service."""

    evidence: OfflineEvidence
    # The caller supplies a reviewed capture-conditions key. A protocol alone
    # cannot establish equivalent placement, scale, treadmill or fixture setup.
    comparison_key: str | None = None


type MovementHistory = tuple[VersionedObservation, ...]  # Chronological order by capture.measured_at.


def comparison_status(
    left: VersionedObservation, right: VersionedObservation, metric: str, *, side: Side | None = None,
) -> Literal["eligible", "incompatible_comparison", "metric_unavailable"]:
    """Test offline metric compatibility, without issuing a safety decision."""
    a, b = left.evidence, right.evidence
    if not a.conditions or not b.conditions or a.outcome not in ("measured", "partial") or b.outcome not in ("measured", "partial"):
        return "metric_unavailable"
    if not left.comparison_key or left.comparison_key != right.comparison_key or (
        a.capture.owner_id, a.capture.movement, a.capture.protocol, a.capture.view, a.capture.data_mode,
        a.conditions.analysis_version, a.conditions.model_version, a.conditions.scoring_version,
        a.conditions.source, a.conditions.reference_aspect,
    ) != (
        b.capture.owner_id, b.capture.movement, b.capture.protocol, b.capture.view, b.capture.data_mode,
        b.conditions.analysis_version, b.conditions.model_version, b.conditions.scoring_version,
        b.conditions.source, b.conditions.reference_aspect,
    ):
        return "incompatible_comparison"

    def scoped_units(evidence: OfflineEvidence):
        return {(scope, item.unit) for scope, items in (
            ("clip", evidence.measurements), *((obs.kind, obs.measurements) for obs in evidence.observations),
        ) for item in items if item.name == metric and item.side == side}

    left_units, right_units = scoped_units(a), scoped_units(b)
    if not left_units or not right_units:
        return "metric_unavailable"
    return "eligible" if left_units & right_units else "incompatible_comparison"
