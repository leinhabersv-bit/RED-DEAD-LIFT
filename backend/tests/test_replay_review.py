from fastapi.testclient import TestClient

from app.main import app


def test_replay_review_rejects_invalid_timestamps_and_extra_data():
    client = TestClient(app)
    values = dict.fromkeys(("knee_angle", "left_knee_degrees", "right_knee_degrees", "hip_height_pct", "knee_spacing_pct"))
    first = {"timestamp_ms": 80, "values": values}
    invalid = (
        first,
        {"timestamp_ms": 160, "values": {**values, "hip_height_pct": 101}},
        {"timestamp_ms": 160, "values": {**values, "knee_angle": "90"}},
        {"timestamp_ms": 160, "values": values, "landmarks": []},
    )
    for sample in invalid:
        assert client.post("/api/replay/review", json={"samples": [first, sample]}).status_code == 422
