"""Named fixture selections. They represent UI states, not clinical rules."""

from dataclasses import dataclass, replace
from typing import Literal

from backend.app.schemas.contracts import Movement, SafetyStatus

Fault = Literal["timeout", "invalid", "unauthorized", "server_error"]


@dataclass(frozen=True)
class Scenario:
    profile: str = "profiles/athlete"
    safety: SafetyStatus = "eligible"
    movement: Movement = "squat"
    injury: bool = False
    pain: Literal["persistent", "worsening"] | None = None
    abstain: bool = False
    wearable: bool = False
    forecast: bool = False
    provider_unavailable: bool = False
    fault: Fault | None = None


BASE = Scenario()
SCENARIOS: dict[str, Scenario] = {
    "healthy-athlete": BASE,
    "non-athlete-beginner": replace(BASE, profile="profiles/non_athlete"),
    "previous-knee-injury": replace(BASE, injury=True, safety="caution"),
    "persistent-pain": replace(BASE, pain="persistent", safety="consult"),
    "worsening-symptoms": replace(BASE, pain="worsening", safety="consult"),
    "eligible": BASE,
    "caution": replace(BASE, safety="caution"),
    "consult": replace(BASE, safety="consult"),
    "urgent": replace(BASE, safety="urgent"),
    "squat": BASE,
    "lunge": replace(BASE, movement="lunge"),
    "running": replace(BASE, movement="running"),
    "jump": replace(BASE, movement="jump"),
    "deadlift": replace(BASE, movement="deadlift"),
    "low-confidence": replace(BASE, abstain=True),
    "abstention": replace(BASE, abstain=True),
    "movement-deterioration": replace(BASE, forecast=True),
    "camera-only": BASE,
    "synthetic-wearable": replace(BASE, wearable=True),
    "provider-unavailable": replace(BASE, provider_unavailable=True),
    "urgent-provider-unavailable": replace(BASE, safety="urgent", provider_unavailable=True),
    "network-timeout": replace(BASE, fault="timeout"),
    "invalid-request": replace(BASE, fault="invalid"),
    "unauthorized": replace(BASE, fault="unauthorized"),
    "server-error": replace(BASE, fault="server_error"),
}
