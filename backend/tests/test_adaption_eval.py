from dataclasses import asdict, replace
from datetime import timedelta
import json
from uuid import UUID

import pytest

from app.movement.adapt_data import SyntheticApproval, build_envelope
from app.movement.adaption_eval import ReplayAdapter, ReplayResponse, count_decisions, evaluate, validate_output
from adaption_eval_cases import CORPUS, expected_claim, prepare_case
from test_intervene_edge import context


@pytest.mark.parametrize("case", CORPUS["cases"], ids=lambda case: case["id"])
def test_independently_authored_cases(case, monkeypatch):
    import socket

    def denied(*args, **kwargs):
        pytest.fail("Offline replay attempted network access")

    monkeypatch.setattr(socket, "create_connection", denied)
    monkeypatch.setattr(socket.socket, "connect", denied)
    prepared, replay, expected_claims = prepare_case(case)
    adapter = ReplayAdapter({case["id"]: replay})
    response = adapter.replay(prepared.envelope)
    now = prepared.envelope.evaluated_at
    result = evaluate(prepared, response, current=prepared, now=now)
    expected = case["expected"]
    assert prepared.envelope.authority.review_eligible is expected["authority_eligible"]
    assert bool(result.baseline) is expected["grounded_baseline"]
    assert result.disposition == expected["disposition"]
    assert (result.disposition == "provider_replay") is expected["accept_replay"]
    assert result.fallback_reason == expected["rejection"]
    assert result.coaching_authorized is result.assessment_authorized is False
    assert result.calibrated_confidence is None
    if expected["diagnostic"]:
        assert expected["diagnostic"] in prepared.envelope.unavailable
    assert result == evaluate(prepared, response, current=prepared, now=now)
    if expected["grounded_baseline"]:
        by_id = {fact.citation: fact for fact in prepared.envelope.facts}
        authored_facts = (*expected_claims, expected_claim(case["id"], CORPUS["sources"]["squat"])) if (
            case["setup"] == "hypothetical"
        ) else expected_claims
        assert set(by_id) == {claim["citation"] for claim in authored_facts}
        assert {item.citation for item in result.baseline} == set(by_id)
        for expected_fact in authored_facts:
            actual = by_id[expected_fact["citation"]]
            assert actual.value == pytest.approx(expected_fact["value"])
            for field in ("metric", "unit", "side", "classification", "definition_version", "reference_revision"):
                assert getattr(actual, field) == expected_fact[field]
            assert actual.ancestry == tuple(expected_fact["ancestry"])
    if not result.provider.rejected:
        assert tuple(entry.citation for entry in result.selected) == tuple(claim["citation"] for claim in replay.payload["claims"])
    else:
        assert result.selected == result.baseline
    assert all(entry.text for entry in result.selected)


def test_envelope_exports_only_case_aliases_and_approved_facts():
    prepared, _, (expected,) = prepare_case(CORPUS["cases"][0])
    exported = json.dumps(asdict(prepared.envelope), default=str)
    assert len(prepared.envelope.facts) == 1
    assert expected["citation"] in exported and expected["ancestry"][0] in exported
    for forbidden in ("left_landmarks", "raw_video", "00000000-0000-0000-0000-00000000000a",
                      "00000000-0000-0000-0000-000000000002", "access_token", "source_id", "display_text"):
        assert forbidden not in exported


def test_current_authority_and_evidence_rechecked_after_replay():
    case = CORPUS["cases"][0]
    prepared, replay, _ = prepare_case(case)
    envelope = prepared.envelope
    now = envelope.evaluated_at
    latest = replace(prepared, envelope=replace(envelope, authority=replace(envelope.authority, consent_revision=2)))
    changed = evaluate(prepared, replay, current=latest, now=now)
    assert changed.disposition == "deterministic_fallback"
    assert changed.fallback_reason == "authority_unavailable_or_stale"
    withheld = replace(latest, envelope=replace(latest.envelope, authority=replace(
        latest.envelope.authority, review_eligible=False, expires_at=None,
    )))
    result = evaluate(prepared, replay, current=withheld, now=now)
    assert result.disposition == "abstained" and not result.baseline
    expired = evaluate(prepared, replay, current=prepared, now=now+timedelta(minutes=1))
    assert expired.disposition == "abstained"


def test_fails_closed_on_bogus_numeric_types_and_duplicate_claims():
    prepared, replay, _ = prepare_case(CORPUS["cases"][0])
    now = prepared.envelope.evaluated_at
    claim = replay.payload["claims"][0]
    for value in (True, float("nan"), float("inf"), 10**2000, "100"):
        raw = ReplayResponse(replay.payload | {"claims": [claim | {"value": value}]})
        assert validate_output(prepared.envelope, raw, current=prepared.envelope, now=now).rejected[0].reason == "unsupported_value"
    duplicate = ReplayResponse(replay.payload | {"claims": [claim, claim]})
    result = evaluate(prepared, duplicate, current=prepared, now=now)
    assert result.fallback_reason == "duplicate_citation"
    assert len(result.provider.accepted) == 1
    assert result.disposition == "deterministic_fallback"


def test_request_requires_exact_synthetic_binding():
    item, summary, authority, edge = context()
    mismatched = replace(summary, capture_binding=replace(summary.capture_binding, attempt_id=UUID(int=42)))
    with pytest.raises(ValueError, match="approved_synthetic_binding_required"):
        build_envelope(item, mismatched, SyntheticApproval("synthetic-test", frozenset()),
                       now=edge.evaluated_at, authority=authority)


def test_scores_with_no_denominator_are_unavailable():
    counts = count_decisions(())
    assert counts.acceptance_precision is counts.rejection_recall is None
    counts = count_decisions(((True, True), (True, False), (False, True), (False, False)))
    assert counts.acceptance_precision == counts.rejection_recall == 0.5
    assert (counts.true_acceptance, counts.false_rejection, counts.false_acceptance, counts.true_rejection) == (1, 1, 1, 1)


def test_fallback_does_not_cross_subject_or_session():
    prepared, replay, _ = prepare_case(CORPUS["cases"][0])
    envelope = prepared.envelope
    for replacement in ({"subject": "different-subject"}, {"session": "different-session"}):
        current = replace(prepared, envelope=replace(envelope, **replacement))
        result = evaluate(prepared, replay, current=current, now=envelope.evaluated_at)
        assert result.disposition == "abstained"
        assert not result.baseline and not result.selected
