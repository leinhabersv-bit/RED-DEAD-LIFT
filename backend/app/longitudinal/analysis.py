from collections import defaultdict
from datetime import UTC, date, datetime, timedelta
from statistics import mean
from typing import Annotated, Self
from uuid import UUID

from pydantic import Field, model_validator

from ..personalization.recommendation_schemas import Confidence
from ..personalization.schemas import BodyRegion, Movement, PainRecord, Schema, Side
from .schemas import (
    Assessment, AssessmentHistoryEntry, Comparison, JointMetricDelta, MovementObservation,
    MovementPoint, MovementTrend, PainPoint, PainTrend, PainTrends, PracticeLog, PracticeSummary,
)


class LongitudinalRules(Schema):
    minimum_confidence: Confidence = 0.7
    pain_lookback_days: Annotated[int, Field(ge=2, le=365)] = 30
    minimum_pain_days: Annotated[int, Field(ge=2, le=30)] = 3
    minimum_pain_span_days: Annotated[int, Field(ge=1, le=30)] = 2
    meaningful_intensity_change: Annotated[int, Field(ge=1, le=10)] = 2
    persistent_intensity: Annotated[int, Field(ge=1, le=10)] = 1
    persistent_span_days: Annotated[int, Field(ge=1, le=365)] = 7

    @model_validator(mode="after")
    def support_reporting_window(self) -> Self:
        if max(self.minimum_pain_days - 1, self.minimum_pain_span_days, self.persistent_span_days) > self.pain_lookback_days:
            raise ValueError("The configured pain trend rules need a longer reporting window.")
        return self


def find_observation(assessment: Assessment | None, movement: Movement) -> MovementObservation | None:
    return next((row for row in assessment.movements if row.movement == movement), None) if assessment else None


def compare(
    baseline: Assessment | None, reassessment: Assessment | None, movement: Movement,
    threshold: float, *, baseline_id: UUID | None = None, reassessment_id: UUID | None = None,
) -> Comparison:
    before, after = find_observation(baseline, movement), find_observation(reassessment, movement)
    confidence = None
    if before and after and before.confidence is not None and after.confidence is not None:
        confidence = min(before.confidence, after.confidence)
    result = Comparison(
        status="insufficient_data", movement=movement, confidence_threshold=threshold, confidence=confidence,
        baseline_session_id=baseline.session_id if baseline else baseline_id,
        reassessment_session_id=reassessment.session_id if reassessment else reassessment_id,
    )
    if baseline is None or reassessment is None:
        limitations = tuple(code for absent, code in (
            (baseline is None, "baseline_assessment_missing"),
            (reassessment is None, "reassessment_missing"),
        ) if absent)
        return result.model_copy(update={"limitations": limitations})
    if baseline.session_id == reassessment.session_id:
        return result.model_copy(update={"limitations": ("same_assessment",)})
    if before is None or after is None:
        return result.model_copy(update={"status": "incompatible", "limitations": ("movement_mismatch",)})
    before_at = before.measured_at or baseline.completed_at
    after_at = after.measured_at or reassessment.completed_at
    if before_at >= after_at:
        code = "reassessment_precedes_baseline" if before_at > after_at else "assessment_times_equal"
        return result.model_copy(update={"status": "incompatible", "limitations": (code,)})
    if "abstained" in (baseline.observation_status, reassessment.observation_status):
        code = "confidence_below_threshold" if confidence is not None and confidence < threshold else "measurement_abstained"
        return result.model_copy(update={"limitations": (code,)})
    if before.conditions is None or after.conditions is None:
        return result.model_copy(update={"limitations": ("measurement_conditions_missing",)})
    if before.conditions != after.conditions:
        fields = tuple(f"{field}_mismatch" for field in type(before.conditions).model_fields
                       if getattr(before.conditions, field) != getattr(after.conditions, field))
        return result.model_copy(update={"status": "incompatible", "limitations": fields})
    if confidence is None or confidence < threshold:
        code = "confidence_missing" if confidence is None else "confidence_below_threshold"
        return result.model_copy(update={"limitations": (code,)})

    limitations = []
    deltas = {}
    for field, output in (
        ("score", "score_difference"), ("asymmetry_percent", "asymmetry_change"),
        ("repetition_consistency_percent", "repetition_consistency_change"),
    ):
        first, last = getattr(before, field), getattr(after, field)
        if first is None or last is None:
            limitations.append(f"{field}_missing")
        else:
            deltas[output] = round(last - first, 4)

    previous = {(row.name, row.side): row for row in before.joint_metrics}
    current = {(row.name, row.side): row for row in after.joint_metrics}
    joint_deltas = []
    if not previous and not current:
        limitations.append("joint_metrics_missing")
    if previous.keys() != current.keys():
        limitations.append("joint_metrics_unpaired")
    for key in sorted(previous.keys() & current.keys()):
        first, last = previous[key], current[key]
        if last.side == Side.UNKNOWN:
            if "joint_metric_side_unknown" not in limitations:
                limitations.append("joint_metric_side_unknown")
        elif first.unit == last.unit:
            joint_deltas.append(JointMetricDelta(
                name=last.name, side=last.side, unit=last.unit, baseline=first.value,
                reassessment=last.value, difference=round(last.value - first.value, 4),
            ))
        elif "joint_metric_unit_mismatch" not in limitations:
            limitations.append("joint_metric_unit_mismatch")

    status = "insufficient_data"
    if deltas or joint_deltas:
        status = "partial" if limitations else "comparable"
    return result.model_copy(update={
        **deltas, "status": status, "limitations": tuple(limitations), "joint_metric_differences": tuple(joint_deltas),
    })


def movement_history(
    assessments: tuple[Assessment, ...], threshold: float,
) -> tuple[tuple[AssessmentHistoryEntry, ...], tuple[MovementTrend, ...]]:
    observations: dict[Movement, list[tuple[Assessment, MovementObservation]]] = defaultdict(list)
    comparisons: dict[UUID, list[Comparison]] = defaultdict(list)
    for assessment in assessments:
        for observation in assessment.movements:
            observations[observation.movement].append((assessment, observation))

    trends = []
    for movement, series in sorted(observations.items()):
        baseline = None
        points = []
        for assessment, observation in sorted(
            series, key=lambda pair: (pair[1].measured_at or pair[0].completed_at, pair[0].session_id),
        ):
            comparison = compare(baseline, assessment, movement, threshold)
            comparisons[assessment.session_id].append(comparison)
            is_baseline = (
                baseline is None and assessment.observation_status != "abstained" and observation.conditions is not None
                and observation.confidence is not None and observation.confidence >= threshold
                and (any(value is not None for value in (
                    observation.score, observation.asymmetry_percent, observation.repetition_consistency_percent,
                )) or any(metric.side != Side.UNKNOWN for metric in observation.joint_metrics))
            )
            if is_baseline:
                baseline = assessment
            points.append(MovementPoint(
                session_id=assessment.session_id, completed_at=assessment.completed_at,
                measured_at=observation.measured_at,
                score=observation.score, confidence=observation.confidence,
                comparable_score=observation.score if is_baseline or comparison.score_difference is not None else None,
                comparison_status="baseline" if is_baseline else comparison.status,
            ))
        trends.append(MovementTrend(
            movement=movement, baseline_session_id=baseline.session_id if baseline else None,
            points=tuple(points), session_count=len(points),
            latest_comparison=compare(baseline, None, movement, threshold)
            if points[-1].comparison_status == "baseline" else comparison,
        ))
    entries = tuple(AssessmentHistoryEntry(assessment=row, comparisons=tuple(comparisons[row.session_id]))
                    for row in sorted(assessments, key=lambda row: (row.completed_at, row.session_id)))
    return entries, tuple(trends)


def pain_trends(records: tuple[PainRecord, ...], now: datetime, rules: LongitudinalRules) -> PainTrends:
    since = now - timedelta(days=rules.pain_lookback_days)
    groups: dict[tuple[BodyRegion, Side], dict[date, PainRecord]] = defaultdict(dict)
    for record in records:
        if since <= record.recorded_at <= now:
            day = record.recorded_at.astimezone(UTC).date()
            days = groups[(record.region, record.side)]
            if day not in days or (record.recorded_at, record.intensity, record.id) > (
                days[day].recorded_at, days[day].intensity, days[day].id,
            ):
                days[day] = record

    trends = []
    for (region, side), days in sorted(groups.items()):
        dates = sorted(days)
        series = [days[day] for day in dates]
        span = (dates[-1] - dates[0]).days
        status = "insufficient_data"
        reason = "too_few_reporting_days" if len(series) < rules.minimum_pain_days else "reporting_span_too_short"
        change = None
        if len(series) >= rules.minimum_pain_days and span >= rules.minimum_pain_span_days:
            change = series[-1].intensity - series[0].intensity
            last_below_threshold = max(
                (index for index, row in enumerate(series) if row.intensity < rules.persistent_intensity), default=-1,
            )
            positive_days = dates[last_below_threshold + 1:]
            if change >= rules.meaningful_intensity_change:
                status, reason = "worsening", "intensity_increased"
            elif (len(positive_days) >= rules.minimum_pain_days
                  and (positive_days[-1] - positive_days[0]).days >= rules.persistent_span_days):
                status, reason = "persistent", "elevated_across_reporting_days"
            elif change <= -rules.meaningful_intensity_change:
                status, reason = "improving", "intensity_decreased"
            else:
                status, reason = "stable", "change_below_threshold"
        trends.append(PainTrend(
            region=region, side=side, status=status, reason_code=reason, span_days=span, change=change,
            points=tuple(PainPoint(record_id=row.id, recorded_at=row.recorded_at, intensity=row.intensity) for row in series),
        ))
    return PainTrends(
        status="available" if any(row.status != "insufficient_data" for row in trends) else "insufficient_data",
        ruleset="pain_prototype_v1", trends=tuple(trends),
    )


def summarize_practice(records: tuple[PracticeLog, ...]) -> PracticeSummary:
    by_id: dict[UUID, PracticeLog] = {}
    contradictory: set[UUID] = set()
    for row in records:
        original = by_id.setdefault(row.id, row)
        if original != row:
            contradictory.add(row.id)
    records = tuple(row for row in by_id.values() if row.id not in contradictory)
    count = len(records)
    completed = sum(row.completion_percent == 100 for row in records)
    return PracticeSummary(
        logged_sessions=count, completed_sessions=completed,
        mean_completion_percent=round(mean(row.completion_percent for row in records), 2) if count else None,
        completion_rate_percent=round(100 * completed / count, 2) if count else None,
        records=tuple(sorted(records, key=lambda row: (row.recorded_at, row.id))),
    )
