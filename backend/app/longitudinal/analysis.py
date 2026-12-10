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
    MovementPoint, MovementTrend, PainPoint, PainTrend, PainTrends, PracticeAdherence, PracticeLog,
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
    if baseline.completed_at > reassessment.completed_at:
        return result.model_copy(update={"status": "incompatible", "limitations": ("reassessment_precedes_baseline",)})
    if before is None or after is None:
        return result.model_copy(update={"status": "incompatible", "limitations": ("movement_mismatch",)})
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
    baselines: dict[Movement, Assessment] = {}
    points: dict[Movement, list[MovementPoint]] = defaultdict(list)
    latest: dict[Movement, Comparison] = {}
    entries = []
    for assessment in sorted(assessments, key=lambda row: (row.completed_at, row.session_id)):
        comparisons = []
        for observation in assessment.movements:
            movement = observation.movement
            baseline = baselines.get(movement)
            comparison = compare(baseline, assessment, movement, threshold)
            comparisons.append(comparison)
            latest[movement] = comparison
            is_baseline = (
                baseline is None and observation.conditions is not None
                and observation.confidence is not None and observation.confidence >= threshold
                and (observation.score is not None or observation.joint_metrics
                     or observation.asymmetry_percent is not None or observation.repetition_consistency_percent is not None)
            )
            if is_baseline:
                baselines[movement] = assessment
            points[movement].append(MovementPoint(
                session_id=assessment.session_id, completed_at=assessment.completed_at,
                score=observation.score, confidence=observation.confidence,
                comparable_score=observation.score if is_baseline or comparison.score_difference is not None else None,
                comparison_status="baseline" if is_baseline else comparison.status,
            ))
        entries.append(AssessmentHistoryEntry(assessment=assessment, comparisons=tuple(comparisons)))
    trends = tuple(MovementTrend(
        movement=movement, baseline_session_id=baselines[movement].session_id if movement in baselines else None,
        points=tuple(series), session_count=len(series), latest_comparison=latest[movement],
    ) for movement, series in sorted(points.items()))
    return tuple(entries), trends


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


def practice_adherence(records: tuple[PracticeLog, ...]) -> PracticeAdherence:
    count = len(records)
    completed = sum(row.completion_percent == 100 for row in records)
    return PracticeAdherence(
        logged_sessions=count, completed_sessions=completed,
        mean_completion_percent=round(mean(row.completion_percent for row in records), 2) if count else None,
        completion_rate_percent=round(100 * completed / count, 2) if count else None,
        records=tuple(sorted(records, key=lambda row: (row.recorded_at, row.id))),
    )
