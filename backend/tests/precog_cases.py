"""Authored equations and future targets independent of the PRECOG implementation."""

from dataclasses import dataclass
from math import sin

from app.movement.evidence import PhaseEvent
from app.movement.precog import ConfirmedPhase, ForecastRequest, ProjectedSample
from five_movement_cases import cases

PHASE = ("descent", "descent", "swing", "flight", "upward_lift")
METRICS = ("knee_angle", "hip_angle", "knee_flexion", "hip_image_y", "trunk_inclination")
ORIGIN = 500
TIMES = (0, 29, 65, 109, 160, 201, 249, 294, 340, 391, 430, 464, 500)
PATTERNS = ("constant", "velocity", "accelerating", "decelerating", "reversal", "periodic", "noisy",
            "occlusion", "gap", "transition", "short", "side_switch", "future_plateau")


@dataclass(frozen=True)
class ForecastCase:
    request: ForecastRequest
    samples: tuple[ProjectedSample, ...]
    phases: tuple[ConfirmedPhase, ...]
    expected: float
    pattern: str


def authored(movement_index=0, pattern="velocity", horizon=300):
    clip = cases()[movement_index]
    sample_metric = METRICS[movement_index]
    request = ForecastRequest(clip.binding, sample_metric, "left", ORIGIN, horizon, True)

    def truth(t):
        kind = pattern if pattern in (*PATTERNS[:7], "future_plateau") else "velocity"
        values = {
            "constant": 0, "velocity": .03*t, "accelerating": .012*t+.000035*t*t,
            "decelerating": .055*t-.000023*t*t, "reversal": .05*(t if t <= 250 else 500-t),
            "periodic": 5*sin(t/70), "noisy": .03*t, "future_plateau": .03*min(ORIGIN,t),
        }
        return (.30 + values[kind] / 200) if sample_metric == "hip_image_y" else (40 + values[kind])

    times = TIMES
    if pattern == "gap":
        times = tuple(t for t in times if not 200 <= t <= 390)
    if pattern == "short":
        times = times[-4:]
    samples = tuple(ProjectedSample(t, "right" if pattern == "side_switch" and t > 300 else "left",
                                    None if pattern == "occlusion" and t >= 430 else
                                    truth(t) + ((-1)**i * .21 if pattern == "noisy" else 0))
                    for i, t in enumerate(times))
    phases = [ConfirmedPhase(PhaseEvent(PHASE[movement_index], 0, 1, "left"), 30)]
    if pattern == "transition":
        phases.append(ConfirmedPhase(PhaseEvent(PHASE[movement_index], 440, 2, "left"), 480))
    return ForecastCase(request, samples, tuple(phases), truth(ORIGIN+horizon), pattern)
