"""Synthetic-only evidence composition. Inputs are internal algorithm objects, never wire data."""

from collections import Counter, defaultdict
from collections.abc import Sequence
from dataclasses import dataclass, field, replace
from datetime import datetime, timedelta
from decimal import Decimal
from statistics import median
from typing import Literal
from uuid import UUID

from . import asym_x, bio_twin, chain_x, cross_motion, fatigue_sense, precog
from .bio_memory import BioMemory, HistoryObservation, utc_instant
from .cross_motion import FeatureRequest
from .evidence import CaptureBinding, Movement, Side, TrackingEvidence
from .measurement_registry import MEASUREMENTS, PHASE_DERIVED_MEASUREMENTS
from .unified_evidence import PHASES

type Dimension = Literal["current", "forecast", "exposure", "within_session", "bilateral", "coordination"]
type Kind = Literal["observed", "derived", "reference", "trend", "forecast"]
type Region = Literal["knee", "hip", "trunk", "ankle", "whole_movement"]
type Status = Literal["available", "partial", "conflicting", "incompatible", "insufficient", "uncalibrated", "withheld"]

RESEARCH_WEIGHTS: tuple[tuple[Dimension, Decimal], ...] = tuple(
    (name, Decimal(weight)) for name, weight in (
        ("current", ".20"), ("forecast", ".25"), ("exposure", ".15"),
        ("within_session", ".15"), ("bilateral", ".10"), ("coordination", ".10"),
    )
)
RESEARCH_WEIGHT_TOTAL = sum(weight for _, weight in RESEARCH_WEIGHTS)
LIMITATION = "Synthetic, projected movement evidence. Clinical interpretation and coaching authorization remain unavailable."
MISSING = {
    "current": "qualified current measurement; compatible personal baseline for a deviation",
    "forecast": "qualified causal forecast; matched phase-offset reference for a deviation",
    "exposure": "complete exposure records and a reviewed exposure definition",
    "within_session": "sufficient comparable observations within the session",
    "bilateral": "verified anatomical sides and matched bilateral observations",
    "coordination": "supported joint channels and a qualified common phase interval",
}


@dataclass(frozen=True, slots=True)
class MetricIdentity:
    name: str
    definition: str
    version: str
    unit: str
    frame: str
    scope: str
    phase: str | None = None


@dataclass(frozen=True, slots=True)
class Reference:
    baseline_id: UUID
    revision: int
    created_at: datetime
    contributor_ids: tuple[UUID, ...]


@dataclass(frozen=True, slots=True)
class Evidence:
    evidence_id: str
    subject_id: UUID
    session_id: UUID
    movement: Movement
    protocol: str
    region: Region
    side: Side | None
    metric: MetricIdentity
    kind: Kind
    value: float
    captured_at: datetime
    available_at: datetime
    support_ms: tuple[int, int]
    observation_ids: tuple[UUID, ...]
    source: str
    algorithm_version: str
    model_version: str
    comparison_key: str | None
    reference_aspect: float | None
    tracking: TrackingEvidence
    reference: Reference | None = None
    target_ms: int | None = None
    direction: str | None = None
    lineage: tuple[str, ...] = ()
    phase_anchor_ms: int | None = None
    phase_confirmed_at_ms: int | None = None
    confidence: None = field(default=None, init=False)


@dataclass(frozen=True, slots=True)
class Notice:
    dimension: Dimension
    status: Status
    reason: str
    evidence_ids: tuple[str, ...] = ()
    observation_ids: tuple[UUID, ...] = ()


@dataclass(frozen=True, slots=True)
class EvidenceGroup:
    dimension: Dimension
    status: Status
    evidence: tuple[Evidence, ...]
    notices: tuple[Notice, ...]
    missing: tuple[str, ...]
    limitations: str = LIMITATION


@dataclass(frozen=True, slots=True)
class SafetySnapshot:
    """Offline copy of external restrictions. This type issues no authorization."""

    urgent: bool = False
    consultation: bool = False
    persistent_pain: bool = False
    worsening_pain: bool = False
    restricted: bool = False
    consent_active: bool = False
    session_active: bool = False
    assessment_current: bool = False
    revision: int | None = None

    def restrictions(self, capture_revision: int) -> tuple[str, ...]:
        return tuple(reason for condition, reason in (
            (self.urgent, "urgent_safety_decision"),
            (self.consultation, "professional_consultation"),
            (self.persistent_pain, "persistent_reported_pain"),
            (self.worsening_pain, "worsening_reported_pain"),
            (self.restricted, "movement_restricted"),
            (self.consent_active is not True, "consent_missing_or_withdrawn"),
            (self.session_active is not True, "session_stopped_or_expired"),
            (self.assessment_current is not True, "assessment_authorization_stale"),
            (type(self.revision) is not int or self.revision != capture_revision, "safety_revision_mismatch"),
        ) if condition)


@dataclass(frozen=True, slots=True)
class Profile:
    subject_id: UUID
    session_id: UUID
    movement: Movement
    protocol: str
    groups: tuple[EvidenceGroup, ...]
    independent_observation_ids: tuple[UUID, ...]
    cross_motion: cross_motion.CrossMotionSummary | None
    safety_restrictions: tuple[str, ...]
    capture_binding: CaptureBinding | None = None
    scalar: None = field(default=None, init=False)
    calibrated_confidence: None = field(default=None, init=False)
    coaching_authorized: Literal[False] = field(default=False, init=False)


@dataclass(frozen=True, slots=True)
class ForecastInput:
    request: precog.ForecastRequest
    samples: tuple[precog.ProjectedSample, ...]
    phases: tuple[precog.ConfirmedPhase, ...]
    # Optional separately analyzed causal prefix for same-phase references.
    prefix: HistoryObservation | None = None


def _region(name: str) -> Region:
    if "knee_minus_hip" in name or "hip_knee" in name:
        return "whole_movement"
    for region in ("knee", "hip", "trunk"):
        if region in name.split("_"):
            return region
    return "whole_movement"


def _metric(
    item: HistoryObservation, name: str, unit: str, scope: str, definition: str, *,
    phase: str | None = None, version: str | None = None,
) -> MetricIdentity:
    if unit == "degrees":
        frame = "aspect_corrected_2d_side_projection"
    elif unit == "image_heights":
        frame = "image_relative_side_projection"
    else:
        frame = "capture_clock" if unit == "milliseconds" else "protocol_relative"
    return MetricIdentity(name, definition, version or item.definition_version, unit, frame, scope, phase)


def _row(item, metric, *, key, kind, value, side, support, source, reference=None,
         target=None, direction=None, available_at=None, region=None, algorithm=None, lineage=()):
    capture = item.evidence.capture
    conditions = item.evidence.conditions
    return Evidence(
        f"{item.observation_id}:{source}:{key}", item.subject_id, item.session_id, capture.movement,
        capture.protocol, region or _region(metric.name), side, metric, kind, value,
        item.captured_at, available_at or item.analyzed_at, support, (item.observation_id,), source,
        algorithm or conditions.analysis_version, conditions.model_version, item.capture.comparison_key,
        conditions.reference_aspect, conditions.tracking,
        reference, target, direction, lineage,
    )


def _reference(baseline: bio_twin.Baseline) -> Reference:
    return Reference(baseline.baseline_id, baseline.revision, utc_instant(baseline.created_at),
                     tuple(sorted(row.observation_id for row in baseline.reference)))


def _baseline_reason(baseline: bio_twin.Baseline, target: HistoryObservation, as_of: datetime) -> str | None:
    # Rebuild the historical inputs using BIO-TWIN's eligibility rules. Revisions
    # can change state and membership, but cannot supply arbitrary statistics.
    if (not isinstance(baseline.baseline_id, UUID) or not baseline.baseline_id.int
            or type(baseline.revision) is not int or baseline.revision < 1
            or baseline.state not in ("rolling", "frozen")):
        return "invalid_baseline_revision_or_state"
    try:
        created = utc_instant(baseline.created_at)
        if created > min(as_of, target.analyzed_at):
            return "future_reference_creation"
        history = BioMemory(target.subject_id, baseline.reference)
        rebuilt = bio_twin.create_baseline(
            history, target, baseline.selection, baseline_id=baseline.baseline_id,
            created_at=created, window_limit=baseline.window_limit,
        ).baseline
    except (ValueError, TypeError):
        return "invalid_reference_provenance"
    if rebuilt is None or rebuilt.reference != baseline.reference:
        return "ineligible_reference_or_contributor_leakage"
    if (rebuilt.statistics, rebuilt.context, rebuilt.unit) != (baseline.statistics, baseline.context, baseline.unit):
        return "incompatible_reference_definition_or_statistics"
    return None


def _observation_reason(
    item: HistoryObservation, target: HistoryObservation, as_of: datetime, max_age: timedelta,
) -> str | None:
    if item.subject_id != target.subject_id:
        return "subject_mismatch"
    if item.analyzed_at > as_of or item.captured_at > as_of:
        return "future_observation"
    if as_of - item.captured_at > max_age:
        return "stale_observation"
    if item.evidence.outcome not in ("measured", "partial"):
        return item.evidence.reason or "observation_unavailable"
    conditions = item.evidence.conditions
    if (conditions.tracking.coverage is None
            or conditions.tracking.coverage < cross_motion.MIN_COVERAGE):
        return "insufficient_tracking_coverage"
    start, end = conditions.first_frame_ms, conditions.last_frame_ms
    if (type(start) is not int or type(end) is not int or not 0 <= start <= end
            or item.evidence.duration_ms != end - start
            or utc_instant(item.evidence.capture.capture_started_at) + timedelta(milliseconds=end) > item.captured_at):
        return "invalid_support_interval"
    seen = set()
    for obs in item.evidence.observations:
        key = (obs.side, obs.index)
        times = tuple(event.timestamp_ms for event in obs.phases)
        if (key in seen or obs.side not in (None, "left", "right")
                or tuple(event.phase for event in obs.phases) != PHASES[item.evidence.capture.movement]
                or any(type(t) is not int or not start <= t <= end for t in times)
                or tuple(sorted(times)) != times
                or any(event.side != obs.side or event.repetition != obs.index for event in obs.phases)):
            return "inconsistent_phase_or_side"
        seen.add(key)
    return None


def _observations(item, support):
    protocol = item.evidence.capture.protocol
    for scope, index, interval, metrics in (
        ("clip", "clip", support, item.evidence.measurements),
        *((obs.kind, f"{obs.side}:{obs.index}", (obs.phases[0].timestamp_ms, obs.phases[-1].timestamp_ms),
           obs.measurements) for obs in item.evidence.observations),
    ):
        for measurement in metrics:
            definition = MEASUREMENTS[protocol, measurement.name]
            yield _row(item, _metric(item, measurement.name, measurement.unit, scope, definition.description),
                       key=f"{index}:{measurement.side}:{measurement.name}",
                       kind="observed" if measurement.origin == "observed" else "derived",
                       value=measurement.value, side=measurement.side, support=interval, source="unified")
    derived = PHASE_DERIVED_MEASUREMENTS.get((protocol, "repetition_duration"))
    if derived:
        for obs in item.evidence.observations:
            interval = (obs.phases[0].timestamp_ms, obs.phases[-1].timestamp_ms)
            if interval[0] < interval[1]:
                yield _row(item, _metric(item, derived.identifier, derived.unit, obs.kind, derived.description,
                                         phase="setup_to_completion"),
                           key=f"{obs.side}:{obs.index}:duration", kind="derived",
                           value=interval[1] - interval[0], side=obs.side, support=interval, source="phase_x")


def _forecast_rows(item, supplied, baselines, *, as_of, max_age):
    request = supplied.request
    capture = item.evidence.capture
    if (replace(request.capture, measured_at=capture.measured_at) != capture
            or request.comparison_key != item.capture.comparison_key):
        return (), ("incompatible_forecast_capture",)
    if type(request.origin_ms) is not int or not 0 <= request.origin_ms <= 120_000:
        return (), ("invalid_forecast_origin",)
    cutoff = utc_instant(request.capture.capture_started_at) + timedelta(milliseconds=request.origin_ms)
    if cutoff > min(as_of, item.captured_at):
        return (), ("future_forecast_origin",)
    result = precog.forecast(request, supplied.samples, supplied.phases)
    if result.reason:
        return (), (result.reason,)
    phase = result.explanation.phase.anchor.phase
    interval = (result.observations[0].timestamp_ms, result.observations[-1].timestamp_ms)
    metric = _metric(item, request.metric, result.unit, "phase_point",
                     f"PRECOG projected {request.metric.replace('_', ' ')} at a phase offset",
                     phase=phase, version=result.version)
    key = f"{request.side}:{request.origin_ms}:{request.horizon_ms}:{request.metric}"
    rows = [_row(item, metric, key=key, kind="forecast", value=result.predicted, side=request.side,
                 support=interval, source="precog", target=result.target_ms, available_at=cutoff,
                 algorithm=f"{result.version}/{result.model}")]
    rows[0] = replace(
        rows[0], captured_at=cutoff, tracking=result.quality, direction=result.explanation.direction,
        phase_anchor_ms=result.explanation.phase.anchor.timestamp_ms,
        phase_confirmed_at_ms=result.explanation.phase.confirmed_at_ms,
    )
    reasons = []
    prefix = supplied.prefix
    if prefix is None:
        return tuple(rows), ("matched_phase_reference_missing",)
    if (prefix.observation_id != item.observation_id or prefix.evidence.capture != request.capture
            or prefix.captured_at > cutoff or _observation_reason(prefix, item, as_of, max_age)):
        return tuple(rows), ("invalid_causal_prefix_provenance",)
    for baseline in baselines:
        reason = _baseline_reason(baseline, prefix, cutoff)
        if reason:
            reasons.append(reason)
            continue
        comparisons = precog.compare_forecast(result, prefix, baseline)
        ref = _reference(baseline)
        for label, comparison in (("observed", comparisons.observed), ("forecast", comparisons.forecast)):
            if comparison.difference is None:
                reasons.append(comparison.reason)
                continue
            comparison_metric = replace(metric, definition=metric.definition + " minus the matched historical median")
            rows.append(replace(_row(
                item, comparison_metric, key=f"{key}:{ref.baseline_id}:{ref.revision}:{label}",
                kind="forecast" if label == "forecast" else "reference",
                value=comparison.difference, side=request.side, support=interval, source="precog_reference",
                target=result.target_ms if label == "forecast" else None,
                reference=Reference(ref.baseline_id, ref.revision, ref.created_at,
                                    tuple(sorted(comparison.reference_observation_ids))),
                direction=_direction(comparison.difference), available_at=cutoff, algorithm=result.version,
                lineage=(rows[0].evidence_id,) if label == "forecast" else (),
            ), captured_at=cutoff, tracking=result.quality, phase_anchor_ms=rows[0].phase_anchor_ms,
                phase_confirmed_at_ms=rows[0].phase_confirmed_at_ms))
    if not reasons and len(rows) == 1:
        reasons.append("matched_phase_reference_missing")
    return tuple(rows), tuple(reasons)


def _direction(value: float) -> Literal["higher", "lower", "unchanged"]:
    return "higher" if value > 0 else "lower" if value < 0 else "unchanged"


def _group(dimension: Dimension, evidence: Sequence[Evidence], notices: Sequence[Notice]) -> EvidenceGroup:
    rows = tuple(sorted(evidence, key=lambda row: row.evidence_id))
    diagnostics = tuple(sorted(set(notices), key=lambda n: (n.reason, n.evidence_ids, n.observation_ids)))
    if any(n.status == "conflicting" for n in diagnostics):
        status = "conflicting"
    elif rows and dimension == "forecast":
        status = "uncalibrated"
    elif rows:
        status = "partial" if diagnostics else "available"
    else:
        status = next((status for status in ("withheld", "incompatible") if any(
            n.status == status for n in diagnostics)), "insufficient")
    return EvidenceGroup(dimension, status, rows, diagnostics, (MISSING[dimension],) if not rows or diagnostics else ())


def build_profile(
    target: HistoryObservation, *, as_of: datetime, max_age: timedelta,
    additional: Sequence[HistoryObservation] = (), history: BioMemory | None = None,
    baselines: Sequence[bio_twin.Baseline] = (), forecasts: Sequence[ForecastInput] = (),
    trend_requests: Sequence[FeatureRequest] = (), cross_requests: Sequence[FeatureRequest] = (),
    cross_baselines: Sequence[tuple[str, bio_twin.Baseline]] = (),
    coordination: Sequence[tuple[chain_x.PhaseSelection, int]] = (),
    bilateral_metrics: Sequence[str] = (), verified_side_ids: frozenset[UUID] = frozenset(),
    safety: SafetySnapshot = SafetySnapshot(),
) -> Profile:
    """Compose private evidence from registered algorithms and an explicit time policy."""
    as_of = utc_instant(as_of)
    if not isinstance(max_age, timedelta) or max_age <= timedelta():
        raise ValueError("positive_evidence_age_required")
    evidence: dict[Dimension, list[Evidence]] = defaultdict(list)
    notices: dict[Dimension, list[Notice]] = defaultdict(list)
    capture = target.evidence.capture

    def note(dimension, status, reason, item=target, ids=()):
        notices[dimension].append(Notice(dimension, status, reason, tuple(sorted(ids)), (item.observation_id,)))

    # Deduplicate by both observation and capture identity. Quarantine every
    # claimant of a contradictory ID instead of choosing based on input order.
    valid = []
    candidates = [target]
    for item in additional:
        if item.subject_id != target.subject_id:
            notices["current"].append(Notice("current", "incompatible", "subject_mismatch"))
        elif (item.session_id, item.evidence.capture.protocol) != (target.session_id, capture.protocol):
            note("current", "incompatible", "incompatible_session_or_protocol", item)
        else:
            candidates.append(item)
    identities = defaultdict(list)
    attempts = defaultdict(set)
    for item in candidates:
        identities[item.observation_id].append(item)
        attempts[item.evidence.capture.attempt_id].add(item.observation_id)
    for oid, copies in sorted(identities.items()):
        item = copies[0]
        if any(copy != item for copy in copies) or len(attempts[item.evidence.capture.attempt_id]) > 1:
            note("current", "conflicting", "contradictory_source_identity", item)
            continue
        reason = _observation_reason(item, target, as_of, max_age)
        if reason:
            note("current", "withheld", reason, item)
        else:
            valid.append(item)

    references_by_id = defaultdict(list)
    for baseline in baselines:
        if baseline not in references_by_id[baseline.baseline_id]:
            references_by_id[baseline.baseline_id].append(baseline)
    accepted_refs = []
    if target in valid:
        for copies in references_by_id.values():
            if len(copies) > 1:
                note("current", "conflicting", "conflicting_reference_revisions_or_identity")
                continue
            baseline = copies[0]
            reason = _baseline_reason(baseline, target, as_of)
            if reason:
                note("current", "incompatible", reason)
            else:
                accepted_refs.append(baseline)

    for item in valid:
        conditions = item.evidence.conditions
        support = (conditions.first_frame_ms, conditions.last_frame_ms)
        raw = tuple(_observations(item, support))
        evidence["current"].extend(raw)
        if item.evidence.outcome == "partial":
            note("current", "partial", "partial_metric_availability", item)
        if item != target:
            continue
        for baseline in accepted_refs:
            result = bio_twin.compare(baseline, item)
            selection = baseline.selection
            parents = tuple(row for row in raw if (row.metric.name, row.metric.scope, row.side)
                            == (selection.name, selection.scope, selection.side))
            if not result.eligible or not parents:
                note("current", "insufficient", result.reason or "reference_metric_unavailable")
                continue
            ref = _reference(baseline)
            evidence["current"].append(_row(
                item, parents[0].metric, key=f"{ref.baseline_id}:{ref.revision}", kind="reference",
                value=result.signed_difference, side=selection.side, support=support, source="bio_twin",
                reference=ref, direction=result.direction, algorithm="1.0.0",
                lineage=tuple(sorted(row.evidence_id for row in parents)),
            ))
        for name in sorted(set(bilateral_metrics)):
            result = asym_x.compare_bilateral(item, name, verified_side_ids=verified_side_ids)
            if result.reason or result.signed_difference is None:
                note("bilateral", "insufficient", result.reason or "bilateral_difference_unavailable")
                continue
            metric = _metric(item, name, result.unit, "bilateral_pairs", "Anatomical left minus right in matched observations")
            evidence["bilateral"].append(_row(item, metric, key=name, kind="derived", value=result.signed_difference,
                                               side=None, support=support, source="asym_x", algorithm="1.0.0",
                                               direction=_direction(result.signed_difference)))
        for request in sorted(set(trend_requests), key=lambda r: (r.name, r.side or "")):
            result = fatigue_sense.analyze(item, request, verified_side_ids=verified_side_ids)
            if result.reason or result.signed_change is None:
                note("within_session", "insufficient", result.reason or "change_unavailable")
                continue
            definition = cross_motion.FEATURES[request.name]
            metric = _metric(item, request.name, definition.unit, "early_late_windows",
                             definition.semantics, phase=definition.phase, version=result.series.version)
            evidence["within_session"].append(_row(
                item, metric, key=f"{request.name}:{request.side}", kind="trend", value=result.signed_change,
                side=request.side, support=(result.series.points[0].timestamp_ms, result.series.points[-1].timestamp_ms),
                source="fatigue_sense", direction=result.direction, algorithm=result.series.version,
            ))
        for selection, index in sorted(set(coordination), key=repr):
            result = chain_x.coordinate(item, selection, index)
            if result.reason or result.onset_lag_ms is None:
                note("coordination", "insufficient", result.reason or "onset_lag_unavailable")
                continue
            metric = _metric(item, f"{selection.first}_{selection.second}_onset_lag", "milliseconds",
                             "projected_joint_coordination", "Second channel onset minus first channel onset",
                             phase=f"{selection.start}:{selection.end}")
            evidence["coordination"].append(_row(
                item, metric, key=f"{index}:{selection}", kind="derived", value=result.onset_lag_ms,
                side=selection.side, support=(result.original_samples[0][0], result.original_samples[-1][0]),
                source="chain_x", algorithm="1.0.0",
            ))
        for forecast in forecasts:
            rows, reasons = _forecast_rows(item, forecast, accepted_refs, as_of=as_of, max_age=max_age)
            for row in rows:
                evidence["forecast" if row.kind == "forecast" else "current"].append(row)
            for reason in reasons:
                note("forecast", "insufficient", reason)
    slots = defaultdict(list)
    for row in evidence["current"]:
        if row.source in ("unified", "phase_x") and row.comparison_key:
            slots[row.metric, row.side, row.captured_at, row.support_ms, row.comparison_key,
                  row.reference_aspect, row.algorithm_version, row.model_version].append(row)
    for rows in slots.values():
        if len({row.value for row in rows}) > 1:
            note("current", "conflicting", "different_values_in_same_measurement_context",
                 ids=tuple(row.evidence_id for row in rows))

    if not any(row.kind == "reference" for row in evidence["current"]):
        note("current", "insufficient", "eligible_personal_reference_missing")
    if not bilateral_metrics:
        note("bilateral", "insufficient", "matched_anatomical_bilateral_request_missing")
    note("exposure", "insufficient", "complete_exposure_records_unavailable")
    if not forecasts:
        note("forecast", "insufficient", "forecast_missing")

    # Preserve numerical contradictions only for the same semantic slot.
    # Different phases, sides, references and measurement definitions remain distinct.
    for dimension, rows in evidence.items():
        by_id = defaultdict(set)
        for row in rows:
            by_id[row.evidence_id].add(row)
        evidence[dimension] = [row for key, values in sorted(by_id.items()) if len(values) == 1 for row in values]
        for key, values in by_id.items():
            if len(values) > 1:
                note(dimension, "conflicting", "contradictory_derived_identity", ids=(key,))
    for observed in evidence["current"]:
        if observed.source != "precog_reference" or observed.direction not in ("higher", "lower"):
            continue
        for predicted in evidence["forecast"]:
            if (observed.metric, observed.side, observed.reference, observed.support_ms) == (
                predicted.metric, predicted.side, predicted.reference, predicted.support_ms,
            ) and predicted.direction in ("higher", "lower") and predicted.direction != observed.direction:
                ids = (observed.evidence_id, predicted.evidence_id)
                for dimension in ("current", "forecast"):
                    note(dimension, "conflicting", "opposite_reference_directions", ids=ids)

    cross = None
    if cross_requests:
        eligible = [item for item in valid]
        if history is not None and history.subject_id == target.subject_id and target in valid:
            known = {item.observation_id: item for item in candidates}
            attempts = {item.evidence.capture.attempt_id for item in candidates}
            for item in history.observations:
                if item.observation_id in known or item.evidence.capture.attempt_id in attempts:
                    if known.get(item.observation_id) != item:
                        note("current", "conflicting", "history_identity_collision", item)
                elif not _observation_reason(item, target, as_of, max_age):
                    eligible.append(item)
        elif history is not None and history.subject_id != target.subject_id:
            note("current", "incompatible", "history_subject_mismatch")
        requests = tuple(sorted(set(cross_requests), key=lambda row: (row.name, row.side or "")))
        names = Counter(name for name, _ in cross_baselines)
        references = {}
        for name, baseline in cross_baselines:
            matching = [item for item in eligible if name in cross_motion.FEATURES
                        and item.evidence.capture.protocol == cross_motion.FEATURES[name].protocol]
            if (names[name] == 1 and matching
                    and all(_baseline_reason(baseline, item, as_of) is None for item in matching)):
                references[name] = baseline
        cross = cross_motion.summarize(eligible, requests, baselines=references,
                                       verified_side_ids=verified_side_ids)
    restrictions = safety.restrictions(capture.safety_revision)
    if evidence["current"] and (safety.worsening_pain or safety.persistent_pain):
        note("current", "partial", "reported_pain_remains_authoritative")
    roots = {oid for rows in evidence.values() for row in rows for oid in row.observation_ids}
    if cross:
        roots.update(feature.series.observation_id for feature in cross.features if feature.series.points)
    return Profile(
        target.subject_id, target.session_id, capture.movement, capture.protocol,
        tuple(_group(name, evidence[name], notices[name]) for name, _ in RESEARCH_WEIGHTS),
        tuple(sorted(roots)),
        cross, restrictions, capture_binding=capture,
    )
