"""Offline synthetic squat analyzer. No routes, persistence, or live inputs."""

from collections.abc import Sequence

from .evidence import (
    AbstainedEvidence, AnalysisConditions, AnalysisEvidence, CaptureBinding, MeasuredEvidence,
    Measurement, PhaseEvent, TrackingEvidence,
)
from .squat_kernel import PROTOCOL, AbstainedSquat, SquatFrame, analyze_squat


class SyntheticSquatAnalyzer:
    def analyze(self, capture: CaptureBinding, batch: Sequence[SquatFrame], /) -> AnalysisEvidence:
        if capture.data_mode != "synthetic" or capture.movement != "squat" or capture.protocol != PROTOCOL:
            raise ValueError("Expected the synthetic squat protocol.")

        result = analyze_squat(batch, movement=capture.movement, view=capture.view)
        quality = result.tracking
        conditions = AnalysisConditions(
            analysis_version=result.conditions.analysis_version,
            model_version="synthetic_landmarks_v1",
            scoring_version=None,
            source="synthetic_fixture",
            first_frame_ms=batch[0].timestamp_ms if batch else None,
            last_frame_ms=batch[-1].timestamp_ms if batch else None,
            tracking=TrackingEvidence(quality.frame_count, quality.usable_frames, quality.coverage, quality.longest_gap_ms),
            reference_aspect=result.conditions.reference_aspect,
        )
        if isinstance(result, AbstainedSquat):
            return AbstainedEvidence(conditions, result.reason)

        side = result.conditions.side
        return MeasuredEvidence(
            conditions,
            measurements=(
                Measurement("projected_knee_angle_min", result.min_angle_degrees, "degrees", "estimated", side),
                Measurement("projected_knee_angle_max", result.max_angle_degrees, "degrees", "estimated", side),
                Measurement("completed_repetitions", result.completed_repetitions, "count", "estimated"),
            ),
            phases=tuple(
                PhaseEvent(phase, timestamp, index, side)
                for index, rep in enumerate(result.repetitions, start=1)
                for phase, timestamp in (
                    ("setup", rep.setup_ms), ("descent", rep.descent_ms), ("bottom", rep.bottom_ms),
                    ("ascent", rep.ascent_ms), ("completion", rep.completion_ms),
                )
            ),
        )
