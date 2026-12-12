"""Generate an inspectable SafeMove report from synthetic data only."""

from argparse import ArgumentParser
from datetime import UTC, date, datetime, timedelta
from pathlib import Path
from uuid import UUID

from app.longitudinal.analysis import LongitudinalRules
from app.longitudinal.schemas import Assessment, JointMetric, MeasurementConditions, MovementObservation
from app.personalization.data_access import UserDataAccess
from app.personalization.repository import InMemoryUserIntelligenceRepository
from app.personalization.safe_gate import SafeGate, SafetyRules
from app.personalization.schemas import InjuryRecord, Movement, PainRecord, ProfileRecord, RedFlagAnswers
from app.reports.service import ReportService


def generate_sample() -> bytes:
    owner = UUID("6a000000-0000-4000-8000-000000000001")
    repository = InMemoryUserIntelligenceRepository()
    now = datetime.now(UTC)
    repository.add_profile(owner, ProfileRecord(
        id=UUID(int=1), age=32, classification="athlete", activity_level="moderate", primary_sport="Recreational running",
        training_experience="intermediate", training_days_per_week=3, fitness_goals=(),
    ))
    repository.add_injury(owner, InjuryRecord(
        id=UUID(int=2), region="ankle", side="right", injury_type="Ankle sprain",
        injury_date=date(2025, 6, 18), recovery_status="recovered", professional_clearance_status="cleared",
    ))
    flags = RedFlagAnswers(
        chest_pain=False, difficulty_breathing=False, fainting_or_loss_of_consciousness=False,
        new_numbness_or_weakness=False, unable_to_bear_weight=False,
    )
    for index, days, intensity, notes in (
        (3, 12, 1, "Mild ache after the final uphill interval."),
        (4, 5, 3, "Ache returned during the cool-down walk."),
        (5, 0, 6, "Ache lasted longer after a short, easy run."),
    ):
        repository.add_pain(owner, PainRecord(
            id=UUID(int=index), recorded_at=now - timedelta(days=days, hours=2),
            region="knee", side="left", intensity=intensity, pain_type="aching", onset="gradual",
            duration_minutes=10 + intensity * 5, progression="worsening" if index == 5 else "unchanged",
            activity_related_symptoms={"timing": "after_activity", "activity": "Running", "symptoms": notes},
            red_flags=flags,
        ))

    conditions = MeasurementConditions(
        protocol="bodyweight_v1", camera_view="side", scoring_version="pose_v1",
        model_version="synthetic-pose-v1", data_mode="synthetic",
    )
    for index, days, score, angle, asymmetry, consistency in (
        (1, 14, 62, 78, 14, 72),
        (2, 7, 74, 81, 11, 78),
        (3, 0, 91, 86, 8, 88),
    ):
        session_id = UUID(f"6a000000-0000-4000-9000-{index:012d}")
        completed_at = now - timedelta(days=days, hours=3)
        selected = repository.complete_assessment(owner, Assessment(
            session_id=session_id, completed_at=completed_at, observation_status="measured",
            analysis_id=UUID(f"6a000000-0000-4000-8001-{index:012d}"),
            movements=(MovementObservation(
                movement=Movement.SQUAT, conditions=conditions, confidence=0.95, score=score,
                measured_at=completed_at - timedelta(minutes=2),
                asymmetry_percent=asymmetry, repetition_consistency_percent=consistency,
                joint_metrics=(JointMetric(name="knee_flexion", side="left", unit="degrees", value=angle),),
            ),),
            safety_status="eligible", safety_reason_codes=(), allowed_movements=tuple(Movement),
        ), fingerprint=f"synthetic-{index}", alert=None)

    service = ReportService(SafeGate(SafetyRules()), LongitudinalRules())
    return service.generate(UserDataAccess(owner, repository), selected.report_id)


if __name__ == "__main__":
    parser = ArgumentParser(description=__doc__)
    parser.add_argument(
        "--output", type=Path,
        default=Path(__file__).resolve().parents[2] / "output" / "pdf" / "safemove-sample-report.pdf",
    )
    output = parser.parse_args().output
    output.parent.mkdir(parents=True, exist_ok=True)
    output.write_bytes(generate_sample())
    print(output.resolve())
