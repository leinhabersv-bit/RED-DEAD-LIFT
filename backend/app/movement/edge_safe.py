"""Offline capture checks and conservative suppression using a P2 authority snapshot."""

from collections.abc import Sequence
from dataclasses import dataclass, field
from datetime import datetime
from math import isfinite
from typing import Literal
from uuid import UUID

from .bio_memory import utc_instant
from .cross_motion import FEATURES
from .evidence import CaptureBinding
from .measurement_registry import MEASUREMENTS, PHASE_DERIVED_MEASUREMENTS
from .offline_protocols import PROTOCOLS
from .pose_processing import ImageFrame, InvalidPoseInput, normalize_frames
from .precog import CAPABILITIES
from .repair import RepairReport, diagnose
from .samie import Evidence, Profile, SafetySnapshot
from .unified_evidence import OfflineEvidence, evaluate_offline

type EdgeState = Literal[
    "evidence_available", "limited_evidence", "tracking_degraded", "capture_unavailable",
    "authorization_unavailable", "safety_restricted", "session_invalidated", "offline_evaluation_only",
]
type Capability = Literal["descriptive", "reference", "forecast", "hypothetical", "capture_quality"]


@dataclass(frozen=True, slots=True)
class Authority:
    """Read-only, short-lived projection of authoritative P2 and consent state."""

    subject_id: UUID
    session_id: UUID
    movement: str
    protocol: str
    safety: SafetySnapshot
    verified_at: datetime
    expires_at: datetime
    session_expires_at: datetime
    safety_decision_id: UUID
    consent_revision: int | None = None

    def reasons(self, capture: CaptureBinding, now: datetime) -> tuple[str, ...]:
        if (self.subject_id, self.session_id, self.movement, self.protocol) != (
            capture.owner_id, capture.session_id, capture.movement, capture.protocol,
        ):
            return ("authority_context_mismatch",)
        try:
            verified, expires, session_end = map(
                utc_instant, (self.verified_at, self.expires_at, self.session_expires_at),
            )
        except (TypeError, ValueError):
            return ("invalid_authority_timestamp",)
        reasons = self.safety.restrictions(capture.safety_revision)
        if self.safety_decision_id != capture.safety_decision_id:
            reasons += ("safety_decision_identity_mismatch",)
        if now >= session_end:
            reasons += ("session_expired",)
        if not verified <= now < expires:
            reasons += ("authority_stale_or_not_yet_effective",)
        if self.consent_revision is not None and (
            type(self.consent_revision) is not int or self.consent_revision < 1
        ):
            reasons += ("invalid_consent_revision",)
        return reasons


@dataclass(frozen=True, slots=True)
class EdgeReport:
    state: EdgeState
    capture: CaptureBinding
    evaluated_at: datetime
    capabilities: frozenset[Capability]
    reasons: tuple[str, ...]
    repair: RepairReport
    coaching_authorized: Literal[False] = field(default=False, init=False)
    assessment_authorized: Literal[False] = field(default=False, init=False)


def inspect_capture(
    capture: CaptureBinding, frames: Sequence[ImageFrame], *,
    coordinates: Literal["pixels", "normalized"],
) -> OfflineEvidence:
    """Reuse pose validation while preserving a sanitized input-failure distinction."""
    protocol = PROTOCOLS.get(capture.protocol)
    if protocol and protocol.analyzer and capture.view in protocol.views and capture.data_mode == "synthetic":
        try:
            normalize_frames(frames, coordinates=coordinates, max_frames=protocol.max_frames,
                             max_timestamp_ms=protocol.max_timestamp_ms)
        except InvalidPoseInput as exc:
            message = str(exc).lower()
            code = ("invalid_landmark_coordinates" if "coordinates" in message else
                    "timestamp_discontinuity" if "timestamp" in message else "invalid_pose_input")
            return OfflineEvidence(capture, None, "malformed", code)
    return evaluate_offline(capture, frames, coordinates=coordinates)


def evidence_issue(row: Evidence, capture: CaptureBinding) -> str | None:
    """Validate the metadata of a typed SAMIE row before rendering feedback."""
    if (row.subject_id, row.session_id, row.movement, row.protocol) != (
        capture.owner_id, capture.session_id, capture.movement, capture.protocol,
    ):
        return "evidence_context_mismatch"
    if (not row.evidence_id or not row.observation_ids or not all(
        isinstance(oid, UUID) and oid.int for oid in row.observation_ids
    ) or not all((row.source, row.algorithm_version, row.model_version,
                  row.metric.definition, row.metric.version, row.metric.frame))):
        return "missing_provenance"
    if row.side not in (None, "left", "right") or (row.source == "asym_x" and row.side is not None):
        return "unsupported_anatomical_side"
    if (row.region not in ("knee", "hip", "trunk", "ankle", "whole_movement")
            or row.region == "ankle"):
        return "unsupported_anatomical_region"
    if type(row.value) not in (int, float) or not isfinite(row.value):
        return "invalid_measurement_value"
    if (len(row.support_ms) != 2 or any(type(value) is not int for value in row.support_ms)
            or not 0 <= row.support_ms[0] <= row.support_ms[1]):
        return "invalid_support_interval"
    if row.source in ("unified", "phase_x", "bio_twin", "asym_x"):
        key = capture.protocol, row.metric.name
        definition = MEASUREMENTS.get(key) or PHASE_DERIVED_MEASUREMENTS.get(key)
        if definition is None or definition.unit != row.metric.unit:
            return "invalid_measurement_definition_or_unit"
    elif row.source in ("precog", "precog_reference"):
        if (row.metric.name not in CAPABILITIES[capture.movement]
                or row.metric.unit != ("image_heights" if row.metric.name == "hip_image_y" else "degrees")):
            return "invalid_measurement_definition_or_unit"
    elif row.source == "chain_x":
        if row.metric.unit != "milliseconds":
            return "invalid_measurement_definition_or_unit"
    elif row.source == "fatigue_sense":
        definition = FEATURES.get(row.metric.name)
        if definition is None or (definition.protocol, definition.unit) != (capture.protocol, row.metric.unit):
            return "invalid_measurement_definition_or_unit"
    else:
        return "unsupported_evidence_source"
    if row.kind == "forecast" and row.source not in ("precog", "precog_reference"):
        return "unsupported_forecast_source"
    if row.kind == "forecast" and (
        type(row.target_ms) is not int or row.target_ms <= row.support_ms[1]
        or row.phase_confirmed_at_ms is None or row.phase_anchor_ms is None
        or not 0 <= row.phase_anchor_ms <= row.phase_confirmed_at_ms <= row.target_ms
    ):
        return "invalid_forecast_provenance"
    if row.source == "precog" and row.kind != "forecast":
        return "forecast_classification_mismatch"
    return None


def evaluate_edge(
    evidence: OfflineEvidence, *, now: datetime, authority: Authority | None = None,
    profile: Profile | None = None, authority_available: bool = True,
) -> EdgeReport:
    now = utc_instant(now)
    capture = evidence.capture
    if not authority_available or authority is None:
        restrictions = ("authority_unavailable",)
        snapshot = SafetySnapshot()
    else:
        restrictions = authority.reasons(capture, now)
        snapshot = SafetySnapshot() if restrictions else authority.safety
    relevant_profile = profile if profile and profile.capture_binding == capture and (
        profile.subject_id, profile.session_id, profile.movement, profile.protocol
    ) == (capture.owner_id, capture.session_id, capture.movement, capture.protocol) else None
    if relevant_profile:
        restrictions = tuple(dict.fromkeys((*restrictions, *relevant_profile.safety_restrictions)))
    report = diagnose(evidence, safety=snapshot, profile=relevant_profile)
    diagnostics = list(restrictions)
    if evidence.reason:
        diagnostics.append(evidence.reason)
    if profile is not None and relevant_profile is None:
        diagnostics.append("profile_capture_binding_mismatch")
    capabilities: frozenset[Capability] = frozenset()
    if restrictions:
        if any(reason.startswith("session_") or reason == "authority_context_mismatch" for reason in restrictions):
            state = "session_invalidated"
        elif any(reason in restrictions for reason in (
            "urgent_safety_decision", "professional_consultation", "persistent_reported_pain",
            "worsening_reported_pain", "movement_restricted",
        )):
            state = "safety_restricted"
        else:
            state = "authorization_unavailable"
    elif capture.data_mode != "synthetic":
        state = "offline_evaluation_only"
    elif capture.protocol not in PROTOCOLS or evidence.outcome in ("malformed", "unavailable"):
        state = "capture_unavailable"
    elif evidence.outcome == "abstained" or any(gap.code in (
        "occlusion_or_low_coverage", "tracking_gap", "missing_landmarks",
    ) for gap in report.gaps):
        state = "tracking_degraded"
        capabilities = frozenset({"capture_quality"})
    elif relevant_profile is None:
        state = "limited_evidence"
        capabilities = frozenset({"capture_quality"})
    else:
        usable = []
        for group in relevant_profile.groups:
            for row in group.evidence:
                reason = evidence_issue(row, capture)
                if reason:
                    diagnostics.append(reason)
                else:
                    usable.append(row)
        permitted: set[Capability] = {"capture_quality"}
        if any(row.kind in ("derived", "observed") for row in usable):
            permitted.update(("descriptive", "hypothetical"))
        if any(row.reference is not None and row.kind == "reference" for row in usable):
            permitted.add("reference")
        if any(row.kind == "forecast" for row in usable):
            permitted.add("forecast")
        capabilities = frozenset(permitted)
        state = "limited_evidence" if evidence.outcome == "partial" or diagnostics else "evidence_available"
    if restrictions and any(gap.suggestion for gap in report.gaps):
        report = diagnose(evidence, safety=SafetySnapshot(), profile=relevant_profile)
    diagnostics.extend(gap.code for gap in report.gaps)
    return EdgeReport(state, capture, now, capabilities, tuple(dict.fromkeys(diagnostics)), report)
