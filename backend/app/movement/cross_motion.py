"""Protocol-specific feature definitions and descriptive cross-movement summaries."""

from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from math import isfinite
from statistics import median
from types import MappingProxyType
from typing import Literal
from uuid import UUID

from .asym_x import compare_bilateral
from .bio_memory import HistoryObservation, MetricSelection
from .bio_twin import Baseline, ReferenceDifference, comparison_context, reference_difference
from .chain_x import PhaseSelection, coordinate
from .evidence import Side
from .measurement_registry import MEASUREMENTS, PHASE_DERIVED_MEASUREMENTS

FEATURE_VERSION = "1.0.0"
MIN_COVERAGE = .8


@dataclass(frozen=True, slots=True)
class FeatureDefinition:
    name: str
    family: str
    movement: str
    protocol: str
    unit: str
    phase: str
    side_rule: Literal["required", "bilateral", "none"]
    source: str
    metrics: tuple[str, ...]
    minimum_points: int = 1
    ratio_scale: bool = False

    @property
    def semantics(self) -> str:
        return f"{self.source}: {' and '.join(self.metrics)} during {self.phase}"

    @property
    def availability(self) -> str:
        return "requires completed observations and eligible source metrics"

    @property
    def comparison_restrictions(self) -> str:
        return "identical feature, phase, side, context and versions for numeric comparison"


_PROTOCOLS = {
    "squat": "side_unloaded_squat_v1", "lunge": "side_unloaded_lunge_v1", "running": "side_running_v1",
    "jump": "side_jump_v1", "deadlift": "side_unloaded_deadlift_v1",
}
_ROWS = (
    ("squat", "duration", "movement_timing", "milliseconds", "setup_to_completion", "required", "squat_duration", "repetition_duration", True),
    ("squat", "knee_min", "projected_knee_motion", "degrees", "clip", "required", "clip", "projected_knee_angle_min", False),
    ("lunge", "duration", "movement_timing", "milliseconds", "step_to_completion", "required", "metric", "repetition_duration", True),
    ("lunge", "knee_range", "projected_knee_motion", "degrees", "lead_leg_cycle", "required", "range", "lead_knee_min lead_knee_max", False),
    ("lunge", "trunk_max", "trunk_orientation", "degrees", "lead_leg_cycle", "required", "metric", "trunk_inclination_max", False),
    ("lunge", "repeated_knee_change", "repetition_consistency", "degrees", "compatible_repeated_leads", "required", "clip", "repeated_lead_knee_min_change", False),
    ("running", "duration", "movement_timing", "milliseconds", "contact_to_contact", "required", "metric", "cycle_duration", True),
    ("running", "stance", "movement_timing", "milliseconds", "contact_to_toe_off", "required", "metric", "stance_duration", True),
    ("running", "knee_range", "projected_knee_motion", "degrees", "gait_cycle", "required", "range", "knee_flexion_min knee_flexion_max", False),
    ("running", "stance_difference", "bilateral_differences", "milliseconds", "matched_stance_windows", "bilateral", "bilateral", "stance_duration", False),
    ("jump", "duration", "movement_timing", "milliseconds", "preparation_to_completion", "none", "metric", "repetition_duration", True),
    ("jump", "landing_knee", "projected_knee_motion", "degrees", "landing_anchor", "required", "metric", "knee_flexion_at_landing", False),
    ("jump", "flight", "movement_timing", "milliseconds", "takeoff_to_landing", "none", "metric", "flight_duration", True),
    ("jump", "settling", "observable_stabilization", "milliseconds", "stabilization", "none", "metric", "stabilization_duration", True),
    ("deadlift", "duration", "movement_timing", "milliseconds", "lift_to_completion", "required", "metric", "repetition_duration", True),
    ("deadlift", "hip_range", "projected_hip_motion", "degrees", "hinge_cycle", "required", "range", "hip_angle_min hip_angle_max", False),
    ("deadlift", "trunk_max", "trunk_orientation", "degrees", "hinge_cycle", "required", "metric", "trunk_inclination_max", False),
    ("deadlift", "onset_lag", "projected_joint_coordination", "milliseconds", "upward_lift_to_upright_lockout", "required", "coordination", "", False),
)
FEATURES = MappingProxyType({
    f"{movement}.{key}": FeatureDefinition(f"{movement}.{key}", family, movement, _PROTOCOLS[movement],
                                           unit, phase, side, source, tuple(metrics.split()), ratio_scale=ratio)
    for movement, key, family, unit, phase, side, source, metrics, ratio in _ROWS
})


@dataclass(frozen=True, slots=True)
class FeatureRequest:
    name: str
    side: Side | None = None


@dataclass(frozen=True, slots=True)
class FeaturePoint:
    index: int
    timestamp_ms: int
    value: float


@dataclass(frozen=True, slots=True)
class FeatureSeries:
    request: FeatureRequest
    observation_id: UUID
    subject_id: UUID
    session_id: UUID
    reason: str | None
    points: tuple[FeaturePoint, ...] = ()
    context: tuple = ()
    version: str = FEATURE_VERSION
    expected_points: int | None = None


def extract(item: HistoryObservation, request: FeatureRequest, *,
            verified_side_ids: frozenset[UUID] = frozenset()) -> FeatureSeries:
    def result(reason, points=(), context=(), expected_points=None):
        return FeatureSeries(request, item.observation_id, item.subject_id, item.session_id,
                             reason, tuple(points), context, expected_points=expected_points)

    definition = FEATURES.get(request.name)
    if definition is None:
        return result("unsupported_feature")
    binding = item.evidence.capture
    if (binding.movement, binding.protocol, binding.view) != (definition.movement, definition.protocol, "side"):
        return result("incompatible_protocol")
    if not item.comparison_eligible:
        return result("observation_not_comparable")
    if (item.evidence.conditions.tracking.coverage or 0) < MIN_COVERAGE:
        return result("insufficient_tracking")
    if ((definition.side_rule == "required" and request.side not in ("left", "right"))
            or (definition.side_rule != "required" and request.side is not None)):
        return result("incompatible_side")
    if definition.side_rule == "required" and item.observation_id not in verified_side_ids:
        return result("ambiguous_side_identity")

    def finish(points, expected_points=None):
        if len(points) < definition.minimum_points:
            return result("metric_unavailable")
        return result(None, points, comparison_context(item), expected_points)

    if definition.source == "bilateral":
        comparison = compare_bilateral(item, definition.metrics[0], verified_side_ids=verified_side_ids)
        if not comparison.eligible:
            return result(comparison.reason)
        return finish([FeaturePoint(p.left_index, p.timestamp_ms, p.left-p.right) for p in comparison.aligned_pairs])
    if definition.source == "clip":
        readings = item.measurements(MetricSelection(definition.metrics[0], "clip", request.side))
        end = item.evidence.conditions.last_frame_ms
        return finish([FeaturePoint(1, end, median(row.value for row in readings))] if readings and end is not None else [])

    points = []
    index = 0
    for observation in item.evidence.observations:
        if not observation.phases or observation.side not in (None, request.side):
            continue
        index += 1
        start, end = observation.phases[0].timestamp_ms, observation.phases[-1].timestamp_ms
        if end <= start:
            continue
        if definition.source == "coordination":
            measured = coordinate(item, PhaseSelection("upward_lift", "upright_lockout", request.side, "hip", "knee"),
                                  observation.index)
            value = measured.onset_lag_ms
        elif definition.source == "squat_duration":
            # BIO-MEMORY and the measurement registry define this exact phase-derived metric.
            key = (binding.protocol, definition.metrics[0])
            if key not in PHASE_DERIVED_MEASUREMENTS or observation.phases[0].phase != "setup" or observation.phases[-1].phase != "completion":
                continue
            value = end-start
        else:
            values = {m.name: m.value for m in observation.measurements if m.side == request.side
                      and (d := MEASUREMENTS.get((binding.protocol, m.name))) is not None and d.unit == m.unit}
            if any(name not in values for name in definition.metrics):
                continue
            value = (values[definition.metrics[1]] - values[definition.metrics[0]] if definition.source == "range"
                     else values[definition.metrics[0]])
        if value is not None and isfinite(value):
            points.append(FeaturePoint(index, end, value))
    return finish(points, index)


def comparison_reason(left: FeatureSeries, right: FeatureSeries) -> str | None:
    if left.subject_id != right.subject_id:
        return "subject_mismatch"
    if left.reason or right.reason:
        return "feature_unavailable"
    if (left.request, left.context, left.version) != (right.request, right.context, right.version):
        return "incompatible_feature"
    return None


@dataclass(frozen=True, slots=True)
class FeatureSummary:
    series: FeatureSeries
    reference: ReferenceDifference | None


@dataclass(frozen=True, slots=True)
class CrossMotionSummary:
    reason: str | None
    features: tuple[FeatureSummary, ...]
    recurring: tuple[tuple[str, str, tuple[UUID, ...]], ...]
    missing_requests: tuple[FeatureRequest, ...] = ()
    confidence: None = None
    trusted_coaching_eligible: Literal[False] = False


def summarize(observations: Sequence[HistoryObservation], requests: Sequence[FeatureRequest], *,
              baselines: Mapping[str, Baseline] | None = None,
              verified_side_ids: frozenset[UUID] = frozenset()) -> CrossMotionSummary:
    if len({item.subject_id for item in observations}) > 1:
        return CrossMotionSummary("subject_mismatch", (), ())
    features = []
    recurring = {}
    for item in sorted(observations, key=lambda row: (row.captured_at, row.observation_id)):
        for request in requests:
            definition = FEATURES.get(request.name)
            if definition is None or definition.movement != item.evidence.capture.movement:
                continue
            series = extract(item, request, verified_side_ids=verified_side_ids)
            reference = None
            if baselines and request.name in baselines:
                baseline = baselines[request.name]

                def measure(row):
                    values = extract(row, request, verified_side_ids=verified_side_ids).points
                    return median(point.value for point in values) if values else None

                reference = reference_difference(baseline, item, measure)
                if reference.difference:
                    direction = "above_own_reference" if reference.difference > 0 else "below_own_reference"
                    key = (definition.family, direction)
                    recurring.setdefault(key, {}).setdefault(definition.movement, set()).add(item.observation_id)
            features.append(FeatureSummary(series, reference))
    patterns = tuple((family, direction, tuple(sorted({oid for ids in movements.values() for oid in ids})))
                     for (family, direction), movements in sorted(recurring.items()) if len(movements) >= 2)
    observed_requests = {entry.series.request for entry in features}
    missing = tuple(request for request in requests if request not in observed_requests)
    return CrossMotionSummary(None if features else "feature_unavailable", tuple(features), patterns, missing)
