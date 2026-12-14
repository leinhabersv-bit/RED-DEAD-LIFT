"""Causal, synthetic-only forecasts of short projected movement traces."""

from collections.abc import Sequence
from dataclasses import dataclass
from datetime import timedelta
from math import atan2, degrees, isfinite
from statistics import fmean, median
from types import MappingProxyType
from typing import Literal
from uuid import UUID

from .bio_memory import HistoryObservation, utc_instant
from .bio_twin import Baseline, ReferenceDifference, reference_difference
from .chain_x import channel_value
from .jump_analyzer import JumpSample
from .evidence import CaptureBinding, PhaseEvent, Side, TrackingEvidence
from .offline_protocols import PROTOCOLS
from .pose_processing import ImageFrame, InvalidPoseInput, normalize_frames, projected_joint_angle
from .unified_evidence import PHASES

type Model = Literal["persistence", "velocity", "regularized_acceleration"]
type Metric = Literal["knee_angle", "knee_flexion", "hip_angle", "trunk_inclination", "hip_image_y"]
HORIZONS = (200, 300, 500)
MODELS: tuple[Model, ...] = ("persistence", "velocity", "regularized_acceleration")
VERSION = "1.0.0"
MAX_GAP_MS = 100
WINDOW_MS = 600
CAPABILITIES = MappingProxyType({
    "squat": ("knee_angle",),
    "lunge": ("knee_angle", "hip_angle", "trunk_inclination"),
    "running": ("knee_flexion", "hip_angle", "trunk_inclination"),
    "jump": ("knee_flexion", "hip_angle", "trunk_inclination", "hip_image_y"),
    "deadlift": ("knee_angle", "hip_angle", "trunk_inclination"),
})
_ALLOWED_PHASES = {
    "squat": ("descent", "ascent"),
    "lunge": ("descent", "ascent", "recovery"),
    "running": ("swing", "stance"),
    "jump": ("preparation", "propulsion", "flight", "landing_absorption", "stabilization"),
    "deadlift": ("upward_lift", "lowering"),
}


@dataclass(frozen=True, slots=True)
class ProjectedSample:
    timestamp_ms: int
    side: Side
    value: float | None


@dataclass(frozen=True, slots=True)
class ConfirmedPhase:
    """A causal PHASE-X message including when the anchor became available."""

    anchor: PhaseEvent
    confirmed_at_ms: int


@dataclass(frozen=True, slots=True)
class ForecastRequest:
    capture: CaptureBinding
    metric: Metric
    side: Side
    origin_ms: int
    horizon_ms: int
    side_verified: bool = False
    comparison_key: str | None = None


@dataclass(frozen=True, slots=True)
class Uncertainty:
    status: Literal["unavailable", "uncalibrated"]
    historical_prefix_mae: float | None = None
    residual_count: int = 0
    prediction_interval: None = None
    confidence: None = None


@dataclass(frozen=True, slots=True)
class Explanation:
    phase: ConfirmedPhase | None
    direction: Literal["increasing", "decreasing", "stable"] | None
    quality_reason: str | None
    selection: str


@dataclass(frozen=True, slots=True)
class Forecast:
    request: ForecastRequest
    unit: str
    target_ms: int | None
    model: Model | None
    predicted: float | None
    observations: tuple[ProjectedSample, ...]
    observed_value: float | None
    quality: TrackingEvidence | None
    uncertainty: Uncertainty
    explanation: Explanation
    reason: str | None
    version: str = VERSION
    source: Literal["synthetic_fixture"] = "synthetic_fixture"
    trusted_coaching_eligible: Literal[False] = False


def _bounds(metric: Metric) -> tuple[float, float]:
    return (0, 1) if metric == "hip_image_y" else (0, 90 if metric == "trunk_inclination" else 180)


def _velocity(samples: Sequence[ProjectedSample]) -> float:
    times = [(row.timestamp_ms - samples[-1].timestamp_ms) / 1000 for row in samples]
    center = fmean(times)
    variance = sum((time - center) ** 2 for time in times)
    if variance < 1e-8:
        raise ValueError("unstable_numerical_fit")
    return sum((time - center) * row.value for time, row in zip(times, samples, strict=True)) / variance


def _predict(model: Model, samples: Sequence[ProjectedSample], target_ms: int) -> float:
    last = samples[-1]
    if model == "persistence":
        return last.value
    elapsed = (target_ms - last.timestamp_ms) / 1000
    velocity = _velocity(samples[-4:])
    if model == "velocity":
        return last.value + velocity * elapsed
    if len(samples) < 7:
        raise ValueError("insufficient_model_history")
    older, recent = samples[-7:-3], samples[-4:]
    separation = (fmean(row.timestamp_ms for row in recent) - fmean(row.timestamp_ms for row in older)) / 1000
    if separation < .04:
        raise ValueError("unstable_numerical_fit")
    # Shrink the finite-difference acceleration to limit curvature extrapolation.
    acceleration = .75 * (velocity - _velocity(older)) / separation
    offset = (last.timestamp_ms - fmean(row.timestamp_ms for row in recent)) / 1000
    return last.value + (velocity + acceleration * offset) * elapsed + acceleration * elapsed**2 / 2


def _prefix_residuals(model: Model, samples: Sequence[ProjectedSample]) -> tuple[float, ...]:
    errors = []
    for end in range(7, len(samples)):
        estimate = _predict(model, samples[:end], samples[end].timestamp_ms)
        errors.append(abs(estimate - samples[end].value))
    return tuple(errors)


def forecast(
    request: ForecastRequest, samples: Sequence[ProjectedSample], phases: Sequence[ConfirmedPhase], *,
    model: Model | None = None,
) -> Forecast:
    """Only samples and confirmations available by origin may influence the result."""
    unit = "image_heights" if request.metric == "hip_image_y" else "degrees"
    phase = None
    window = ()
    quality = None
    direction = None
    target = None

    def reject(reason):
        return Forecast(request, unit, target, None, None, window, None, quality, Uncertainty("unavailable"),
                        Explanation(phase, direction, reason, "withheld"), reason)

    if type(request.horizon_ms) is not int or request.horizon_ms not in HORIZONS:
        return reject("unsupported_horizon")
    if type(request.origin_ms) is not int or request.origin_ms < 0:
        return reject("invalid_timestamps")
    target = request.origin_ms + request.horizon_ms
    capture = request.capture
    protocol = PROTOCOLS.get(capture.protocol)
    if not protocol or protocol.movement != capture.movement or not protocol.analyzer or capture.data_mode != "synthetic":
        return reject("unsupported_protocol")
    if capture.view not in protocol.views:
        return reject("incompatible_view")
    if request.metric not in CAPABILITIES[capture.movement]:
        return reject("incompatible_measurement_definition")
    if not request.side_verified or request.side not in ("left", "right"):
        return reject("ambiguous_side_identity")
    if model is not None and model not in MODELS:
        return reject("unsupported_model")
    if request.origin_ms > protocol.max_timestamp_ms:
        return reject("invalid_timestamps")

    if any(type(row.timestamp_ms) is not int for row in samples) or any(type(p.confirmed_at_ms) is not int for p in phases):
        return reject("invalid_timestamps")
    available = tuple(p for p in phases if p.confirmed_at_ms <= request.origin_ms)
    if any(type(p.confirmed_at_ms) is not int or type(p.anchor.timestamp_ms) is not int
           or not 0 <= p.anchor.timestamp_ms <= p.confirmed_at_ms or p.anchor.phase not in PHASES[capture.movement]
           or p.anchor.side not in (None, "left", "right") or p.anchor.repetition < 1 for p in available):
        return reject("invalid_phase_confirmation")
    eligible = tuple(p for p in available if p.anchor.side in (None, request.side))
    phase = max(eligible, key=lambda p: (p.anchor.timestamp_ms, p.confirmed_at_ms), default=None)
    if phase is None:
        return reject("ambiguous_movement_transition")
    if any(p.anchor.timestamp_ms == phase.anchor.timestamp_ms and p.anchor.phase != phase.anchor.phase
           for p in eligible):
        # Running contact/stance and jump takeoff/flight share a timestamp.
        allowed = [p for p in eligible if p.anchor.timestamp_ms == phase.anchor.timestamp_ms
                   and p.anchor.phase in _ALLOWED_PHASES[capture.movement]]
        if len(allowed) != 1:
            return reject("ambiguous_movement_transition")
        phase = allowed[0]
    if phase.anchor.phase not in _ALLOWED_PHASES[capture.movement]:
        return reject("ambiguous_movement_transition")
    start = max(phase.anchor.timestamp_ms, request.origin_ms - WINDOW_MS)
    prefix = tuple(row for row in samples if row.timestamp_ms <= request.origin_ms)
    if len(prefix) > protocol.max_frames or any(type(row.timestamp_ms) is not int or row.timestamp_ms < 0 for row in prefix) or any(
        a.timestamp_ms >= b.timestamp_ms for a, b in zip(prefix, prefix[1:])
    ):
        return reject("invalid_timestamps")
    window = tuple(row for row in prefix if row.timestamp_ms >= start)
    if any(row.side != request.side for row in window):
        return reject("anatomical_side_discontinuity")
    valid = sum(row.value is not None for row in window)
    gap = max((b.timestamp_ms-a.timestamp_ms for a,b in zip(window, window[1:])), default=None)
    quality = TrackingEvidence(len(window), valid, valid / len(window) if window else None, gap)
    if gap is not None and gap > MAX_GAP_MS:
        return reject("excessive_timestamp_gap")
    if not window or request.origin_ms - window[-1].timestamp_ms > MAX_GAP_MS:
        return reject("insufficient_observation_history")
    if valid < .8 * len(window):
        return reject("low_tracking_coverage")
    if valid != len(window):
        return reject("missing_or_occluded_measurements")
    lower, upper = _bounds(request.metric)
    if any(type(row.value) not in (int, float) or not isfinite(row.value) or not lower <= row.value <= upper for row in window):
        return reject("invalid_observed_value")
    span = window[-1].timestamp_ms - window[0].timestamp_ms
    if len(window) < 5 or span < 160 or request.horizon_ms > 2 * span:
        return reject("insufficient_observation_history")

    floor = 1 if unit == "degrees" else .005
    increments = [b.value - a.value for a, b in zip(window, window[1:])]
    if any(step >= floor for step in increments) and any(step <= -floor for step in increments):
        return reject("ambiguous_movement_transition")
    change = window[-1].value - window[0].value
    direction = "increasing" if change > floor else "decreasing" if change < -floor else "stable"

    residuals = {}
    try:
        for candidate in MODELS:
            residuals[candidate] = _prefix_residuals(candidate, window)
        chosen = model or "persistence"
        if model is None and len(window) >= 10 and direction != "stable":
            baseline_error = fmean(residuals["persistence"])
            threshold = .85 * baseline_error
            for candidate in ("velocity", "regularized_acceleration"):
                error = fmean(residuals[candidate])
                if error < threshold:
                    threshold, chosen = error, candidate
        predicted = _predict(chosen, window, target)
    except ValueError as error:
        return reject(str(error))
    if not isfinite(predicted) or not lower <= predicted <= upper:
        return reject("invalid_forecast_output")
    errors = residuals[chosen]
    return Forecast(request, unit, target, chosen, predicted, window, window[-1].value, quality,
                    Uncertainty("uncalibrated", fmean(errors) if errors else None, len(errors)),
                    Explanation(phase, direction, None, "explicit_benchmark_model" if model else "prefix_residual_selection"), None)


def from_landmarks(
    request: ForecastRequest, frames: Sequence[ImageFrame], phases: Sequence[ConfirmedPhase], *,
    coordinates: Literal["pixels", "normalized"] = "normalized", model: Model | None = None,
) -> Forecast:
    """Project only the causal prefix, independently of completed-cycle analyzers."""
    try:
        batch = normalize_frames(tuple(row for row in frames if row.timestamp_ms <= request.origin_ms), coordinates=coordinates)
    except (InvalidPoseInput, AttributeError, TypeError):
        # The invalid timestamp marker is within the prefix and fails validation.
        return forecast(request, (ProjectedSample(-1, request.side, None),), phases, model=model)
    samples = []
    for frame in batch:
        if batch and abs(frame.aspect / batch[0].aspect - 1) > .01:
            samples.append(ProjectedSample(frame.timestamp_ms, request.side, None))
            continue
        shoulder, hip, knee, ankle = (
            frame.point(request.side, joint, .65) for joint in ("shoulder", "hip", "knee", "ankle")
        )
        value = None
        if request.metric in ("knee_angle", "knee_flexion") and hip and knee and ankle:
            value = projected_joint_angle(hip, knee, ankle)
            if value is not None and request.metric == "knee_flexion":
                value = 180 - value
        elif request.metric == "hip_angle" and shoulder and hip and knee:
            value = projected_joint_angle(shoulder, hip, knee)
        elif request.metric == "trunk_inclination" and shoulder and hip and hip[1] - shoulder[1] >= .02:
            value = degrees(atan2(abs(shoulder[0] - hip[0]), hip[1] - shoulder[1]))
        elif request.metric == "hip_image_y" and hip:
            value = hip[1]
        samples.append(ProjectedSample(frame.timestamp_ms, request.side, value))
    return forecast(request, samples, phases, model=model)


@dataclass(frozen=True, slots=True)
class ForecastReference:
    observed: ReferenceDifference
    forecast: ReferenceDifference


def compare_forecast(result: Forecast, origin_evidence: HistoryObservation, baseline: Baseline) -> ForecastReference:
    """Compare at matching phase offsets using strictly historical samples."""

    def unavailable(reason: str) -> ReferenceDifference:
        return ReferenceDifference(baseline.baseline_id, baseline.revision, reason)

    request = result.request
    binding = request.capture
    phase = result.explanation.phase
    if result.reason or phase is None or result.target_ms is None:
        return ForecastReference(unavailable("observed_value_unavailable"), unavailable("forecast_unavailable"))
    cutoff = utc_instant(binding.capture_started_at) + timedelta(milliseconds=request.origin_ms)
    if (origin_evidence.evidence.capture != binding or origin_evidence.capture.comparison_key != request.comparison_key
            or origin_evidence.evidence.duration_ms is None
            or origin_evidence.evidence.conditions is None
            or origin_evidence.evidence.conditions.last_frame_ms is None
            or origin_evidence.evidence.conditions.last_frame_ms > request.origin_ms):
        unavailable_reference = unavailable("incompatible_reference_context")
        return ForecastReference(unavailable_reference, unavailable_reference)
    if origin_evidence.analyzed_at > cutoff or baseline.created_at > cutoff:
        leakage = unavailable("reference_leakage")
        return ForecastReference(leakage, leakage)

    def reference_at(time_ms: int, current: float | None) -> ReferenceDifference:
        offset = time_ms - phase.anchor.timestamp_ms

        def measure(row: HistoryObservation) -> float | None:
            if row.observation_id == origin_evidence.observation_id:
                return current
            matches = []
            for observation in row.evidence.observations:
                if observation.side not in (None, request.side):
                    continue
                anchor = next((event for event in observation.phases if event.phase == phase.anchor.phase), None)
                if anchor is None:
                    continue
                elapsed = anchor.timestamp_ms + offset
                end = next((event.timestamp_ms for event in observation.phases
                            if event.timestamp_ms > anchor.timestamp_ms), observation.phases[-1].timestamp_ms)
                if elapsed >= end:
                    continue
                sample = next((sample for sample in reversed(observation.trace) if sample.timestamp_ms <= elapsed), None)
                if sample is None or sample.timestamp_ms < anchor.timestamp_ms or elapsed - sample.timestamp_ms > 50:
                    continue
                if request.metric == "hip_image_y" and isinstance(sample, JumpSample):
                    # Historical jump traces record a bilateral hip center. The
                    # streaming input records one anatomical hip and is distinct.
                    continue
                channel = {"knee_angle": "knee", "knee_flexion": "knee", "hip_angle": "hip",
                           "trunk_inclination": "trunk", "hip_image_y": "hip_height"}[request.metric]
                value = channel_value(sample, channel, request.side)
                if value is not None:
                    matches.append(value)
            return median(matches) if matches else None

        return reference_difference(baseline, origin_evidence, measure)

    return ForecastReference(reference_at(result.observations[-1].timestamp_ms, result.observed_value),
                             reference_at(result.target_ms, result.predicted))
