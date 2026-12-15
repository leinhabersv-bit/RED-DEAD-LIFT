"""Private synthetic wearable and descriptive recovery review."""

from collections import Counter, defaultdict
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from threading import Lock
from typing import Annotated, Literal
from uuid import UUID

from pydantic import AwareDatetime, Field

from ..integrations.conversations import preserve_safety
from ..personalization.data_access import UserDataAccess
from ..personalization.schemas import Movement, Schema, ShortText
from ..personalization.safe_gate import make_decision
from ..personalization.screening import AdaptiveScreening
from ..personalization.screening_schemas import SafetyDecision, SafetyIntake
from .analysis import compare, pain_trends, summarize_practice
from .schemas import Comparison, PainTrends, PracticeSummary

type Metric = Literal["heart_rate", "resting_heart_rate", "hrv_rmssd", "sleep", "steps"]
type Source = Literal["synthetic_device", "synthetic_manual"]


@dataclass(frozen=True, slots=True)
class MetricRule:
    unit: str
    minimum: int
    maximum: int
    window: timedelta
    freshness: timedelta


# Engineering fixture bounds and freshness, with no clinical interpretation.
METRICS = {
    "heart_rate": MetricRule("bpm", 1, 350, timedelta(minutes=5), timedelta(hours=1)),
    "resting_heart_rate": MetricRule("bpm", 1, 350, timedelta(hours=1), timedelta(days=1)),
    "hrv_rmssd": MetricRule("milliseconds", 1, 2000, timedelta(minutes=30), timedelta(days=1)),
    "sleep": MetricRule("seconds", 0, 86400, timedelta(days=1), timedelta(days=2)),
    "steps": MetricRule("count", 0, 200000, timedelta(days=1), timedelta(days=2)),
}


class Sample(Schema):
    id: UUID
    owner_id: UUID
    source: Source
    device: ShortText
    metric: Metric
    unit: ShortText
    definition: ShortText
    start: AwareDatetime
    end: AwareDatetime
    value: Annotated[float, Field(strict=True, allow_inf_nan=False)]
    quality: Literal["accepted", "unavailable"] = "accepted"
    data_mode: Literal["synthetic"] = "synthetic"


class Workout(Schema):
    id: UUID
    owner_id: UUID
    source: Source
    device: ShortText
    movement: Movement
    start: AwareDatetime
    end: AwareDatetime
    complete: bool
    data_mode: Literal["synthetic"] = "synthetic"


@dataclass(frozen=True, slots=True)
class WearableSnapshot:
    owner_id: UUID
    revision: int
    samples: tuple[Sample, ...]
    workouts: tuple[Workout, ...]


class SyntheticWearables:
    """Fixture-only source with a separate owner-bound consent revision."""

    def __init__(self):
        self._lock = Lock()
        self._records: dict[UUID, WearableSnapshot] = {}
        self._revision = 0

    def grant(self, owner_id: UUID, samples: tuple[Sample, ...] = (), workouts: tuple[Workout, ...] = ()) -> None:
        if len(samples) + len(workouts) > 256:
            raise ValueError("Synthetic fixture capacity exceeded.")
        with self._lock:
            self._revision += 1
            self._records[owner_id] = WearableSnapshot(owner_id, self._revision, tuple(samples), tuple(workouts))

    def withdraw(self, owner_id: UUID) -> None:
        with self._lock:
            self._records.pop(owner_id, None)

    def read(self, owner_id: UUID) -> WearableSnapshot | None:
        with self._lock:
            return self._records.get(owner_id)


@dataclass(frozen=True, slots=True)
class Workload:
    recent_count: int
    recent_seconds: float | None
    prior_count: int
    prior_seconds: float | None
    recorded_gaps_seconds: tuple[float, ...]
    recent_exposure_seconds: tuple[tuple[Movement, float], ...]


@dataclass(frozen=True, slots=True)
class WearableReview:
    revision: int
    current: tuple[Sample, ...]
    missing: tuple[str, ...]
    rejected: tuple[tuple[str, int], ...]
    workload: Workload
    personal_reference: Literal["unavailable"] = "unavailable"
    calibrated_confidence: None = None
    practice_authorized: Literal[False] = False


def _unique[T: (Sample, Workout)](rows: tuple[T, ...], owner: UUID, rejected: Counter[str]):
    by_id: dict[UUID, set[T]] = defaultdict(set)
    for row in rows:
        if row.owner_id == owner:
            by_id[row.id].add(row)
        else:
            rejected["foreign_owner"] += 1
    for versions in by_id.values():
        if len(versions) == 1:
            yield next(iter(versions))
        else:
            rejected["conflicting_id"] += 1


def _workload(rows: tuple[Workout, ...], owner: UUID, now: datetime, rejected: Counter[str]) -> Workload:
    lower, divider = now - timedelta(days=14), now - timedelta(days=7)
    candidates = []
    for row in _unique(rows, owner, rejected):
        if not row.start < row.end <= now or row.end - row.start > timedelta(days=1):
            rejected["invalid_workout_window"] += 1
        elif row.end > lower:
            candidates.append(row)
    candidates.sort(key=lambda row: (row.start, row.end, row.id))
    # An owner-matched conflicting recording still makes its time interval
    # ambiguous for any other workout.
    overlap_windows = set(
        row for row in rows if row.owner_id == owner and row.start < row.end <= now
        and row.end - row.start <= timedelta(days=1) and row.end > lower
    )
    verified = []
    for row in candidates:
        if any(other != row and other.start < row.end and row.start < other.end for other in overlap_windows):
            rejected["overlapping_workout"] += 1
        elif not row.complete or row.start < lower or row.start < divider < row.end:
            rejected["incomplete_workout_window"] += 1
        elif row.source != "synthetic_device":
            rejected["reported_workout_not_verified"] += 1
        else:
            verified.append(row)
    recent = [row for row in verified if row.start >= divider]
    prior = [row for row in verified if row.end <= divider]

    def seconds(items):
        return sum((row.end - row.start).total_seconds() for row in items) if items else None

    exposures = defaultdict(float)
    for row in recent:
        exposures[row.movement] += (row.end - row.start).total_seconds()
    gaps = tuple((right.start - left.end).total_seconds() for left, right in zip(verified, verified[1:]))
    return Workload(len(recent), seconds(recent), len(prior), seconds(prior), gaps, tuple(sorted(exposures.items())))


def review_wearables(source: SyntheticWearables, owner: UUID, now: datetime) -> WearableReview | None:
    if now.utcoffset() is None:
        raise ValueError("A timezone-aware review time is required.")
    snapshot = source.read(owner)
    if snapshot is None or snapshot.owner_id != owner:
        return None
    rejected: Counter[str] = Counter()
    eligible = defaultdict(list)
    for row in _unique(snapshot.samples, owner, rejected):
        rule = METRICS[row.metric]
        if row.unit != rule.unit or row.definition != f"{row.source}.{row.metric}.v1":
            rejected["unsupported_definition_or_unit"] += 1
        elif not row.start <= row.end <= now or row.end - row.start > rule.window:
            rejected["invalid_sample_window"] += 1
        elif row.quality != "accepted" or not rule.minimum <= row.value <= rule.maximum or (
            row.metric == "steps" and not row.value.is_integer()
        ):
            rejected["unusable_measurement"] += 1
        elif now - row.end > rule.freshness:
            rejected["stale"] += 1
        else:
            eligible[row.metric].append(row)

    current = []
    for rows in eligible.values():
        newest = max(row.end for row in rows)
        latest = [row for row in rows if row.end == newest]
        if len({(row.value, row.source, row.device, row.start) for row in latest}) != 1:
            rejected["conflicting_measurement"] += len(latest)
        else:
            current.append(min(latest, key=lambda row: row.id))

    workload = _workload(snapshot.workouts, owner, now, rejected)
    result = WearableReview(snapshot.revision, tuple(sorted(current, key=lambda row: row.metric)),
                            tuple(sorted(METRICS.keys() - {row.metric for row in current})),
                            tuple(sorted(rejected.items())), workload)
    return result if source.read(owner) == snapshot else None


@dataclass(frozen=True, slots=True)
class RecoveryReview:
    safety: SafetyDecision
    symptoms: PainTrends
    comparison: Comparison
    participation: PracticeSummary
    adherence: PracticeSummary
    wearables: WearableReview | None
    practice_authorized: Literal[False] = False


def review_recovery(access: UserDataAccess, screening: AdaptiveScreening, intake: SafetyIntake, movement: Movement,
                    baseline: UUID, reassessment: UUID, wearables: SyntheticWearables | None = None) -> RecoveryReview:
    """Review descriptive context under current screening without granting practice authority."""
    if screening.repository is not access.repository:
        raise ValueError("Screening and recovery must share the authenticated repository.")
    now = datetime.now(UTC)
    owner, repository = access.user_id, access.repository
    assessments = {row.session_id: row for row in repository.list_assessments(owner)}
    comparison = compare(assessments.get(baseline), assessments.get(reassessment), movement,
                         screening.trend_rules.minimum_confidence, baseline_id=baseline, reassessment_id=reassessment)
    since = now - timedelta(days=screening.trend_rules.pain_lookback_days)
    symptoms = pain_trends(repository.screening_history(owner, since).recent_pain, now, screening.trend_rules)
    logs = repository.list_practice(owner)
    adherence = repository.list_plan_practice(owner) if any(row.plan_id is not None for row in logs) else ()
    safety = screening.check(owner, intake)
    anchor = assessments.get(reassessment) or assessments.get(baseline)
    if anchor is not None:
        prior = make_decision(
            anchor.safety_status, anchor.safety_reason_codes or ("assessment_restriction",), None,
            restrictions={item: {"assessment_restriction"} for item in Movement if item not in anchor.allowed_movements},
        )
        safety = preserve_safety(prior, safety)
    wearable = review_wearables(wearables, owner, datetime.now(UTC)) if wearables is not None else None
    return RecoveryReview(safety, symptoms, comparison,
                          summarize_practice(tuple(row for row in logs if row.plan_id is None)),
                          summarize_practice(adherence), wearable)
