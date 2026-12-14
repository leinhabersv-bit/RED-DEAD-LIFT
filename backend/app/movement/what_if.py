"""Deterministic scalar sensitivity analysis for synthetic movement evidence."""

from collections.abc import Sequence
from dataclasses import dataclass, field
from datetime import datetime, timedelta
from math import isfinite
from statistics import median
from types import MappingProxyType
from typing import Literal
from uuid import UUID

from .bio_memory import HistoryObservation, utc_instant
from .bio_twin import Baseline
from .chain_x import PhaseSelection
from .evidence import Side
from .explain_x import explain_profile
from .risk_map import map_evidence
from .samie import Evidence, MetricIdentity, Notice, Reference, SafetySnapshot, Status, build_profile

VERSION = "1.0.0"
type Operation = Literal["angle_delta", "duration_delta", "bilateral_delta", "coordination_delta"]

ANGLE_METRICS = MappingProxyType({
    "squat": frozenset({"projected_knee_angle_min", "projected_knee_angle_max"}),
    "lunge": frozenset(f"{joint}_{bound}" for joint in ("lead_knee", "lead_hip", "trunk_inclination")
                       for bound in ("min", "max")),
    "running": frozenset(),
    "jump": frozenset({"knee_flexion_at_landing", "landing_knee_flexion_max",
                       "landing_hip_angle_max", "landing_trunk_inclination_max"}),
    "deadlift": frozenset(f"{joint}_{bound}" for joint in ("hip_angle", "knee_angle", "trunk_inclination")
                          for bound in ("min", "max")),
})
DURATION_METRICS = MappingProxyType({
    "squat": frozenset({"repetition_duration"}),
    "lunge": frozenset({"repetition_duration"}),
    "running": frozenset({"cycle_duration", "stance_duration"}),
    "jump": frozenset({"flight_duration", "stabilization_duration"}),
    "deadlift": frozenset({"repetition_duration"}),
})
ASSUMPTIONS = (
    "Exactly one scalar is varied; all other source evidence remains fixed.",
    "Duration scenarios use local scalar bounds and do not move or recreate phase anchors.",
    "Projected geometry does not establish physical feasibility or joint coupling.",
)


@dataclass(frozen=True, slots=True)
class Scenario:
    scenario_id: UUID
    subject_id: UUID
    session_id: UUID
    protocol: str
    evidence_id: str
    created_at: datetime
    operation: Operation
    delta: float
    unit: str
    side: Side | None
    coupled_evidence_ids: tuple[str, ...] = ()


@dataclass(frozen=True, slots=True)
class SimulatedValue:
    """Separate result type with no conversion to a measured observation."""

    metric: MetricIdentity
    value: float
    difference: float
    simulated_only: Literal[True] = field(default=True, init=False)


@dataclass(frozen=True, slots=True)
class SimulatedReference:
    reference: Reference
    observed_difference: float
    simulated_difference: float
    scope: Literal["median_with_one_scalar_replaced"] = "median_with_one_scalar_replaced"


@dataclass(frozen=True, slots=True)
class ScenarioResult:
    scenario: Scenario
    movement: str | None
    source: Evidence | None
    output: SimulatedValue | None
    references: tuple[SimulatedReference, ...]
    source_availability: tuple[tuple[str, Status], ...]
    hypothetical_availability: Literal["separate_simulated_overlay", "withheld"]
    anatomical_explanation_id: str | None
    explanation: str
    reason: str | None
    source_notices: tuple[Notice, ...]
    safety_restrictions: tuple[str, ...] = ()
    assumptions: tuple[str, ...] = ASSUMPTIONS
    limitations: str = "Synthetic scalar sensitivity only. Physical feasibility and clinical effects are unavailable."
    algorithm_version: str = VERSION
    simulated_only: Literal[True] = field(default=True, init=False)
    coaching_authorized: Literal[False] = field(default=False, init=False)
    calibrated_confidence: None = field(default=None, init=False)


def _bounds(row: Evidence, operation: Operation, rows: tuple[Evidence, ...]) -> tuple[float, float, float] | None:
    if operation == "angle_delta" and row.metric.name in ANGLE_METRICS[row.movement] and row.metric.unit == "degrees":
        lower, upper = 0.0, 90.0 if "trunk" in row.metric.name else 180.0
        name = row.metric.name
        if name.endswith(("_min", "_max")):
            opposite = name[:-3] + ("max" if name.endswith("_min") else "min")
            siblings = [item.value for item in rows if item.metric.name == opposite
                        and (item.side, item.metric.scope, item.support_ms) == (row.side, row.metric.scope, row.support_ms)]
            if siblings and name.endswith("_min"):
                upper = min(upper, min(siblings))
            elif siblings:
                lower = max(lower, max(siblings))
        return lower, upper, 10.0

    start, end = row.support_ms
    span = end - start
    if row.metric.unit != "milliseconds" or span <= 0:
        return None
    if operation == "duration_delta" and row.metric.name in DURATION_METRICS[row.movement]:
        # Within-repetition phases cannot be longer than their enclosing window.
        # Whole-cycle variations may expand the conceptual interval by up to 10%.
        if row.metric.name in ("stance_duration", "flight_duration", "stabilization_duration"):
            upper = span - 1
        else:
            upper = span * 1.1
        if row.metric.name == "cycle_duration":
            stance = [item.value for item in rows if item.metric.name == "stance_duration"
                      and (item.side, item.support_ms) == (row.side, row.support_ms)]
            return max(stance, default=0) + 1, upper, min(100, row.value * .1)
        return 1, upper, min(100, row.value * .1)
    if operation == "bilateral_delta" and row.movement == "running" and row.source == "asym_x" and row.metric.name == "stance_duration":
        return -span, span, min(20, span * .01)
    if (operation == "coordination_delta" and row.movement == "deadlift" and row.source == "chain_x"
            and row.metric.name == "hip_knee_onset_lag"):
        return -span, span, min(40, span * .1)
    return None


def simulate(
    observation: HistoryObservation, scenario: Scenario, *, as_of: datetime, max_age: timedelta,
    safety: SafetySnapshot = SafetySnapshot(), baselines: Sequence[Baseline] = (),
    bilateral_side_verified: bool = False, coordination: Sequence[tuple[PhaseSelection, int]] = (),
) -> ScenarioResult:
    """Rebuild eligible source evidence and create a detached, hypothetical overlay."""
    restrictions = safety.restrictions(observation.evidence.capture.safety_revision)

    def reject(reason: str, notices: tuple[Notice, ...] = ()) -> ScenarioResult:
        return ScenarioResult(scenario, None, None, None, (), (), "withheld", None,
                              "Hypothetical analysis withheld.", reason, notices, restrictions)

    if (scenario.subject_id, scenario.session_id) != (observation.subject_id, observation.session_id):
        return reject("source_identity_mismatch")
    if scenario.protocol != observation.evidence.capture.protocol:
        return reject("incompatible_protocol")
    if not isinstance(scenario.scenario_id, UUID) or not scenario.scenario_id.int:
        return reject("invalid_scenario_identity")
    try:
        created = utc_instant(scenario.created_at)
        cutoff = utc_instant(as_of)
    except (ValueError, TypeError):
        return reject("invalid_timestamp")
    if not observation.analyzed_at <= created <= cutoff:
        return reject("scenario_timestamp_outside_evidence_cutoff")
    if not isinstance(max_age, timedelta) or max_age <= timedelta():
        return reject("invalid_freshness_window")
    if scenario.coupled_evidence_ids:
        return reject("coupled_perturbation_unsupported")
    if type(scenario.delta) not in (int, float) or not isfinite(scenario.delta) or scenario.delta == 0:
        return reject("invalid_perturbation")
    eligible_baselines = []
    stale_baseline = False
    for baseline in baselines:
        try:
            expired = (created - utc_instant(baseline.created_at) > max_age
                       or (baseline.reference and created - max(row.captured_at for row in baseline.reference) > max_age))
        except (TypeError, ValueError):
            expired = False  # SAMIE emits the invalid-provenance diagnostic.
        if expired:
            stale_baseline = True
        else:
            eligible_baselines.append(baseline)
    profile = build_profile(
        observation, as_of=created, max_age=max_age, baselines=eligible_baselines, safety=safety,
        verified_side_ids=frozenset({observation.observation_id}) if bilateral_side_verified is True else frozenset(),
        bilateral_metrics=("stance_duration",) if scenario.operation == "bilateral_delta" else (),
        coordination=coordination if scenario.operation == "coordination_delta" else (),
    )
    notices = tuple(notice for group in profile.groups for notice in group.notices)
    if stale_baseline:
        notices += (Notice("current", "withheld", "stale_reference"),)
    if any(group.status == "conflicting" for group in profile.groups):
        return reject("conflicting_source_evidence", notices)
    rows = tuple(item for group in profile.groups for item in group.evidence)
    source = next((item for item in rows if item.evidence_id == scenario.evidence_id), None)
    if source is None or source.kind not in ("observed", "derived"):
        return reject("ineligible_source_evidence", notices)
    if source.side != scenario.side:
        return reject("anatomical_side_mismatch")
    if source.metric.unit != scenario.unit:
        return reject("incompatible_unit")
    bounds = _bounds(source, scenario.operation, rows)
    if bounds is None:
        return reject("unsupported_metric_or_operation")
    low, high, distance = bounds
    value = source.value + scenario.delta
    if abs(scenario.delta) > distance or not (low <= source.value <= high and low <= value <= high):
        return reject("perturbation_outside_bounds")

    references = []
    source_rows = {row.evidence_id: row for row in rows}
    for row in rows:
        if row.kind != "reference" or row.reference is None or source.evidence_id not in row.lineage:
            continue
        before = [source_rows[identifier].value for identifier in row.lineage]
        after = [value if identifier == source.evidence_id else source_rows[identifier].value
                 for identifier in row.lineage]
        references.append(SimulatedReference(row.reference, row.value, row.value + median(after) - median(before)))

    source_explanation = next(entry for entry in explain_profile(profile) if entry.evidence == source)
    anatomical_id = next((identifier for region in map_evidence(profile).regions
                          for identifier in region.explanation_ids if identifier == source.evidence_id), None)
    return ScenarioResult(
        scenario, source.movement, source, SimulatedValue(source.metric, value, scenario.delta), tuple(references),
        tuple((group.dimension, group.status) for group in profile.groups), "separate_simulated_overlay", anatomical_id,
        f"Simulated {source.metric.definition}: {source.value:.6g} to {value:.6g} {source.metric.unit}. "
        f"Source: {source_explanation.text} The perturbation describes one scalar under the scenario assumptions.",
        None, notices, restrictions,
    )
