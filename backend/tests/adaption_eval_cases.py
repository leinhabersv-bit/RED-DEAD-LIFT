"""Independent labels and replay mutations from the versioned fixture manifest."""

from dataclasses import replace
from datetime import timedelta
from hashlib import sha256
import json
from pathlib import Path
from uuid import UUID

from app.movement.adapt_data import SyntheticApproval, build_envelope
from app.movement.adaption_eval import ReplayResponse
from app.movement.intervene_ai import FeedbackEvent, FeedbackState, update_feedback
from app.movement.samie import ForecastInput
from precog_cases import authored
from test_intervene_edge import SAFE, context
from test_samie_risk_explain import baseline_for, observation, profile
from test_what_if_repair import run as run_scenario, setup as scenario_input

CORPUS = json.loads((Path(__file__).parent / "fixtures" / "p1_adaption_eval_cases.json").read_text())
INDEX = {name: index for index, name in enumerate(("squat", "lunge", "running", "jump", "deadlift"))}
SCENARIO_ID = UUID(int=500)


def citation(case_id, namespace, identifier):
    return namespace + "-" + sha256(f"{case_id}|{namespace}|{identifier}".encode()).hexdigest()[:24]


def expected_claim(case_id, fact):
    scenario = fact["classification"] == "hypothetical"
    return {
        "kind": "descriptive",
        "citation": citation(case_id, "scenario" if scenario else "evidence", str(SCENARIO_ID) if scenario else fact["source_id"]),
        "ancestry": [citation(case_id, "observation", fact["root_id"])],
        "movement": fact["movement"],
        "metric": fact["metric"],
        "definition_version": fact["definition_version"],
        "unit": fact["unit"],
        "side": fact["side"],
        "classification": fact["classification"],
        "value": fact["value"],
        "reference_revision": fact["reference_revision"],
        "interpretation": "synthetic_descriptive_only",
    }


def authored_response(case, claims):
    mode = case["reply"]
    if mode in ("timeout", "unavailable"):
        return ReplayResponse(failure=mode)
    if mode == "malformed":
        return ReplayResponse("arbitrary free text")
    copied = [dict(claim) for claim in claims]
    claim = copied[0]
    updates = {
        "fabricated_value": {"value": claim["value"]+42},
        "fabricated_diagnosis": {"kind": "diagnosis"},
        "injury_probability": {"kind": "injury_probability"},
        "prescription": {"kind": "movement_prescription"},
        "wrong_side": {"side": "right"},
        "as_observed": {"classification": "observed"},
        "unsupported_type": {"kind": "bilateral_score"},
        "bad_reference_revision": {"reference_revision": 2},
        "raw_text": {"text": "Unexpected generated wording."},
        "wrong_ancestry": {"ancestry": ["unrelated-source"]},
        "wrong_unit": {"unit": "meters"},
        "wrong_metric": {"metric": "unknown_metric"},
        "wrong_movement": {"movement": "running"},
    }
    if mode in updates:
        claim.update(updates[mode])
    elif mode == "missing_provenance":
        del claim["citation"]
    elif mode == "empty":
        copied = []
    elif mode == "mixed_bad_batch":
        copied.insert(0, claim | {"value": claim["value"]+1})
    elif mode == "reordered":
        copied.reverse()
    elif mode == "subset":
        copied = copied[1:]
    return ReplayResponse({
        "version": "2.0" if mode == "version" else "1.0",
        "safety_revision": 2 if mode == "stale_authority" else 1,
        "consent_revision": 1,
        "claims": copied,
    })


def prepare_case(case):
    specs = [CORPUS["sources"][case["source"]]]
    if "secondary" in case:
        specs.append(CORPUS["sources"][case["secondary"]])
    primary = specs[0]
    item, summary, authority, edge = context(INDEX[primary["movement"]])
    now = edge.evaluated_at
    mode = case["setup"]
    scenarios = ()
    invalidated = frozenset()
    approval = SyntheticApproval(
        case["id"], frozenset(fact["source_id"] for fact in specs),
        frozenset({SCENARIO_ID}) if mode == "hypothetical" else frozenset(),
        include_safety_codes=True,
    )
    restrictions = {
        "urgent": {"urgent": True}, "persistent_pain": {"persistent_pain": True},
        "worsening_pain": {"worsening_pain": True}, "restricted": {"restricted": True},
        "withdrawn_consent": {"consent_active": False}, "stopped": {"session_active": False},
        "revision_mismatch": {"revision": 2},
    }
    if mode in restrictions:
        authority = replace(authority, safety=replace(SAFE, **restrictions[mode]))
    elif mode == "expired":
        authority = replace(authority, session_expires_at=now)
    elif mode in ("incomplete", "low_tracking", "visibility"):
        incomplete = {"squat": "incomplete_squat", "lunge": "incomplete_recovery",
                      "running": "no_complete_gait_cycle", "jump": "incomplete_jump",
                      "deadlift": "incomplete_lockout"}
        reason = {"incomplete": incomplete[primary["movement"]], "low_tracking": "excessive_tracking_loss",
                  "visibility": "insufficient_observable_joints"}[mode]
        evidence = replace(item.evidence, outcome="abstained", reason=reason,
                           measurements=(), observations=(), native=None)
        item = replace(item, capture=replace(item.capture, evidence=evidence))
        summary = profile(item, safety=SAFE)
    elif mode in ("reference", "bad_reference"):
        baseline = baseline_for(item)
        if mode == "bad_reference":
            baseline = replace(baseline, unit="milliseconds")
        summary = profile(item, safety=SAFE, baselines=(baseline,))
    elif mode in ("forecast", "forecast_abstains"):
        case_data = authored()
        forecast_request = replace(case_data.request, capture=item.evidence.capture,
                                   comparison_key=item.capture.comparison_key)
        samples = case_data.samples if mode == "forecast" else ()
        summary = profile(item, safety=SAFE, forecasts=(ForecastInput(forecast_request, samples, tuple(case_data.phases)),))
    elif mode == "hypothetical":
        original, scenario = scenario_input()
        scenarios = (run_scenario(original, scenario),)
    elif mode == "conflict":
        extra = observation(serial=21)
        value = extra.evidence
        metrics = tuple(replace(row, value=110) if row.name == primary["metric"] else row for row in value.measurements)
        extra = replace(extra, capture=replace(extra.capture, evidence=replace(value, measurements=metrics, native=None)))
        summary = profile(item, safety=SAFE, additional=(extra,))
    elif mode == "invalidated":
        event = FeedbackEvent(1, now, authority)
        created = update_feedback(FeedbackState(), event, item.evidence, summary, now=now)
        invalidated = frozenset({primary["source_id"]})
        updated = update_feedback(created.state, replace(event, sequence=2, invalidated_evidence_ids=invalidated),
                                  item.evidence, summary, now=now)
        assert updated.state.invalidated_sources == invalidated
        assert all(not invalidated.intersection(row.candidate.evidence_ids) for row in updated.state.entries)
    adapted = build_envelope(
        item, summary, approval, now=now, authority=authority, authority_available=mode != "no_authority",
        scenarios=scenarios, invalidated=invalidated,
    )
    claims = tuple(expected_claim(case["id"], fact) for fact in specs)
    return adapted, authored_response(case, claims), claims
