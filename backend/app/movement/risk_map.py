"""Neutral anatomical display projection for synthetic movement observations."""

from collections import defaultdict
from dataclasses import dataclass
from typing import Literal

from .evidence import Movement, Side
from .samie import Evidence, Notice, Profile, Region

type DisplayCategory = Literal[
    "supported_observation", "reference_difference", "experimental_forecast",
    "conflicting_evidence", "insufficient_evidence", "unavailable",
]


@dataclass(frozen=True, slots=True)
class RegionEvidence:
    region: Region
    side: Side | None
    movement: Movement
    protocol: str
    observations: tuple[Evidence, ...]
    comparisons: tuple[Evidence, ...]
    forecasts: tuple[Evidence, ...]
    evidence_ids: tuple[str, ...]
    explanation_ids: tuple[str, ...]
    categories: tuple[DisplayCategory, ...]
    notices: tuple[Notice, ...]
    guidance: str = "Display projected movement evidence with its side, protocol and units. Pain location remains unknown."


@dataclass(frozen=True, slots=True)
class AnatomicalMap:
    regions: tuple[RegionEvidence, ...]
    unavailable_regions: tuple[Region, ...]
    # Unlocalized abstentions and conflicts cannot be assigned to a body part.
    unlocalized_notices: tuple[Notice, ...]


def map_evidence(profile: Profile) -> AnatomicalMap:
    buckets = defaultdict(list)
    for group in profile.groups:
        for row in group.evidence:
            if row.region != "whole_movement":
                buckets[row.region, row.side].append(row)
    all_notices = tuple(notice for group in profile.groups for notice in group.notices)
    regions = []
    for (region, side), records in sorted(buckets.items(), key=lambda item: (item[0][0], item[0][1] or "")):
        rows = tuple(sorted(records, key=lambda row: row.evidence_id))
        ids = tuple(row.evidence_id for row in rows)
        notices = tuple(notice for notice in all_notices if set(ids) & set(notice.evidence_ids))
        observations = tuple(row for row in rows if row.kind in ("observed", "derived"))
        comparisons = tuple(row for row in rows if row.kind in ("reference", "trend"))
        forecasts = tuple(row for row in rows if row.kind == "forecast")
        categories = tuple(category for present, category in (
            (observations, "supported_observation"), (comparisons, "reference_difference"),
            (forecasts, "experimental_forecast"),
            (any(notice.status == "conflicting" for notice in notices), "conflicting_evidence"),
            (any(notice.status == "insufficient" for notice in notices), "insufficient_evidence"),
        ) if present)
        regions.append(RegionEvidence(region, side, profile.movement, profile.protocol, observations,
                                      comparisons, forecasts, ids, ids, categories, notices))
    present = {region.region for region in regions}
    unavailable: tuple[Region, ...] = tuple(region for region in ("ankle", "hip", "knee", "trunk") if region not in present)
    linked = {notice for region in regions for notice in region.notices}
    return AnatomicalMap(tuple(regions), unavailable, tuple(notice for notice in all_notices if notice not in linked))
