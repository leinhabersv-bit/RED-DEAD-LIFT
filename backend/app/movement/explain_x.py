"""Deterministic explanations of typed synthetic movement evidence."""

from dataclasses import dataclass
from uuid import UUID

from .samie import Dimension, Evidence, LIMITATION, Notice, Profile, Status


@dataclass(frozen=True, slots=True)
class Explanation:
    explanation_id: str
    dimension: Dimension
    text: str
    evidence: Evidence | None
    observation_ids: tuple[UUID, ...]
    notices: tuple[Notice, ...]
    missing: tuple[str, ...]
    status: Status
    limitations: str = LIMITATION


def _describe(row: Evidence) -> str:
    side = row.side or ("anatomical left minus right" if row.source == "asym_x" else "side unspecified")
    label = {
        "observed": "Observed", "derived": "Derived", "reference": "Personal-reference difference",
        "trend": "Within-session change", "forecast": "Experimental forecast",
    }[row.kind]
    value = f"{row.value:.6g} {row.metric.unit}"
    if row.reference and row.kind == "forecast":
        label = "Experimental forecast difference from a personal reference"
    phase = f" during {row.metric.phase.replace('_', ' ')}" if row.metric.phase else ""
    target = f" for capture time {row.target_ms} ms" if row.target_ms is not None else ""
    reference = f" against personal reference revision {row.reference.revision}" if row.reference else ""
    return f"{label} for {row.movement} ({row.protocol}, {side}){phase}{target}: {row.metric.definition}, {value}{reference}."


def explain_profile(profile: Profile) -> tuple[Explanation, ...]:
    explanations = []
    for group in profile.groups:
        for row in group.evidence:
            linked = tuple(notice for notice in group.notices if row.evidence_id in notice.evidence_ids
                           or (not notice.evidence_ids and set(row.observation_ids) & set(notice.observation_ids)))
            explanations.append(Explanation(
                row.evidence_id, group.dimension, _describe(row), row, row.observation_ids, linked,
                group.missing, group.status,
            ))
        if group.missing or group.notices:
            reasons = ", ".join(sorted({notice.reason.replace("_", " ") for notice in group.notices}))
            detail = f" ({reasons})" if reasons else ""
            explanations.append(Explanation(
                f"{group.dimension}:availability", group.dimension,
                f"{group.dimension.replace('_', ' ').capitalize()} evidence is {group.status}{detail}.",
                None, tuple(sorted({oid for notice in group.notices for oid in notice.observation_ids})),
                group.notices, group.missing, group.status,
            ))
    return tuple(explanations)
