"""Fixture-backed dependencies with no provider SDK or network calls."""

from copy import deepcopy
from typing import Any

from .fixtures import load_fixture
from .scenarios import Scenario


class FixtureStore:
    """Stateless substitute for profile, injury, pain, and wearable reads."""

    def __init__(self, scenario: Scenario):
        self.scenario = scenario

    def profile(self, update: dict | None = None) -> dict:
        profile = load_fixture(self.scenario.profile)
        if update is not None:
            profile["profile"] = deepcopy(update)
        return profile

    def injuries(self) -> dict:
        return load_fixture("profiles/injury_history") if self.scenario.injury else {"items": [], "next_cursor": None}

    def pain(self) -> dict:
        if self.scenario.pain is None:
            return {"items": [], "next_cursor": None}
        history = load_fixture("profiles/pain_history")
        if self.scenario.pain == "persistent":
            history["items"][0]["pain"]["trend"] = "unchanged"
        return history

    def wearable(self) -> dict | None:
        return load_fixture("coaching/wearable") if self.scenario.wearable else None


class CoachingFixtures:
    """Development substitute for coaching and explanation providers."""

    def respond(self, safety: dict, unavailable: bool, *, finding_id: str | None = None) -> dict:
        if safety["status"] in {"consult", "urgent"}:
            return load_fixture("coaching/coaching_hold", safety=safety)
        if unavailable:
            return load_fixture("coaching/coaching_provider_fallback", safety=safety)
        if finding_id is not None:
            return load_fixture("coaching/explanation", finding_id=finding_id, safety=safety)
        result = load_fixture("coaching/personalized_recommendations", safety=safety)
        for recommendation in [*result["recommendations"], *result["plan"]["activities"]]:
            recommendation["movement"] = safety["permitted_movements"][0]
            recommendation["restrictions"] = deepcopy(safety["restrictions"])
        return result


class VoiceFixtures:
    """Synthetic voice metadata and text; no actual audio asset or provider."""

    def respond(self, safety: dict, unavailable: bool, request: dict[str, Any], *, speak: bool) -> dict:
        if safety["status"] in {"consult", "urgent"}:
            return load_fixture("coaching/coaching_hold", safety=safety)
        if unavailable:
            return load_fixture("coaching/provider_unavailable", safety=safety)
        fixture = load_fixture("coaching/voice_coaching")
        return load_fixture(
            "coaching/voice_coaching",
            safety=safety,
            text="Synthetic speech preview." if speak else "Synthetic voice coaching reply.",
            language=request["language"],
            conversation_id=None if speak else request["conversation_id"] or fixture["conversation_id"],
            audio=None,
        )
