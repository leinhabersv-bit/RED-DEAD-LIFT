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


def test_measurement_uses_joint_coordinates_and_withholds_low_visibility():
    client = TestClient(app)
    hip = {"x": 0.4, "y": 0.2, "visibility": 0.99}
    knee = {"x": 0.4, "y": 0.5, "visibility": 0.99}
    ankle = {"x": 0.7, "y": 0.5, "visibility": 0.99}
    joints = {
        "left_hip": hip, "left_knee": knee, "left_ankle": ankle,
        "right_hip": None, "right_knee": None, "right_ankle": None,
    }
    body = {"movement": "running", "view": "side", "samples": [
        {"timestamp_ms": index * 100, "aspect": 1.6, "joints": joints}
        for index in range(12)
    ]}
    body["samples"][-1]["joints"] = {**joints, "left_ankle": {**ankle, "visibility": 0.3}}
    response = client.post("/api/replay/measure", json=body)
    assert response.status_code == 200
    measured = response.json()
    assert measured["samples"][0]["values"]["left_knee_degrees"] == 90
    assert measured["samples"][0]["values"]["right_knee_degrees"] is None
    assert measured["samples"][-1]["values"]["left_knee_degrees"] is None
    assert measured["repetition_timestamps_ms"] == []


def test_squat_count_requires_a_cycle_with_continuous_tracking():
    from app.movement.replay_review import squat_repetitions
    from app.schemas.contracts import ReplaySample, ReplayValues

    def samples(angles):
        return [
            ReplaySample(timestamp_ms=index * 100, values=ReplayValues(
                knee_angle=angle, left_knee_degrees=None, right_knee_degrees=None,
                hip_height_pct=None, knee_spacing_pct=None,
            ))
            for index, angle in enumerate(angles)
        ]

    cycle = [160, 160, 143, 130, 101, 100, 113, 140, 160, 160]
    assert squat_repetitions(samples(cycle)) == [800]
    assert squat_repetitions(samples([*cycle[:6], None, *cycle[7:]])) == []
