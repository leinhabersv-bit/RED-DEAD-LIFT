"""Immutable, synthetic-only chronological observations for BIO-MEMORY."""

from dataclasses import dataclass, replace
from datetime import UTC, datetime
from math import isfinite
from typing import Literal
from uuid import UUID

from .evidence import Measurement, Side
from .measurement_registry import MEASUREMENTS, PHASE_DERIVED_MEASUREMENTS, definition_for
from .unified_evidence import OfflineEvidence, VersionedObservation

DEFINITION_VERSION = "1.0.0"


def utc_instant(value: datetime) -> datetime:
    if not isinstance(value, datetime) or value.utcoffset() is None:
        raise ValueError("timezone_aware_timestamp_required")
    return value.astimezone(UTC)


@dataclass(frozen=True, slots=True)
class MetricSelection:
    name: str
    scope: Literal["clip", "repetition", "gait_cycle"]
    side: Side | None = None

    def __post_init__(self) -> None:
        if not self.name or self.scope not in ("clip", "repetition", "gait_cycle") or self.side not in (None, "left", "right"):
            raise ValueError("invalid_metric_selection")


@dataclass(frozen=True, slots=True)
class HistoryObservation:
    observation_id: UUID
    analyzed_at: datetime
    capture: VersionedObservation
    definition_version: Literal["1.0.0"] = DEFINITION_VERSION

    def __post_init__(self) -> None:
        evidence = self.evidence
        binding = evidence.capture
        if any(not isinstance(value, UUID) or not value.int for value in (
            self.observation_id, binding.owner_id, binding.session_id, binding.attempt_id,
        )):
            raise ValueError("invalid_observation_identity")
        analysis = utc_instant(self.analyzed_at)
        measured = utc_instant(binding.measured_at)
        if not utc_instant(binding.capture_started_at) <= measured <= analysis:
            raise ValueError("invalid_timestamp_order")
        if (binding.data_mode != "synthetic" or evidence.confidence is not None
                or evidence.trusted_coaching_eligible or self.definition_version != DEFINITION_VERSION):
            raise ValueError("unsupported_history_evidence")
        if evidence.outcome not in ("measured", "partial", "abstained", "unavailable"):
            raise ValueError("malformed_observation")
        if self.capture.comparison_key is not None and (
            not isinstance(self.capture.comparison_key, str) or not self.capture.comparison_key.strip()
        ):
            raise ValueError("invalid_capture_conditions")
        conditions = evidence.conditions
        if conditions is not None:
            tracking = conditions.tracking
            coverage = tracking.coverage
            if (conditions.source != "synthetic_fixture" or not conditions.analysis_version or not conditions.model_version
                    or (conditions.reference_aspect is not None and not 0 < conditions.reference_aspect < float("inf"))
                    or type(tracking.frame_count) is not int or type(tracking.usable_frames) is not int
                    or not 0 <= tracking.usable_frames <= tracking.frame_count
                    or (coverage is not None and (type(coverage) not in (int, float) or not 0 <= coverage <= 1))
                    or (tracking.longest_gap_ms is not None and (type(tracking.longest_gap_ms) is not int or tracking.longest_gap_ms < 0))):
                raise ValueError("invalid_observation_conditions")
        if evidence.outcome in ("measured", "partial"):
            if (conditions is None or not evidence.protocol_version
                    or type(evidence.duration_ms) is not int or evidence.duration_ms < 0
                    or not any(d.movement == binding.movement and d.protocol == binding.protocol and d.view == binding.view
                               for d in MEASUREMENTS.values())):
                raise ValueError("invalid_measurement_context")
            for group in (evidence.measurements, *(item.measurements for item in evidence.observations)):
                keys = set()
                for metric in group:
                    key = (metric.name, metric.side)
                    if (key in keys or metric.side not in (None, "left", "right")
                            or type(metric.value) not in (int, float) or not isfinite(metric.value)):
                        raise ValueError("invalid_metric_value")
                    keys.add(key)
                    definition_for(binding.protocol, metric)
        elif not evidence.reason or evidence.measurements or evidence.observations:
            raise ValueError("invalid_unmeasured_evidence")
        if evidence.native is not None and (evidence.native.confidence is not None or evidence.native.conditions != conditions):
            raise ValueError("inconsistent_native_evidence")
        object.__setattr__(self, "analyzed_at", analysis)

    @property
    def evidence(self) -> OfflineEvidence:
        return self.capture.evidence

    @property
    def subject_id(self) -> UUID:
        return self.evidence.capture.owner_id

    @property
    def session_id(self) -> UUID:
        return self.evidence.capture.session_id

    @property
    def captured_at(self) -> datetime:
        return utc_instant(self.evidence.capture.measured_at)

    @property
    def comparison_eligible(self) -> bool:
        return (self.evidence.outcome in ("measured", "partial") and bool(self.capture.comparison_key)
                and self.evidence.conditions.reference_aspect is not None)

    def measurements(self, selection: MetricSelection) -> tuple[Measurement, ...]:
        derived = PHASE_DERIVED_MEASUREMENTS.get((self.evidence.capture.protocol, selection.name))
        if derived and selection.scope == "repetition":
            return tuple(Measurement(selection.name, obs.phases[-1].timestamp_ms - obs.phases[0].timestamp_ms,
                                     "milliseconds", "estimated", obs.side)
                         for obs in self.evidence.observations
                         if obs.kind == "repetition" and obs.side == selection.side
                         and len(obs.phases) >= 2 and obs.phases[0].phase == "setup"
                         and obs.phases[-1].phase == "completion"
                         and 0 <= obs.phases[0].timestamp_ms < obs.phases[-1].timestamp_ms)
        if selection.scope == "clip":
            values = self.evidence.measurements
        else:
            values = tuple(metric for observation in self.evidence.observations if observation.kind == selection.scope
                           for metric in observation.measurements)
        return tuple(metric for metric in values if metric.name == selection.name and metric.side == selection.side)


@dataclass(frozen=True, slots=True)
class BioMemory:
    subject_id: UUID
    observations: tuple[HistoryObservation, ...] = ()

    def __post_init__(self) -> None:
        if not isinstance(self.subject_id, UUID) or not self.subject_id.int:
            raise ValueError("invalid_subject_identity")
        ids: dict[UUID, HistoryObservation] = {}
        attempts: dict[UUID, UUID] = {}
        for observation in self.observations:
            if not isinstance(observation, HistoryObservation):
                raise ValueError("measured_history_requires_history_observation")
            if observation.subject_id != self.subject_id:
                raise ValueError("subject_mismatch")
            old = ids.get(observation.observation_id)
            attempt = observation.evidence.capture.attempt_id
            if (old is not None and old != observation) or (
                attempt in attempts and attempts[attempt] != observation.observation_id
            ):
                raise ValueError("conflicting_observation_identity")
            ids[observation.observation_id] = observation
            attempts[attempt] = observation.observation_id
        ordered = tuple(sorted(ids.values(), key=lambda item: (item.captured_at, item.analyzed_at, item.observation_id)))
        object.__setattr__(self, "observations", ordered)

    def append(self, observation: HistoryObservation) -> "BioMemory":
        return replace(self, observations=(*self.observations, observation))
