"""Stateless review of numeric measurements from the public camera replay."""

from fastapi import APIRouter, HTTPException, Response

from ..schemas.contracts import ReplayMeasurementRange, ReplayMeasurements, ReplayReview, ReplayReviewRequest, ReplayValues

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
