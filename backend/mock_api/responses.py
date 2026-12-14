"""Deterministic responses keyed by OpenAPI operation ID."""

from typing import get_args

from backend.app.schemas import contracts as models

from .fixtures import load_fixture
from .providers import CoachingFixtures, FixtureStore, VoiceFixtures
from .scenarios import Scenario

MOVEMENTS = get_args(models.Movement.__value__)


class MockConflict(Exception):
    """The selected safety fixture does not permit the requested action."""


class Responses:
    def __init__(self, scenario: Scenario):
        self.scenario = scenario
        self.store = FixtureStore(scenario)
        self.coaching = CoachingFixtures()
        self.voice = VoiceFixtures()

    def safety(
        self, session_id: str | None = None, *, prior_id: str | None = None, incomplete: bool = False,
    ) -> dict:
        status = self.scenario.safety
        for hold in ("urgent", "consult"):
            if status == hold or prior_id == load_fixture(f"safety/{hold}")["id"]:
                status = hold
                break
        if incomplete and status in {"eligible", "caution"}:
            status = "consult"
        decision = load_fixture(f"safety/{status}", session_id=session_id)
        if decision["status"] in {"eligible", "caution"}:
            decision["permitted_movements"] = [
                move for move in dict.fromkeys((self.scenario.movement, *MOVEMENTS))
                if move not in decision["restricted_movements"]
            ]
        if decision["alert"] is not None:
            decision["alert"]["session_id"] = session_id
        return decision

    def screening(self, request: dict, safety: dict) -> dict:
        if safety["status"] in {"consult", "urgent"}:
            return load_fixture("coaching/screening_hold", safety=safety)
        selected = list(dict.fromkeys(
            move for move in request["movements"] if move in safety["permitted_movements"]
        ))
        if not selected:
            raise MockConflict("The selected fixture permits none of the requested movements.")
        result = load_fixture("coaching/adaptive_screening", safety=safety)
        session = result["sessions"][0]
        step = result["steps"][0]
        result["sessions"] = [
            {**session, "movement": move, "id": f"00000000-0000-4000-8000-{19 + MOVEMENTS.index(move):012d}"}
            for move in selected
        ]
        result["steps"] = [{**step, "movement": move} for move in selected]
        return result

    def analyze(self, request: dict, safety: dict) -> dict:
        movement, session = request["movement"], request["session_id"]
        if movement not in safety["permitted_movements"]:
            return load_fixture("movement/low_confidence", movement=movement, session_id=session,
                                reason="Synthetic safety restriction.", confidence=None)
        if self.scenario.abstain:
            return load_fixture("movement/low_confidence", movement=movement, session_id=session)
        return load_fixture(f"movement/{movement}", session_id=session)

    def predict(self, request: dict, safety: dict) -> dict:
        movement = request["movement"]
        fields = {key: request[key] for key in ("session_id", "movement", "horizon_ms")}
        if self.scenario.abstain or movement not in safety["permitted_movements"]:
            reason = ("Synthetic pose was too uncertain for the forecast fixture."
                      if movement in safety["permitted_movements"] else "Synthetic safety restriction.")
            return load_fixture("movement/forecast_abstained", **fields, reason=reason)
        forecast = load_fixture("movement/forecast", **fields)
        for point in forecast["points"]:
            point["offset_ms"] = min(point["offset_ms"], request["horizon_ms"])
        if not self.scenario.forecast:
            forecast["deterioration"] = None
        return forecast

    def progress(self, safety: dict) -> dict:
        progress = load_fixture("coaching/progress")
        entry = progress["items"][0]
        entry["movement"] = self.scenario.movement
        entry["safety_status"] = safety["status"]
        entry["recovery"]["wearable"] = self.store.wearable()
        entry["recovery"]["pain"] = next(iter(self.store.pain()["items"]), None)
        entry["recovery"]["restrictions"] = safety["restrictions"]
        if entry["comparison"] is not None:
            entry["comparison"]["movement"] = self.scenario.movement
        if self.scenario.abstain or self.scenario.movement not in safety["permitted_movements"]:
            entry["score"] = entry["comparison"] = None
        return progress

    def integration_status(self) -> dict:
        result = load_fixture("coaching/integration_status")
        example = result["capabilities"][0]
        result["capabilities"] = [
            {
                **example, "capability": capability,
                "provider_name": "Synthetic fixture",
                "availability": "unavailable" if self.scenario.provider_unavailable else "available",
                "failure": example["failure"] if self.scenario.provider_unavailable else None,
            }
            for capability in ("coaching_explanation", "coaching_recommendation", "text_to_speech", "conversational_coaching", "wearable_import")
        ]
        return result

    def respond(self, operation: str, body: dict, path: dict) -> dict:
        safety = self.safety(
            body.get("session_id"), prior_id=body.get("safety_decision_id"),
            incomplete=body.get("critical_information_complete") is False,
        )
        unavailable = self.scenario.provider_unavailable
        match operation:
            case "getRoot":
                return load_fixture("http/root", message="SafeMove synthetic development API")
            case "getHealth":
                return load_fixture("http/health")
            case "getInfo":
                return load_fixture("http/info")
            case "measureSquatReplay":
                return load_fixture("http/squat")
            case "measureReplay":
                return load_fixture("http/measure")
            case "reviewReplay":
                return load_fixture("http/review")
            case "getProfile":
                return self.store.profile()
            case "putProfile":
                return self.store.profile(body)
            case "listInjuries":
                return self.store.injuries()
            case "recordInjury":
                return load_fixture("profiles/injury_record", injury=body)
            case "listPain":
                return self.store.pain()
            case "recordPain":
                return load_fixture("profiles/pain_record", pain=body)
            case "checkSafety":
                return safety
            case "generateScreening":
                return self.screening(body, safety)
            case "analyzeMovement":
                return self.analyze(body, safety)
            case "predictMovement":
                return self.predict(body, safety)
            case "getRecommendations" | "recommendCoaching":
                return self.coaching.respond(safety, unavailable)
            case "getProgress":
                return self.progress(safety)
            case "getAlerts":
                alert = safety["alert"]
                if alert is None and safety["status"] in {"caution", "consult"}:
                    alert = load_fixture("safety/alerts_page")["items"][0]
                    alert.update(severity=safety["status"], message=f"Synthetic {safety['status']} alert.",
                                 action="Display the synthetic safety status.")
                return {"items": [alert] if alert else [], "next_cursor": None}
            case "getReport":
                return load_fixture("coaching/report", id=path["id"], safety=safety, movement=self.scenario.movement)
            case "explainCoaching":
                return self.coaching.respond(safety, unavailable, finding_id=body["finding_id"])
            case "speak" | "chat":
                return self.voice.respond(safety, unavailable, body, speak=operation == "speak")
            case "getIntegrationStatus":
                return self.integration_status()
            case _:
                raise NotImplementedError(operation)
