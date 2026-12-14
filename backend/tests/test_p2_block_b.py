"""Synthetic P2 review fixtures with independently fixed expected decisions."""

from contextlib import contextmanager
from datetime import UTC, datetime, timedelta
from pathlib import Path
from uuid import UUID, uuid4

import httpx
import pytest
from pydantic import ValidationError

from app.longitudinal.analysis import LongitudinalRules, summarize_practice
from app.longitudinal.practice_review import review_practice_plan
from app.longitudinal.schemas import PracticeLog
from app.personalization.assessment_authority import CaptureReference
from app.personalization.data_access import get_current_user_id
from app.personalization.p1_evidence_review import (
    P1_REVISION, FrozenEvidence, ReviewAuthority, ReviewReference, ReviewSource, review_evidence,
)
from app.personalization.recommendation_schemas import GuidanceRequest, PracticeLibrary
from app.personalization.recommendations import MovementGuidance
from app.personalization.safe_gate import SafeGate, SafetyRules, make_decision
from app.personalization.schemas import Movement, PainRecord
from app.personalization.screening import AdaptiveScreening
from app.personalization.sport_dna import SportDNA
from app.personalization.squat_publication import publish_squat
from app.personalization.supabase_repository import SupabaseUserIntelligenceRepository
from conftest import seed_squat
from test_assessment_authority import capture_reference, example, local_api, local_db, record_choice
from test_trusted_squat import FIXTURE as TRUSTED_SQUAT
from test_longitudinal import INTAKE, complete, context, pain_report

DATE = datetime(2026, 1, 1, 12, tzinfo=UTC)
CASES = (
    ("squat", "side_unloaded_squat_v1", "projected_knee_angle_min", "degrees", "left", 100),
    ("lunge", "side_unloaded_lunge_v1", "lead_knee_min", "degrees", "right", 90),
    ("running", "side_running_v1", "stance_duration", "milliseconds", "left", 220),
    ("jump", "side_jump_v1", "flight_duration", "milliseconds", None, 320),
    ("deadlift", "side_unloaded_deadlift_v1", "hip_angle_min", "degrees", "right", 96),
)


def sample(case=CASES[0], *, kind="derived"):
    movement, protocol, metric, unit, side, value = case
    observations = (UUID(int=50),)
    row = FrozenEvidence(
        subject_id=UUID(int=1), session_id=UUID(int=2), attempt_id=UUID(int=3), safety_decision_id=UUID(int=4),
        safety_revision=2, consent_revision=3, movement=movement, protocol=protocol,
        data_mode="synthetic", view="side", producer_revision=P1_REVISION, evidence_id="fixture-evidence",
        definition_version="1.0.0", algorithm_version="fixture-v1", model_version="side-synthetic-v1",
        kind=kind, metric=metric if kind != "abstained" else None, unit=unit if kind != "abstained" else None,
        side=side if kind != "abstained" else None, value=value if kind != "abstained" else None,
        abstention_reason="unavailable" if kind == "abstained" else None, observation_ids=observations,
        captured_at=DATE-timedelta(seconds=2), available_at=DATE-timedelta(seconds=1),
    )
    authority = ReviewAuthority(
        **row.model_dump(include={
            "subject_id", "session_id", "attempt_id", "safety_decision_id", "safety_revision",
            "consent_revision", "movement", "protocol", "observation_ids",
        }),
        state="active", capture_started_at=DATE-timedelta(seconds=3), expires_at=DATE+timedelta(seconds=20),
        safety=make_decision("eligible", ("fixture",), None), reviewed_side=side,
        sources=(ReviewSource(
            evidence_id=row.evidence_id, kind=row.kind, algorithm_version=row.algorithm_version,
            model_version=row.model_version, observation_ids=observations,
        ),),
    )
    return row, authority


@pytest.mark.parametrize("case", CASES, ids=lambda row: row[0])
def test_five_movement_descriptive_only(case):
    row, authority = sample(case)
    result = review_evidence(row, authority, now=DATE)
    assert result.status == "descriptive_only" and result.descriptive_evidence == row
    assert result.reason == "calibrated_confidence_unavailable"
    assert row.confidence is None
    assert result.coaching_authorized is result.completion_authorized is result.practice_eligible is False
    assert result == review_evidence(row, authority, now=DATE)


@pytest.mark.parametrize(("changes", "reason"), [
    ({"subject_id": UUID(int=20)}, "subject_mismatch"),
    ({"session_id": UUID(int=20)}, "capture_reference_mismatch"),
    ({"attempt_id": UUID(int=20)}, "capture_reference_mismatch"),
    ({"protocol": "bodyweight_v1"}, "incompatible_movement_protocol"),
    ({"movement": Movement.LUNGE}, "incompatible_movement_protocol"),
    ({"unit": "percent"}, "unsupported_metric_or_unit"),
    ({"side": "right"}, "anatomical_side_mismatch"),
    ({"definition_version": "2.0"}, "unsupported_definition_version"),
    ({"model_version": "unknown-v2"}, "source_metadata_mismatch"),
    ({"kind": "forecast"}, "source_metadata_mismatch"),
    ({"observation_ids": (UUID(int=21),)}, "source_ancestry_mismatch"),
    ({"available_at": DATE+timedelta(seconds=1)}, "invalid_evidence_time"),
])
def test_incompatible_descriptive_source(changes, reason):
    row, authority = sample()
    result = review_evidence(row.model_copy(update=changes), authority, now=DATE)
    assert (result.status, result.reason, result.descriptive_evidence) == ("withheld", reason, None)


@pytest.mark.parametrize(("changes", "reason"), [
    ({"consent_revision": None}, "consent_unavailable_or_changed"),
    ({"consent_revision": 4}, "consent_unavailable_or_changed"),
    ({"safety_revision": 3}, "safety_revision_changed"),
    ({"state": "stopped"}, "capture_inactive_or_expired"),
    ({"state": "revoked"}, "capture_inactive_or_expired"),
    ({"expires_at": DATE}, "capture_inactive_or_expired"),
    ({"safety": make_decision("urgent", ("urgent_fixture",), "Synthetic urgent hold.")}, "safety_hold"),
    ({"safety": make_decision("consult", ("persistent_fixture",), "Synthetic consultation hold.")}, "safety_hold"),
    ({"safety": make_decision("caution", ("restricted_fixture",), None, restrictions={Movement.SQUAT: {"fixture"}})},
     "safety_hold"),
])
def test_current_authority_suppresses_review(changes, reason):
    row, authority = sample()
    assert review_evidence(row, authority.model_copy(update=changes), now=DATE).reason == reason


@pytest.mark.parametrize("kind", ["forecast", "hypothetical", "abstained"])
def test_other_evidence_stays_distinct(kind):
    row, authority = sample(kind=kind)
    result = review_evidence(row, authority, now=DATE)
    assert result.reason == f"{kind}_evidence_unavailable_for_review"
    assert result.descriptive_evidence is None
    with pytest.raises(ValidationError):
        FrozenEvidence.model_validate(row.model_dump() | {"confidence": .8})


def test_personal_reference_requires_compatible_historical_roots_and_current_revision():
    row, authority = sample()
    assert review_evidence(row, authority, now=DATE, require_reference=True).reason == "reference_required"
    reference = ReviewReference(
        reference_id=UUID(int=51), revision=1, metric=row.metric, definition_version=row.definition_version,
        side=row.side, contributor_ids=(UUID(int=52),), created_at=DATE-timedelta(days=2),
    )
    with_reference = row.model_copy(update={"reference": reference})
    current = authority.model_copy(update={"reference": reference})
    assert review_evidence(with_reference, current, now=DATE, require_reference=True).status == "descriptive_only"
    stale = current.model_copy(update={"reference": reference.model_copy(update={"revision": 2})})
    assert review_evidence(with_reference, stale, now=DATE).reason == "incompatible_reference_or_ancestry"
    leaked = reference.model_copy(update={"contributor_ids": row.observation_ids})
    assert review_evidence(with_reference.model_copy(update={"reference": leaked}),
                           current.model_copy(update={"reference": leaked}), now=DATE).status == "withheld"


def guidance_for(repository):
    screening = AdaptiveScreening(repository, SafeGate(SafetyRules()), SportDNA(), LongitudinalRules())
    library = PracticeLibrary.load(Path(__file__).parents[1]/"app/personalization/practice_library.json")
    return MovementGuidance(screening, library)


def complete_pair(client, now, final_score, *, revision=1):
    analysis = {"status": "ok", "confidence": .95, "findings": [
        {"code": "bilateral_asymmetry", "confidence": .95},
    ]}
    baseline_ref = seed_squat(client, analysis, INTAKE, score=62, measured_at=now-timedelta(seconds=10), revision=revision)
    baseline = complete(client, baseline_ref)["assessment"]["session_id"]
    reassessment = seed_squat(client, analysis, INTAKE, score=final_score, measured_at=now, revision=revision)
    complete(client, reassessment)
    return UUID(baseline), GuidanceRequest.model_validate(reassessment)


@pytest.mark.parametrize(("score", "state", "delta"), [
    (90, "continue_existing_practice", 28), (62, "continue_existing_practice", 0),
    (50, "reassessment_required", -12),
])
def test_trusted_practice_reassessment(context, score, state, delta):
    _, client, repository, now = context
    baseline, request = complete_pair(client, now, score)
    result = review_practice_plan(guidance_for(repository), get_current_user_id(), request, baseline)
    assert result.state == state and result.comparison.score_difference == delta
    assert result.increases_intensity is result.medical_recovery_inferred is False
    if state == "continue_existing_practice":
        assert result.plan.recheck_before_practice
        assert result.plan.activities[0].progression_conditions == ("Repeat SAFE-GATE before changing practice intensity.",)
    else:
        assert result.plan is None


@pytest.mark.parametrize("kind", ["persistent", "worsening", "urgent", "unknown", "revision"])
def test_existing_plan_cannot_ignore_new_safety_context(context, kind):
    _, client, repository, now = context
    baseline, request = complete_pair(client, now, 91)
    owner = get_current_user_id()
    if kind in ("persistent", "worsening"):
        intensities = (3, 2, 1) if kind == "persistent" else (1, 1, 3)
        for days, intensity in zip((12, 7, 2), intensities, strict=True):
            repository.add_pain(owner, PainRecord(
                id=uuid4(), recorded_at=now-timedelta(days=days), **pain_report("knee", "left", intensity),
            ))
    elif kind == "urgent":
        assert client.post("/api/pain", json=pain_report("knee", "left", 1, red_flags={
            **INTAKE["red_flags"], "unable_to_bear_weight": True,
        })).status_code == 201
    elif kind == "unknown":
        assert client.post("/api/pain", json=pain_report("knee", "left", 1, red_flags={
            **INTAKE["red_flags"], "unable_to_bear_weight": None,
        })).status_code == 201
    else:
        assert client.patch("/api/profile", json={"age": 31}).status_code == 200
    result = review_practice_plan(guidance_for(repository), owner, request, baseline)
    assert result.state == "withheld" and result.plan is None


def test_historical_plan_adherence_requires_full_owned_lineage():
    owner, other, plan_id = UUID(int=1), UUID(int=2), UUID(int=3)
    record = {
        "id": str(UUID(int=4)), "user_id": str(owner), "plan_id": str(plan_id), "movement": "squat",
        "completion_percent": 100, "recorded_at": DATE.isoformat(),
    }
    assessment = {
        "user_id": str(owner), "analysis_id": str(UUID(int=5)), "observation_status": "measured",
        "safety_status": "eligible", "allowed_movements": ["squat"], "completed_at": (DATE-timedelta(days=3)).isoformat(),
    }
    recommendation = {
        "user_id": str(owner), "movement": "squat", "safety_status": "eligible",
        "created_at": (DATE-timedelta(days=2)).isoformat(), "assessment_sessions": assessment,
    }
    plan = {"id": str(plan_id), "user_id": str(owner), "created_at": (DATE-timedelta(days=1)).isoformat(),
            "recommendations": recommendation}

    def row(index, changed_plan):
        return record | {"id": str(UUID(int=index)), "practice_plans": changed_plan}

    rows = [
        row(4, plan), row(4, plan),
        row(6, plan | {"user_id": str(other)}),
        row(7, plan | {"id": str(other)}),
        row(8, plan | {"recommendations": recommendation | {"movement": "lunge"}}),
        row(9, plan | {"recommendations": recommendation | {"assessment_sessions": assessment | {"analysis_id": None}}}),
        row(10, plan | {"created_at": (DATE+timedelta(days=1)).isoformat()}),
    ]

    def transport(request):
        assert request.method == "GET" and request.url.path == "/rest/v1/progress_records"
        assert request.url.params["user_id"] == f"eq.{owner}"
        assert request.url.params["plan_id"] == "not.is.null"
        return httpx.Response(200, json=rows if request.url.params["offset"] == "0" else [])

    with httpx.Client(base_url="https://test.invalid", transport=httpx.MockTransport(transport)) as client:
        repo = SupabaseUserIntelligenceRepository(client, owner)
        with pytest.raises(PermissionError):
            repo.list_plan_practice(other)
        selected = repo.list_plan_practice(owner)
    assert {row.id for row in selected} == {UUID(int=4)}
    summary = summarize_practice(selected)
    assert summary.logged_sessions == 1 and summary.completion_rate_percent == 100
    conflict = selected[0].model_copy(update={"completion_percent": 25})
    assert summarize_practice((*selected, conflict)).logged_sessions == 0


def test_stale_and_incompatible_reassessment_withhold_plan(context):
    _, client, repository, now = context
    baseline, request = complete_pair(client, now, 90)
    owner = get_current_user_id()
    current = next(row for row in repository.list_assessments(owner) if row.analysis_id == request.analysis_id)
    original = next(row for row in repository.list_assessments(owner) if row.session_id == baseline)
    movement = original.movements[0]
    incompatible = original.model_copy(update={"movements": (movement.model_copy(update={
        "conditions": movement.conditions.model_copy(update={"protocol": "other_fixture_v1"}),
    }),)})
    class ReviewRepository:
        def __getattr__(self, name):
            return getattr(repository, name)

        def list_assessments(self, user_id):
            assert user_id == owner
            return incompatible, current

    result = review_practice_plan(guidance_for(ReviewRepository()), owner, request, baseline)
    assert result.plan is None and result.comparison.limitations == ("protocol_mismatch",)

    third = seed_squat(client, {"status": "ok", "confidence": .95}, INTAKE, score=93,
                       measured_at=now+timedelta(milliseconds=1))
    complete(client, third)
    stale = review_practice_plan(guidance_for(repository), owner, request, baseline)
    assert stale.plan is None and stale.reason == "reassessment_stale_or_ambiguous"


@pytest.mark.parametrize("kind", ["beginner", "athlete", "missing", "restricted"])
def test_screening_exposes_all_five_candidates_without_issuing_authority(context, kind):
    app, client, _, _ = context
    body = INTAKE
    if kind == "athlete":
        response = client.patch("/api/profile", json={
            "classification": "athlete", "primary_sport": "basketball", "training_experience": "advanced",
            "fitness_goals": ["movement consistency"],
        })
        assert response.status_code == 200, response.text
    elif kind == "missing":
        app.dependency_overrides[get_current_user_id] = lambda: UUID(int=700)
    elif kind == "restricted":
        body = INTAKE | {"professional_clearance": {
            "status": "cleared_with_restrictions", "restricted_movements": ["jump"],
        }}
    response = client.post("/api/screening/generate", json=body)
    assert response.status_code == 200, response.text
    result = response.json()
    assert {row["movement"] for row in result["movements"]} == {movement.value for movement in Movement}
    assert "authority" not in result
    if kind == "missing":
        assert not any(row["selected"] for row in result["movements"])
    elif kind == "restricted":
        assert not next(row["selected"] for row in result["movements"] if row["movement"] == "jump")


def test_published_squat_coaching_withheld_after_real_local_consent_withdrawal(local_db, local_api, example):
    connect, _, owner, _ = local_db
    client, repository = local_api
    assert record_choice(client, example["consent_request"]).status_code == 204
    issued = client.post("/api/assessment/issue", json=example["issue_request"])
    assert issued.status_code == 200
    capture = CaptureReference.model_validate(capture_reference(issued.json()["authority"]))

    @contextmanager
    def publisher():
        with connect() as db, db.transaction():
            db.execute("set local role safemove_squat_publisher")
            yield db

    now = datetime.now(UTC)
    result = TRUSTED_SQUAT["seed"]["analysis"] | capture.model_dump(mode="json") | {
        "user_id": str(owner), "analysis_id": str(uuid4()), "measured_at": now, "analyzed_at": now,
    }
    receipt = publish_squat(publisher, owner, capture, result)
    request = GuidanceRequest.model_validate(receipt.model_dump(include={
        "session_id", "safety_decision_id", "analysis_id", "data_mode",
    }))
    guideline = guidance_for(repository)
    available = guideline.coach(owner, request)
    assert available.decision.status == "available" and available.messages
    assert record_choice(client, example["withdraw_request"]).status_code == 204
    stale = guideline.coach(owner, request)
    assert stale.decision.status == "blocked" and stale.decision.reason_code == "stale_safety"
    assert not stale.messages and guideline.plan(owner, request).plan is None


def test_progress_keeps_verified_plan_adherence_separate_from_standalone_activity(context, monkeypatch):
    _, client, repository, now = context
    standalone = PracticeLog(id=uuid4(), movement="squat", completion_percent=50, recorded_at=now)
    plan_record = PracticeLog(id=uuid4(), plan_id=uuid4(), movement="squat", completion_percent=100, recorded_at=now)
    unverified = plan_record.model_copy(update={"id": uuid4(), "plan_id": uuid4()})
    assert client.post("/api/progress", json=standalone.model_dump(mode="json")).status_code == 200
    original = repository.list_practice
    monkeypatch.setattr(repository, "list_practice", lambda owner: (*original(owner), plan_record, unverified))
    monkeypatch.setattr(repository, "list_plan_practice", lambda owner: (plan_record,) if owner == get_current_user_id() else ())
    result = client.get("/api/progress").json()
    assert result["practice_activity"]["mean_completion_percent"] == 50
    adherence = result["practice_adherence"]
    assert (adherence["logged_sessions"], adherence["completion_rate_percent"]) == (1, 100)
    assert adherence["records"][0]["id"] == str(plan_record.id)
    assert client.post("/api/progress", json=plan_record.model_dump(mode="json")).status_code == 404


def test_deterioration_requires_reassessment_without_worsening_pain(context):
    _, client, repository, now = context
    owner = get_current_user_id()
    for days in (5, 3):
        repository.add_pain(owner, PainRecord(
            id=uuid4(), recorded_at=now-timedelta(days=days), **pain_report("wrist", "left", 1),
        ))
    baseline, request = complete_pair(client, now, 50, revision=3)
    result = review_practice_plan(guidance_for(repository), owner, request, baseline)
    assert result.reason == "recorded_movement_deteriorated"
    assert result.comparison.score_difference == -12
    assert result.plan is None and not result.medical_recovery_inferred
