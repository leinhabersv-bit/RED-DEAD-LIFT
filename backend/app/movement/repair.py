"""Deterministic offline capture diagnostics governed by the existing P2 restrictions."""

from collections.abc import Sequence
from dataclasses import dataclass, field
from typing import Literal

from .measurement_registry import MEASUREMENTS, PHASE_DERIVED_MEASUREMENTS
from .offline_protocols import PROTOCOLS
from .samie import Profile, SafetySnapshot
from .unified_evidence import OfflineEvidence, PHASES


@dataclass(frozen=True, slots=True)
class EvidenceGap:
    code: str
    affected_metrics: tuple[str, ...]
    withheld_because: str
    capture_may_help: bool
    suggestion: str | None
    reacquisition_prohibited: bool


@dataclass(frozen=True, slots=True)
class RepairReport:
    state: Literal["suppressed_by_safe_gate", "capture_quality_options", "no_capture_suggestion"]
    gaps: tuple[EvidenceGap, ...]
    safety_restrictions: tuple[str, ...]
    explanation: str
    coaching_authorized: Literal[False] = field(default=False, init=False)
    assessment_authorized: Literal[False] = field(default=False, init=False)


# Known diagnostics from the movement analyzers and SAMIE. Unrecognized
# abstentions remain surfaced without prescribing reacquisition.
_QUALITY = (
    (("incompatible_view", "unsupported_view", "unsupported_camera_view"), "unsupported_view",
     "A supported camera perspective is required for projected measurements.", "Reposition the camera to the supported view."),
    (("insufficient_observable_joints", "insufficient_landmarks", "insufficient_tracking",
      "feet_out_of_frame", "missing_foot_or_ankle_landmarks"), "missing_landmarks",
     "Required landmarks were insufficiently visible.", "Keep the whole body visible and improve lighting."),
    (("excessive_tracking_loss", "low_tracking_coverage", "insufficient_tracking_coverage",
      "missing_or_occluded_measurements"), "occlusion_or_low_coverage",
     "Tracking coverage was insufficient; occlusion is one possible cause.", "Reduce occlusion and keep the whole body visible."),
    (("ambiguous_side_identity", "anatomical_side_discontinuity", "inconsistent_phase_or_side", "ambiguous_lead_leg"), "side_ambiguity",
     "Anatomical side or phase identity could not be verified.", "Keep the supported side visible throughout capture."),
    (("no_complete_squat", "no_complete_lunge", "no_complete_gait_cycle", "no_complete_jump",
      "no_complete_deadlift", "incomplete_phase_sequence", "incomplete_squat", "unreliable_phase_evidence",
      "incomplete_recovery", "incomplete_descent", "unreliable_phase_transitions", "incomplete_jump",
      "incomplete_takeoff", "incomplete_stabilization", "incomplete_lift", "incomplete_lockout",
      "incomplete_lowering", "incomplete_return"), "incomplete_phases",
     "A complete sequence of required phases was unavailable.", "Include the full repetition only when P2 permits capture."),
    (("invalid_timestamps", "invalid_support_interval", "excessive_timestamp_gap",
      "discontinuous_repetitions", "invalid_pose_input", "timestamp_discontinuity"), "timestamp_or_input_discontinuity",
     "The timestamp sequence or pose input did not qualify.", "Use a stable camera placement and avoid abrupt camera movement."),
    (("unstable_aspect", "unstable_capture"), "unstable_camera",
     "The capture geometry did not stay stable.", "Use a stable camera placement and avoid abrupt camera movement."),
    (("insufficient_contiguous_tracking", "tracking_gap"), "tracking_gap",
     "Continuous usable tracking was unavailable.", "Keep the whole body visible with a stable camera placement."),
    (("insufficient_capture_duration", "capture_too_short"), "inadequate_duration",
     "There was no usable capture interval.", "Include the full supported capture window only when P2 permits capture."),
)


def diagnose(
    evidence: OfflineEvidence, *, safety: SafetySnapshot = SafetySnapshot(), profile: Profile | None = None,
    requested_metrics: Sequence[str] = (),
) -> RepairReport:
    """Convert offline quality diagnostics into descriptive, safety-suppressed suggestions."""
    capture = evidence.capture
    restrictions = safety.restrictions(capture.safety_revision)
    protocol = PROTOCOLS.get(capture.protocol)
    definitions = set(MEASUREMENTS) | set(PHASE_DERIVED_MEASUREMENTS)
    supported = {name for key, name in definitions if key == capture.protocol}
    requested = set(requested_metrics)
    affected = tuple(sorted((requested & supported) or set(evidence.unavailable_metrics) or supported))
    gaps: dict[str, EvidenceGap] = {}

    def add(code: str, why: str, text: str | None = None, metrics: tuple[str, ...] = affected) -> None:
        gaps[code] = EvidenceGap(code, metrics, why, text is not None,
                                 None if restrictions else text, bool(restrictions))

    reasons = {evidence.reason} if evidence.reason else set()
    if protocol and capture.view not in protocol.views:
        reasons.add("incompatible_view")
    if evidence.duration_ms == 0:
        reasons.add("insufficient_capture_duration")
    tracking = evidence.conditions.tracking if evidence.conditions else None
    if tracking and tracking.coverage is not None and tracking.coverage < .8:
        reasons.add("insufficient_tracking_coverage")
    if evidence.outcome in ("measured", "partial") and (
        not evidence.observations or any(tuple(event.phase for event in row.phases) != PHASES[capture.movement]
                                        for row in evidence.observations)
    ):
        reasons.add("incomplete_phase_sequence")

    groups = {}
    valid_profile = profile is not None and (profile.subject_id, profile.session_id, profile.protocol, profile.movement) == (
        capture.owner_id, capture.session_id, capture.protocol, capture.movement,
    )
    if valid_profile:
        groups = {row.dimension: row for row in profile.groups}
        reasons.update(notice.reason for row in profile.groups for notice in row.notices)
        restrictions = tuple(dict.fromkeys((*restrictions, *profile.safety_restrictions)))
    elif profile is not None:
        add("incompatible_profile", "The supplied evidence profile belongs to a different capture context.")

    for source_codes, code, explanation, suggestion in _QUALITY:
        if reasons.intersection(source_codes):
            add(code, explanation, suggestion)
    if requested - supported:
        add("unsupported_metric", "The requested measurement is outside the protocol's registered definitions.",
            metrics=tuple(sorted(requested - supported)))
    if protocol is None or "unsupported_protocol" in reasons:
        add("unsupported_protocol", "No capture requirements are registered for this protocol.")
    if evidence.reason and not any(evidence.reason in row[0] for row in _QUALITY):
        add(evidence.reason, f"Source evidence was withheld or incomplete ({evidence.reason.replace('_', ' ')}).")
    if not groups.get("current") or not any(row.reference for row in groups["current"].evidence):
        add("reference_missing", "A compatible personal reference with historical observations is unavailable.")
    if groups.get("current") and any("reference" in item.reason or "baseline" in item.reason
                                      for item in groups["current"].notices if item.status in ("incompatible", "conflicting")):
        add("incompatible_baseline", "The reference revision, contributor history or capture context did not qualify.")
    if not groups.get("bilateral") or not groups["bilateral"].evidence:
        add("bilateral_missing", "Verified paired left and right measurements are unavailable.",
            metrics=("stance_duration",) if capture.movement == "running" else ())
    if not groups.get("within_session") or not groups["within_session"].evidence:
        add("trend_insufficient", "A qualified set of comparable within-session observations is unavailable.")
    if not groups.get("forecast") or not groups["forecast"].evidence:
        add("forecast_insufficient", "Causal prefix quality, phase confirmation or forecast history did not qualify.")
    add("confidence_uncalibrated", "Offline measurement coverage cannot establish calibrated confidence.", metrics=())
    if restrictions:
        state = "suppressed_by_safe_gate"
        explanation = "Reacquisition is suppressed by the applicable P2 SAFE-GATE or session restrictions."
    elif any(gap.suggestion for gap in gaps.values()):
        state = "capture_quality_options"
        explanation = "Capture-quality options are conditional on current P2 authorization."
    else:
        state = "no_capture_suggestion"
        explanation = "The available gaps have no supported capture-quality suggestion."
    return RepairReport(state, tuple(gaps[key] for key in sorted(gaps)), restrictions, explanation)
