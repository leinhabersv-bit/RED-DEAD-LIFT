"""Stateless review of numeric measurements from the public camera replay."""

from math import acos, degrees, hypot

from fastapi import APIRouter, HTTPException, Response

from ..schemas.contracts import (
    ReplayJoint, ReplayMeasurementRange, ReplayMeasurements, ReplayMeasureRequest,
    ReplayMeasureResult, ReplayReview, ReplayReviewRequest, ReplaySample, ReplayValues,
)

router = APIRouter()


@router.post("/api/replay/review", response_model=ReplayReview)
def review_replay(data: ReplayReviewRequest, response: Response) -> ReplayReview:
    samples = data.samples
    gaps = [b.timestamp_ms - a.timestamp_ms for a, b in zip(samples, samples[1:])]
    if min(gaps) <= 0:
        raise HTTPException(status_code=422, detail="Sample timestamps must be strictly increasing.")

    measurements = {}
    for metric in ReplayValues.model_fields:
        values = [value for sample in samples if (value := getattr(sample.values, metric)) is not None]
        measurements[metric] = (
            ReplayMeasurementRange(minimum=min(values), maximum=max(values), sample_count=len(values))
            if len(values) >= 2 else None
        )

    response.headers["Cache-Control"] = "no-store"
    return ReplayReview(
        duration_ms=samples[-1].timestamp_ms - samples[0].timestamp_ms,
        longest_gap_ms=max(gaps),
        measurements=ReplayMeasurements(**measurements),
    )


def visible(joint: ReplayJoint | None) -> bool:
    return joint is not None and joint.visibility >= 0.65 and 0 < joint.x < 1 and 0 < joint.y < 1


def knee_angle(hip: ReplayJoint | None, knee: ReplayJoint | None, ankle: ReplayJoint | None, aspect: float) -> int | None:
    if hip is None or knee is None or ankle is None or not all(map(visible, (hip, knee, ankle))):
        return None
    first = ((hip.x - knee.x) * aspect, hip.y - knee.y)
    second = ((ankle.x - knee.x) * aspect, ankle.y - knee.y)
    length = hypot(*first) * hypot(*second)
    if length < 1e-8:
        return None
    cosine = (first[0] * second[0] + first[1] * second[1]) / length
    return round(degrees(acos(max(-1, min(1, cosine)))))


def squat_repetitions(samples: list[ReplaySample]) -> list[int]:
    timestamps = []
    previous = None
    standing_since = None
    bending_since = None
    bottom_since = None
    for sample in samples:
        time = sample.timestamp_ms
        angle = sample.values.knee_angle
        if angle is None or (previous is not None and time - previous > 400):
            standing_since = bending_since = bottom_since = None
        previous = time
        if angle is None:
            continue
        if angle >= 155:
            if bottom_since is not None and time - bottom_since >= 220:
                timestamps.append(time)
            if standing_since is None or bending_since is not None:
                standing_since = time
            bending_since = bottom_since = None
        elif standing_since is not None and angle < 145 and time - standing_since >= 120:
            if bending_since is None:
                bending_since = time
            if angle <= 105 and time - bending_since >= 180 and bottom_since is None:
                bottom_since = time
    return timestamps


@router.post("/api/replay/measure", response_model=ReplayMeasureResult)
def measure_replay(data: ReplayMeasureRequest, response: Response) -> ReplayMeasureResult:
    if data.samples[-1].timestamp_ms - data.samples[0].timestamp_ms < 1000 or any(
        b.timestamp_ms <= a.timestamp_ms for a, b in zip(data.samples, data.samples[1:])
    ):
        raise HTTPException(status_code=422, detail="Use increasing timestamps spanning at least one second.")

    samples = []
    selected_side = None
    for frame in data.samples:
        j = frame.joints
        left = right = hip_height = knee_spacing = None
        if data.view == "side" or data.movement == "lunge":
            left = knee_angle(j.left_hip, j.left_knee, j.left_ankle, frame.aspect)
            right = knee_angle(j.right_hip, j.right_knee, j.right_ankle, frame.aspect)
        if data.movement == "jump":
            if j.left_hip and j.right_hip and visible(j.left_hip) and visible(j.right_hip):
                hip_height = (1 - (j.left_hip.y + j.right_hip.y) / 2) * 100
            if data.view == "front" and j.left_knee and j.right_knee and visible(j.left_knee) and visible(j.right_knee):
                knee_spacing = abs(j.left_knee.x - j.right_knee.x) * 100

        if selected_side is None and (left is not None or right is not None):
            selected_side = "left" if left is not None else "right"
        samples.append(ReplaySample(timestamp_ms=frame.timestamp_ms, values=ReplayValues(
            knee_angle=left if selected_side == "left" else right,
            left_knee_degrees=left, right_knee_degrees=right,
            hip_height_pct=hip_height, knee_spacing_pct=knee_spacing,
        )))

    response.headers["Cache-Control"] = "no-store"
    return ReplayMeasureResult(
        samples=samples,
        repetition_timestamps_ms=squat_repetitions(samples) if data.movement == "squat" and data.view == "side" else [],
    )
