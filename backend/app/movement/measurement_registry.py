"""Measurement definitions for the private offline evidence projection."""

from dataclasses import dataclass
from types import MappingProxyType

from .evidence import Measurement, Movement
from .deadlift_analyzer import PROTOCOL as DEADLIFT
from .jump_analyzer import PROTOCOL as JUMP
from .lunge_analyzer import PROTOCOL as LUNGE
from .running_analyzer import PROTOCOL as RUNNING
from .squat_kernel import PROTOCOL as SQUAT


@dataclass(frozen=True, slots=True)
class MeasurementDefinition:
    identifier: str
    description: str
    unit: str
    movement: Movement
    protocol: str
    view: str
    required_landmarks: tuple[str, ...]
    availability: str
    comparison_conditions: str
    limitations: str


def _extrema(*names: str) -> str:
    return " ".join(f"{name}_{bound}" for name in names for bound in ("min", "max"))


def _definitions():
    # A group shares units, required geometry and interpretation. Optional
    # angle landmarks supplement the protocol's base tracking requirements.
    groups = (
        ("squat", SQUAT, (
            ("degrees", ("hip", "knee", "ankle"), "usable projected knee trace", _extrema("projected_knee_angle")),
            ("count", (), "completed cycles only", "completed_repetitions"),
        )),
        ("lunge", LUNGE, (
            ("degrees", ("hip", "knee", "ankle"), "observable named knee", _extrema("lead_knee", "rear_knee")),
            ("degrees", ("hip", "knee", "shoulder"), "observable lead hip", _extrema("lead_hip")),
            ("degrees", ("hip", "shoulder"), "observable trunk", _extrema("trunk_inclination")),
            ("image_heights", ("ankle",), "observed forward excursion", "step_displacement"),
            ("milliseconds", (), "completed cycle anchors", "forward_step_duration descent_duration bottom_duration ascent_duration recovery_duration repetition_duration"),
            ("count", (), "completed cycles only", "completed_repetitions"),
            ("degrees", ("hip", "knee", "ankle"), "comparable same-side repeats", "repeated_lead_knee_min_change"),
            ("milliseconds", (), "comparable same-side repeats", "repeated_duration_change"),
        )),
        ("running", RUNNING, (
            ("degrees", ("hip", "knee", "ankle"), "sufficient knee samples", _extrema("knee_flexion") + " max_within_run_knee_flexion_max_range"),
            ("degrees", ("shoulder", "hip", "knee"), "sufficient hip samples", _extrema("hip_included_angle")),
            ("degrees", ("shoulder", "hip"), "sufficient trunk samples", _extrema("trunk_inclination")),
            ("milliseconds", (), "complete contact–toe-off–contact cycles; ranges require repeated cycles",
             "cycle_duration stance_duration swing_duration max_within_run_cycle_duration_range max_within_run_stance_duration_range"),
            ("percent", (), "complete contact–toe-off–contact cycles", "stance_proportion swing_proportion"),
            ("image_heights", ("hip",), "observed hip trace", "hip_vertical_excursion"),
            ("count", (), "qualified cycles by side", "completed_gait_cycles"),
            ("steps_per_minute", (), "continuous observed bilateral contact window", "cadence"),
        )),
        ("jump", JUMP, (
            ("degrees", ("hip", "knee", "ankle"), "sampled landing or sufficient samples in phase",
             "preparation_knee_flexion_max landing_knee_flexion_max knee_flexion_at_landing landing_knee_flexion_change"),
            ("degrees", ("shoulder", "hip", "knee"), "sufficient absorption samples", "landing_hip_angle_max"),
            ("degrees", ("shoulder", "hip"), "sufficient absorption samples", "landing_trunk_inclination_max"),
            ("image_heights", ("hip",), "observed hip trace; ranges require repeated jumps",
             "vertical_hip_displacement post_landing_hip_horizontal_excursion repeated_vertical_hip_displacement_range"),
            ("milliseconds", (), "completed jump anchors; ranges require repeats",
             "flight_duration landing_absorption_duration stabilization_duration repetition_duration repeated_flight_duration_range"),
            ("count", (), "completed jumps only", "completed_jumps"),
        )),
        ("deadlift", DEADLIFT, (
            ("degrees", ("shoulder", "hip", "knee"), "valid hip trace; ranges require repeats", _extrema("hip_angle") + " repeated_hip_angle_min_range"),
            ("degrees", ("hip", "knee", "ankle"), "valid knee trace", _extrema("knee_angle")),
            ("degrees", ("shoulder", "hip"), "valid trunk trace", _extrema("trunk_inclination")),
            ("image_heights", ("shoulder", "hip"), "observed projected trace",
             "hip_horizontal_excursion hip_vertical_excursion shoulder_horizontal_excursion shoulder_vertical_excursion"),
            ("milliseconds", (), "completed hinge anchors; ranges require repeats",
             "upward_lift_duration upright_lockout_duration lowering_duration return_to_setup_duration repetition_duration repeated_repetition_duration_range longest_lift_pause_proxy"),
            ("milliseconds", ("shoulder", "hip", "knee", "ankle"), "both joints extend by at least 10 degrees", "knee_minus_hip_half_extension_time"),
            ("count", (), "completed cycles only", "completed_repetitions"),
        )),
    )
    base = {
        "squat": ("hip", "knee", "ankle"),
        "lunge": ("hip", "ankle", "heel", "foot_index"),
        "running": ("hip", "ankle", "heel", "foot_index"),
        "jump": ("hip", "ankle", "heel", "foot_index"),
        "deadlift": ("shoulder", "hip", "knee", "ankle"),
    }
    for movement, protocol, definitions in groups:
        for unit, landmarks, availability, names in definitions:
            for name in names.split():
                yield MeasurementDefinition(
                    name, name.replace("_", " "), unit, movement, protocol, "side",
                    tuple(dict.fromkeys((*base[movement], *landmarks))), availability,
                    "Same metric, unit, side, scope, protocol, view, analyzer/model versions and reference aspect. "
                    "Independent capture comparability and calibration remain required.",
                    "2D projection only, no physical distance or clinical interpretation." if unit in ("degrees", "image_heights")
                    else "Derived from sampled image observations and estimated phase events.",
                )


MEASUREMENTS = MappingProxyType({(item.protocol, item.identifier): item for item in _definitions()})


def definition_for(protocol: str, metric: Measurement) -> MeasurementDefinition:
    definition = MEASUREMENTS.get((protocol, metric.name))
    if definition is None or definition.unit != metric.unit:
        raise ValueError(f"Unregistered measurement or incompatible unit: {protocol}/{metric.name}")
    return definition


PHASE_DERIVED_MEASUREMENTS = MappingProxyType({
    (SQUAT, "repetition_duration"): MeasurementDefinition(
        "repetition_duration", "Observed setup-to-completion squat duration", "milliseconds",
        "squat", SQUAT, "side", ("hip", "knee", "ankle"),
        "Completed squat with ordered setup and completion anchors",
        "Same protocol, view, side and analyzer/model versions with comparable capture conditions",
        "Elapsed time between sampled anchors; no physical or clinical interpretation",
    ),
})
