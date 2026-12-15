"""Synthetic acceptance for private Block E recovery and report boundaries."""

from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, datetime, timedelta
from threading import Event
from uuid import UUID, uuid4

import pytest

from app.longitudinal.offline_recovery import Sample, SyntheticWearables, Workout, review_recovery, review_wearables
from app.personalization.data_access import UserDataAccess, get_current_user_id
from app.personalization.repository import RepositoryUnavailableError
from app.personalization.schemas import Movement, PainRecord
from app.personalization.screening_schemas import SafetyIntake
from app.personalization.service import RecordNotFoundError
from app.reports import service as report_service
from app.reports.offline_report import OfflineReport
from conftest import seed_squat
from test_adaption_review_delivery import MemoryRepository
from test_assessment_authority import example, local_api, local_db, record_choice
from test_longitudinal import INTAKE, complete, context, pain_report
from test_p2_block_b import guidance_for
from test_reports import pdf_text

TIME = datetime(2026, 12, 15, 2, tzinfo=UTC)


def sample(owner, **changes):
    return Sample.model_validate({
        "id": uuid4(), "owner_id": owner, "source": "synthetic_device",
        "device": "fixture_watch", "metric": "heart_rate", "definition": "synthetic_device.heart_rate.v1",
        "unit": "bpm", "start": TIME-timedelta(minutes=5), "end": TIME-timedelta(minutes=4), "value": 84,
    } | changes)


@pytest.mark.parametrize(("changes", "reason"), [
    ({"unit": "hz"}, "unsupported_definition_or_unit"),
    ({"definition": "vendor-recovery-index"}, "unsupported_definition_or_unit"),
    ({"start": TIME + timedelta(minutes=1), "end": TIME + timedelta(minutes=2)}, "invalid_sample_window"),
    ({"start": TIME - timedelta(hours=2, minutes=1), "end": TIME - timedelta(hours=2)}, "stale"),
    ({"value": -1}, "unusable_measurement"),
    ({"quality": "unavailable"}, "unusable_measurement"),
    ({"owner_id": uuid4()}, "foreign_owner"),
])
def test_rejects_invalid_or_foreign_wearable_observation(changes, reason):
    owner = uuid4()
    store = SyntheticWearables()
    store.grant(owner, (sample(owner, **changes),))
    result = review_wearables(store, owner, TIME)
    assert not result.current and "heart_rate" in result.missing
    assert dict(result.rejected) == {reason: 1}


@pytest.mark.parametrize(("metric", "unit", "value"), [
    ("resting_heart_rate", "bpm", 60), ("hrv_rmssd", "milliseconds", 42),
    ("sleep", "seconds", 25200), ("steps", "count", 3920),
])
def test_supported_source_specific_metrics_preserve_observation(metric, unit, value):
    owner = uuid4()
    source = SyntheticWearables()
    row = sample(owner, metric=metric, unit=unit, value=value, definition=f"synthetic_device.{metric}.v1")
    source.grant(owner, (row,))
    review = review_wearables(source, owner, TIME)
    assert review.current == (row,)
    assert review.personal_reference == "unavailable" and not review.practice_authorized
    assert review.calibrated_confidence is None


def test_separate_grant_conflicts_duplicates_and_withdrawal():
    owner = uuid4()
    foreign = uuid4()
    store = SyntheticWearables()
    row = sample(owner)
    assert review_wearables(store, owner, TIME) is None
    store.grant(owner, (row, row))
    assert review_wearables(store, foreign, TIME) is None
    assert review_wearables(store, owner, TIME).current == (row,)
    store.grant(owner, (row, row.model_copy(update={"value": 90.0})))
    assert dict(review_wearables(store, owner, TIME).rejected) == {"conflicting_id": 1}
    store.grant(owner, (row, sample(owner, value=90)))
    assert dict(review_wearables(store, owner, TIME).rejected) == {"conflicting_measurement": 2}
    store.withdraw(owner)
    assert review_wearables(store, owner, TIME) is None


def test_workload_excludes_overlaps_incomplete_and_manual_duration():
    owner = uuid4()
    store = SyntheticWearables()

    def workout(end_days, **changes):
        end = TIME - timedelta(days=end_days)
        return Workout.model_validate({
            "id": uuid4(), "owner_id": owner, "source": "synthetic_device", "device": "watch",
            "movement": Movement.RUNNING, "start": end-timedelta(minutes=30), "end": end, "complete": True,
        } | changes)

    valid = workout(2)
    recent_conflict = workout(3)
    prior = workout(8)
    store.grant(owner, workouts=(
        valid, valid, prior, recent_conflict, workout(3, device="other"),
        workout(4, complete=False), workout(5, source="synthetic_manual"),
    ))
    result = review_wearables(store, owner, TIME)
    assert (result.workload.recent_count, result.workload.recent_seconds) == (1, 1800)
    assert (result.workload.prior_count, result.workload.prior_seconds) == (1, 1800)
    assert result.workload.recent_exposure_seconds == ((Movement.RUNNING, 1800),)
    assert dict(result.rejected)["overlapping_workout"] == 2
    assert dict(result.rejected)["reported_workout_not_verified"] == 1


@pytest.fixture
def completed(context):
    _, client, repository, now = context
    owner = get_current_user_id()
    analysis = {"status": "ok", "confidence": .95, "findings": [
        {"code": "bilateral_asymmetry", "confidence": .95},
    ]}
    baseline = seed_squat(client, analysis, INTAKE, score=65, measured_at=now-timedelta(seconds=15))
    first = complete(client, baseline)
    attempt = uuid4()
    second = seed_squat(client, analysis, INTAKE, score=88, attempt_id=attempt, measured_at=now)
    last = complete(client, second)
    from app.personalization.recommendation_schemas import GuidanceRequest
    reference = GuidanceRequest.model_validate(second).assessment_reference()
    proxy = MemoryRepository(repository, repository.get_assessment_evidence(owner, reference))
    access = UserDataAccess(owner, proxy)
    return access, guidance_for(proxy), reference, attempt, first["assessment"]["session_id"], last["report_id"]


@pytest.mark.parametrize(("intensities", "expected"), [((3, 2, 1), "persistent"), ((1, 1, 3), "worsening")])
def test_camera_only_daily_guard_preserves_history_but_withholds_practice(completed, intensities, expected):
    access, guidance, reference, _, baseline, _ = completed
    for days, value in zip((12, 7, 2), intensities, strict=True):
        access.repository.add_pain(access.user_id, PainRecord(
            id=uuid4(), recorded_at=datetime.now(UTC)-timedelta(days=days), **pain_report("knee", "left", value),
        ))
    review = review_recovery(access, guidance.screening, SafetyIntake.model_validate(INTAKE),
                             Movement.SQUAT, UUID(baseline), reference.session_id)
    assert review.comparison.score_difference == 23
    assert review.wearables is None and not review.practice_authorized
    assert review.symptoms.trends[0].status == expected
    assert review.safety.status == "consult" or Movement.SQUAT not in review.safety.allowed_movements


def export_case(completed):
    access, guidance, reference, attempt, baseline, report_id = completed
    service = OfflineReport(guidance.screening.safe_gate, guidance.screening.trend_rules)
    return access, service, UUID(report_id), {
        "guidance": guidance, "assessment_ref": reference, "attempt_id": attempt, "baseline_session_id": UUID(baseline),
    }


def test_report_separates_historical_and_current_sections(completed):
    access, service, report_id, inputs = export_case(completed)
    source = SyntheticWearables()
    now = datetime.now(UTC)
    source.grant(access.user_id, (sample(access.user_id, start=now-timedelta(minutes=2), end=now),))
    content = pdf_text(service.generate_offline(access, report_id, wearable_source=source, **inputs))
    assert "Assessment-time screening" in content and "Offline review context" in content
    assert "Synthetic heart rate (synthetic_device): 84 bpm" in content
    assert "Currently eligible for continued review" in content
    with pytest.raises(RecordNotFoundError):
        service.generate_offline(UserDataAccess(uuid4(), access.repository), report_id)


@pytest.mark.parametrize("change", ["wearable_withdrawal", "stop", "consent", "revision", "new_symptoms", "owner_access"])
def test_render_time_revocation_discards_bytes_or_optional_content(completed, monkeypatch, change):
    access, service, report_id, inputs = export_case(completed)
    source = SyntheticWearables()
    now = datetime.now(UTC)
    source.grant(access.user_id, (sample(access.user_id, start=now-timedelta(minutes=2), end=now),))
    render = report_service.render_pdf
    seen = []

    def change_after_render(data):
        document = render(data)
        seen.append(data.offline_context)
        if len(seen) == 1:
            if change == "wearable_withdrawal":
                source.withdraw(access.user_id)
            elif change == "stop":
                row = access.repository.row
                access.repository.row = row.model_copy(update={"authorization": row.authorization.model_copy(
                    update={"state": "stopped"},
                )})
            elif change == "consent":
                access.repository.snapshot = access.repository.snapshot.model_copy(update={"consent_event_id": None})
            elif change == "revision":
                access.repository.snapshot = access.repository.snapshot.model_copy(update={"safety_revision": 99})
                # The existing expectation models a coherent owner revision advance.
                access.repository.row = access.repository.row.model_copy(update={"current_revision": 99})
            elif change == "new_symptoms":
                for days, value in zip((12, 7, 2), (1, 1, 3), strict=True):
                    access.repository.add_pain(access.user_id, PainRecord(
                        id=uuid4(), recorded_at=datetime.now(UTC)-timedelta(days=days),
                        **pain_report("knee", "left", value),
                    ))
            else:
                def unavailable(*args, **kwargs):
                    raise RepositoryUnavailableError
                monkeypatch.setattr(access.repository, "get_report_assessment", unavailable)
        return document

    monkeypatch.setattr(report_service, "render_pdf", change_after_render)
    if change == "owner_access":
        with pytest.raises(RepositoryUnavailableError):
            service.generate_offline(access, report_id, wearable_source=source, **inputs)
        return
    document = service.generate_offline(access, report_id, wearable_source=source, **inputs)
    assert len(seen) == 2 and seen[0] and not seen[1]
    text = pdf_text(document)
    assert "Assessment-time screening" in text
    assert "Offline review context" not in text


def test_assessment_consent_in_postgres_does_not_grant_wearable_processing(local_db, local_api, example):
    _, _, owner, other = local_db
    client, repository = local_api
    assert record_choice(client, example["consent_request"]).status_code == 204
    assert repository.get_issuance_snapshot(owner).consent_event_id is not None
    source = SyntheticWearables()
    source.grant(other, (sample(other),))
    assert review_wearables(source, owner, TIME) is None
    source.grant(owner, (sample(owner),))
    assert review_wearables(source, owner, TIME).current
    source.withdraw(owner)
    assert review_wearables(source, owner, TIME) is None
    assert repository.get_issuance_snapshot(owner).consent_event_id is not None


def test_foreign_baseline_does_not_create_comparison(completed):
    access, guidance, reference, _, _, _ = completed
    review = review_recovery(access, guidance.screening, SafetyIntake.model_validate(INTAKE),
                             Movement.SQUAT, uuid4(), reference.session_id)
    assert review.comparison.status == "insufficient_data"
    assert review.comparison.score_difference is None and review.wearables is None


@pytest.mark.parametrize(("phase", "change"), [
    ("after_initial", "unavailable"),
    ("after_initial", "missing"),
    ("after_initial", "malformed"),
    ("after_initial", "malformed_evidence"),
    ("after_initial", "revision_between_reads"),
    ("during_regeneration", "safety_revision"),
    ("during_regeneration", "consent_revision"),
    ("during_regeneration", "repeated_withdrawal"),
    ("during_regeneration", "stop"),
    ("during_regeneration", "expiry"),
    ("during_regeneration", "symptoms"),
    ("during_regeneration", "foreign_evidence"),
    ("during_regeneration", "missing_report"),
    ("during_regeneration", "unavailable"),
    ("during_regeneration", "missing"),
    ("during_regeneration", "malformed"),
])
def test_regeneration_fails_closed_if_authority_changes_or_cannot_be_read(
    completed, monkeypatch, caplog, recwarn, phase, change,
):
    from app.reports import offline_report
    from app.reports.service import ReportGenerationError

    access, service, report_id, inputs = export_case(completed)
    repository = access.repository
    initial_snapshot = repository.snapshot
    renders = []
    private_marker = "Synthetic private report marker"

    def mutate():
        row = repository.row
        if change == "unavailable":
            repository.snapshot = RepositoryUnavailableError(private_marker)
        elif change == "missing":
            repository.snapshot = None
        elif change == "malformed":
            repository.snapshot = initial_snapshot.model_copy(update={"safety_revision": private_marker})
        elif change == "malformed_evidence":
            repository.row = {"authorization": private_marker}
        elif change == "revision_between_reads":
            original = repository.get_assessment_evidence

            def next_revision(*args, **kwargs):
                repository.snapshot = repository.snapshot.model_copy(update={"safety_revision": repository.snapshot.safety_revision + 1})
                return original(*args, **kwargs)

            monkeypatch.setattr(repository, "get_assessment_evidence", next_revision)
        elif change == "safety_revision":
            repository.snapshot = repository.snapshot.model_copy(update={"safety_revision": 88})
        elif change == "consent_revision":
            repository.snapshot = repository.snapshot.model_copy(update={"consent_event_id": 33})
        elif change == "repeated_withdrawal":
            # The first render changes a grant. The second withdraws the replacement grant.
            repository.snapshot = repository.snapshot.model_copy(update={"consent_event_id": None})
        elif change == "stop":
            repository.row = row.model_copy(update={
                "authorization": row.authorization.model_copy(update={"state": "stopped"}),
            })
        elif change == "expiry":
            class AfterExpiry(datetime):
                @classmethod
                def now(cls, tz=None):
                    return row.authorization.expires_at + timedelta(seconds=1)
            monkeypatch.setattr(offline_report, "datetime", AfterExpiry)
        elif change == "symptoms":
            for days, intensity in zip((12, 7, 2), (1, 1, 3), strict=True):
                repository.add_pain(access.user_id, PainRecord(
                    id=uuid4(), recorded_at=datetime.now(UTC)-timedelta(days=days),
                    **pain_report("knee", "left", intensity),
                ))
        elif change == "foreign_evidence":
            repository.row = row.model_copy(update={
                "authorization": row.authorization.model_copy(update={"user_id": uuid4()}),
            })
        elif change == "missing_report":
            monkeypatch.setattr(repository, "get_report_assessment", lambda *_a, **_k: None)

    def render(data):
        renders.append(data.offline_context)
        if len(renders) == 1:
            repository.snapshot = initial_snapshot.model_copy(update={
                "consent_event_id": 22 if change == "repeated_withdrawal" else None,
            })
            if phase == "after_initial":
                mutate()
        elif len(renders) == 2:
            mutate()
        return b"%PDF-partial synthetic marker"

    monkeypatch.setattr(report_service, "render_pdf", render)
    expected = RecordNotFoundError if change == "missing_report" else ReportGenerationError
    with pytest.raises(expected) as error:
        service.generate_offline(access, report_id, **inputs)
    assert len(renders) == (1 if phase == "after_initial" else 2)
    assert renders[0] and (len(renders) == 1 or not renders[1])
    assert all(private_marker not in str(item.message) for item in recwarn)
    assert private_marker not in str(error.value) + caplog.text
    assert "%PDF-partial" not in str(error.value) + caplog.text


def test_initial_historical_only_render_revalidates_authority(completed, monkeypatch):
    from app.reports.service import ReportGenerationError

    access, service, report_id, inputs = export_case(completed)
    repository = access.repository
    repository.snapshot = repository.snapshot.model_copy(update={"consent_event_id": None})
    renders = []

    def render(data):
        renders.append(data.offline_context)
        repository.snapshot = repository.snapshot.model_copy(update={"safety_revision": 44})
        return b"%PDF-withheld"

    monkeypatch.setattr(report_service, "render_pdf", render)
    with pytest.raises(ReportGenerationError):
        service.generate_offline(access, report_id, **inputs)
    assert renders == [()]


@pytest.mark.parametrize("offset", [-1, 1], ids=["issuance_older", "issuance_newer"])
@pytest.mark.parametrize(("phase", "expected_renders"), [
    ("before_initial", 0), ("after_initial", 1),
    ("before_regeneration", 1), ("after_regeneration", 2),
])
def test_inconsistent_current_revisions_withhold_all_bytes(completed, monkeypatch, caplog, offset, phase, expected_renders):
    from app.reports.service import ReportGenerationError

    access, service, report_id, options = export_case(completed)
    repository = access.repository
    renders = []

    def mismatch():
        revision = repository.snapshot.safety_revision + 10
        repository.snapshot = repository.snapshot.model_copy(update={"safety_revision": revision + offset})
        repository.row = repository.row.model_copy(update={"current_revision": revision})

    def render(data):
        renders.append(data.offline_context)
        if len(renders) == 1:
            if phase == "after_initial":
                mismatch()
            else:
                repository.snapshot = repository.snapshot.model_copy(update={"consent_event_id": None})
        elif len(renders) == 2:
            mismatch()
        return b"%PDF-synthetic-private-report-content"

    if phase == "before_initial":
        mismatch()
    elif phase == "before_regeneration":
        read = service._read_assessment_state
        post_render_reads = 0

        def change_before_fallback(*args):
            nonlocal post_render_reads
            if len(renders) == 1:
                post_render_reads += 1
                # Three reads validate the initial output before the next
                # owner-bound observation for regeneration.
                if post_render_reads == 4:
                    mismatch()
            return read(*args)

        monkeypatch.setattr(service, "_read_assessment_state", change_before_fallback)
    monkeypatch.setattr(report_service, "render_pdf", render)
    with pytest.raises(ReportGenerationError) as error:
        service.generate_offline(access, report_id, **options)
    assert len(renders) == expected_renders
    if expected_renders == 2:
        assert renders[0] and renders[1] == ()
    assert "synthetic-private-report-content" not in str(error.value) + caplog.text


def test_equal_newer_current_revisions_allow_owned_historical_only_pdf(completed):
    access, service, report_id, options = export_case(completed)
    repository = access.repository
    newer = repository.row.authorization.safety_revision + 1
    repository.snapshot = repository.snapshot.model_copy(update={"safety_revision": newer})
    repository.row = repository.row.model_copy(update={"current_revision": newer})
    result = pdf_text(service.generate_offline(access, report_id, **options))
    assert str(report_id) in result and "Assessment-time screening" in result
    assert "Currently eligible for continued review" not in result


@pytest.mark.parametrize("fault", ["missing", "malformed", "timeout", "wrong_session"])
def test_invalid_evidence_observation_stops_before_render(completed, monkeypatch, caplog, fault):
    from app.reports.service import ReportGenerationError

    access, service, report_id, options = export_case(completed)
    repository = access.repository
    private_marker = "synthetic-private-invalid-authority"
    if fault == "missing":
        repository.row = repository.row.model_copy(update={"current_revision": None})
    elif fault == "malformed":
        repository.row = repository.row.model_copy(update={"current_revision": private_marker})
    elif fault == "timeout":
        repository.snapshot = TimeoutError(private_marker)
    else:
        repository.row = repository.row.model_copy(update={
            "authorization": repository.row.authorization.model_copy(update={"session_id": uuid4()}),
        })

    def unexpected(_data):
        pytest.fail("Invalid evidence reached PDF rendering.")

    monkeypatch.setattr(report_service, "render_pdf", unexpected)
    with pytest.raises(ReportGenerationError) as error:
        service.generate_offline(access, report_id, **options)
    assert private_marker not in str(error.value) + caplog.text


def test_concurrent_export_cannot_deliver_with_inconsistent_revision(completed, monkeypatch):
    from app.reports.service import ReportGenerationError

    access, service, report_id, options = export_case(completed)
    repository = access.repository
    started, resume = Event(), Event()
    real_render = report_service.render_pdf

    def render(data):
        if not started.is_set():
            started.set()
            assert resume.wait(5)
        return real_render(data)

    monkeypatch.setattr(report_service, "render_pdf", render)
    with ThreadPoolExecutor(max_workers=2) as pool:
        first = pool.submit(service.generate_offline, access, report_id, **options)
        try:
            assert started.wait(5)
            revision = repository.snapshot.safety_revision + 1
            repository.snapshot = repository.snapshot.model_copy(update={"safety_revision": revision})
            second = pool.submit(service.generate_offline, access, report_id, **options)
            with pytest.raises(ReportGenerationError):
                second.result(timeout=5)
        finally:
            resume.set()
        with pytest.raises(ReportGenerationError):
            first.result(timeout=5)
