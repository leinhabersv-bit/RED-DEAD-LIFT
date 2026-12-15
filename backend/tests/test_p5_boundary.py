"""P5 offline integration checks. No DB credentials or live capture inputs."""
import json
from contextlib import contextmanager
from datetime import UTC, datetime, timedelta
from uuid import uuid4

import pytest
from fastapi.testclient import TestClient

from app.main import app
from app.personalization.assessment_authority import CaptureAuthority
from p5_fixture_worker import prepare_fixture


@pytest.mark.parametrize("movement", ["squat", "lunge", "running", "jump", "deadlift"])
def test_replay_cannot_issue_authority(movement):
    joints = dict.fromkeys(f"{side}_{joint}" for side in ("left", "right")
                           for joint in ("hip", "knee", "ankle"))
    body = {"movement": movement, "view": "side", "samples": [
        {"timestamp_ms": i * 100, "aspect": 1.6, "joints": joints} for i in range(12)
    ]}
    route = "/api/replay/squat" if movement == "squat" else "/api/replay/measure"
    with TestClient(app) as client:
        response = client.post(route, json=body)
        assert response.status_code == 200
        assert response.headers["cache-control"] == "no-store"
        assert response.json()["repetition_timestamps_ms"] == []
        assert set(response.json()) <= {"samples", "repetition_timestamps_ms", "cycles", "side", "reason"}
        for name, value in (("confidence", 1), ("score", 99), ("source", "p1_session_capture"),
                            ("analysis_id", str(uuid4())), ("attempt_id", str(uuid4()))):
            assert client.post(route, json={**body, name: value}).status_code == 422


def authority():
    return CaptureAuthority(session_id=uuid4(), safety_decision_id=uuid4(), attempt_id=uuid4(),
                            movement="squat", variant="unloaded", protocol="bodyweight_v1",
                            data_mode="synthetic", provenance="synthetic_fixture",
                            expires_at=datetime.now(UTC) + timedelta(minutes=1))


@pytest.mark.parametrize("case", ["trusted", "abstained", "low_confidence", "missing_findings"])
def test_private_fixture_retry(case):
    job = prepare_fixture(uuid4(), authority(), case)
    calls = []
    receipt_id = uuid4()
    published_at = datetime.now(UTC)

    class Connection:
        def execute(self, statement, params):
            assert "safemove_evidence.publish_synthetic_squat" in statement
            calls.append(params)
            return self

        def fetchone(self):
            user, payload = calls[-1]
            row = json.loads(payload)
            assert str(user) == row["user_id"]
            assert row["source"] == "synthetic_fixture"
            if case == "abstained":
                assert row["score"] is row["confidence"] is None
            return ({**{key: row[key] for key in ("analysis_id", "session_id", "attempt_id",
                                                  "safety_decision_id", "data_mode")},
                     "receipt_id": receipt_id, "published_at": published_at},)

    @contextmanager
    def transaction():
        yield Connection()

    assert job(transaction) == job(transaction)
    assert len(calls) == 2 and calls[0] == calls[1]


def test_wrong_receipt_aborts_before_commit():
    job = prepare_fixture(uuid4(), authority(), "trusted")
    committed = []

    class Connection:
        def execute(self, statement, params):
            return self

        def fetchone(self):
            return (dict(session_id=uuid4(), safety_decision_id=uuid4(), attempt_id=uuid4(),
                         analysis_id=uuid4(), data_mode="synthetic", receipt_id=uuid4(),
                         published_at=datetime.now(UTC)),)

    @contextmanager
    def transaction():
        yield Connection()
        committed.append(True)

    with pytest.raises(ValueError, match="receipt"):
        job(transaction)
    assert not committed


def test_reject_unapproved_inputs():
    issued = authority()
    with pytest.raises(ValueError):
        prepare_fixture(uuid4(), issued, "browser")
    with pytest.raises(ValueError):
        prepare_fixture(uuid4(), issued.model_copy(update={"protocol": "side_unloaded_squat_v1"}), "trusted")
    with pytest.raises(ValueError):
        prepare_fixture(uuid4(), issued.model_copy(update={"expires_at": datetime.now(UTC)}), "trusted")
