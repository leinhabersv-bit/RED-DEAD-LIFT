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


def golden_squat_body():
    from math import cos, radians, sin

    angles = [160, 160, 143, 130, 101, 100, 113, 140, 160, 160, 160, 160]
    frames = []
    for index, angle in enumerate(angles):
        direction = radians(angle)
        frames.append({
            "timestamp_ms": 50 + index * 100,
            "aspect": 1.6,
            "joints": {
                "left_hip": {"x": 0.5, "y": 0.32, "visibility": 0.65},
                "left_knee": {"x": 0.5, "y": 0.5, "visibility": 1},
                "left_ankle": {"x": 0.5 + 0.18 * sin(direction) / 1.6,
                               "y": 0.5 - 0.18 * cos(direction), "visibility": 1},
                "right_hip": None, "right_knee": None, "right_ankle": None,
            },
        })
    return angles, {"movement": "squat", "view": "side", "samples": frames}


def test_replay_measure_squat_golden_payload_and_legacy_completion_timestamp():
    angles, body = golden_squat_body()
    with TestClient(app) as client:
        response = client.post("/api/replay/measure", json=body)
    assert response.status_code == 200
    assert response.headers["cache-control"] == "no-store"
    assert response.json() == {
        "samples": [
            {"timestamp_ms": 50 + index * 100, "values": {
                "knee_angle": angle, "left_knee_degrees": angle, "right_knee_degrees": None,
                "hip_height_pct": None, "knee_spacing_pct": None,
            }} for index, angle in enumerate(angles)
        ],
        "repetition_timestamps_ms": [850],
    }


def test_replay_measure_front_jump_preserves_image_metrics_and_null_angles():
    _, body = golden_squat_body()
    body.update(movement="jump", view="front")
    for frame in body["samples"]:
        for name, x, y in (("left_hip", 0.375, 0.5), ("right_hip", 0.625, 0.5),
                           ("left_knee", 0.375, 0.75), ("right_knee", 0.625, 0.75)):
            frame["joints"][name] = {"x": x, "y": y, "visibility": 0.65}
    with TestClient(app) as client:
        response = client.post("/api/replay/measure", json=body)
    assert response.status_code == 200
    assert response.json() == {
        "samples": [
            {"timestamp_ms": frame["timestamp_ms"], "values": {
                "knee_angle": None, "left_knee_degrees": None, "right_knee_degrees": None,
                "hip_height_pct": 50, "knee_spacing_pct": 25,
            }} for frame in body["samples"]
        ],
        "repetition_timestamps_ms": [],
    }


def test_replay_measure_preserves_exact_timestamp_error():
    _, short = golden_squat_body()
    _, duplicate = golden_squat_body()
    for index, frame in enumerate(short["samples"]):
        frame["timestamp_ms"] = index * 80
    duplicate["samples"][3]["timestamp_ms"] = duplicate["samples"][2]["timestamp_ms"]
    with TestClient(app) as client:
        for request in (short, duplicate):
            response = client.post("/api/replay/measure", json=request)
            assert response.status_code == 422
            assert response.json() == {"detail": "Use increasing timestamps spanning at least one second."}


def test_squat_phase_review_rejects_other_protocols_and_withholds_unstable_capture():
    _, body = golden_squat_body()
    with TestClient(app) as client:
        for change in ({"view": "front"}, {"movement": "jump"}, {"score": 100}):
            assert client.post("/api/replay/squat", json={**body, **change}).status_code == 422
        body["samples"][5]["aspect"] = 1.2
        response = client.post("/api/replay/squat", json=body)
        assert response.json()["reason"] == "unstable_aspect"
        assert response.json()["cycles"] == response.json()["repetition_timestamps_ms"] == []


def test_squat_phase_review_returns_only_observed_phase_times():
    from math import cos, radians, sin

    _, body = golden_squat_body()
    angles = [165, 165, 165, 140, 125, 100, 95, 100, 120, 140, 165, 165, 165]
    from copy import deepcopy
    body["samples"].append(deepcopy(body["samples"][-1]))
    for i, (frame, angle) in enumerate(zip(body["samples"], angles)):
        frame["timestamp_ms"] = i * 100
        frame["joints"]["left_ankle"].update(
            x=0.5 + 0.18 * sin(radians(angle)) / 1.6, y=0.5 - 0.18 * cos(radians(angle)))
    with TestClient(app) as client:
        response = client.post("/api/replay/squat", json=body)
    assert response.headers["cache-control"] == "no-store"
    data = response.json()
    assert data["reason"] is None and data["side"] == "left"
    assert data["cycles"] == [dict(setup_ms=0, descent_ms=300, bottom_ms=500, ascent_ms=800, completion_ms=1000)]
    assert data["repetition_timestamps_ms"] == [1000]


def test_squat_replay_prefers_better_tracked_near_right_leg_over_occluded_left():
    from math import cos, radians, sin

    angles = [165, 165, 165, 140, 125, 100, 95, 100, 120, 140, 165, 165, 165]
    frames = []
    for index, angle in enumerate(angles):
        direction = radians(angle)
        right_ankle = {
            "x": 0.5 + 0.18 * sin(direction) / 1.6,
            "y": 0.5 - 0.18 * cos(direction),
            "visibility": 0.96,
        }
        # Far left leg is visible briefly at start, then occluded mid-squat
        left_visible = index < 4
        frames.append({
            "timestamp_ms": index * 100,
            "aspect": 1.6,
            "joints": {
                "left_hip": {"x": 0.48, "y": 0.32, "visibility": 0.7 if left_visible else 0.2},
                "left_knee": {"x": 0.48, "y": 0.5, "visibility": 0.7 if left_visible else 0.2},
                "left_ankle": {"x": 0.48, "y": 0.68, "visibility": 0.7 if left_visible else 0.2},
                "right_hip": {"x": 0.5, "y": 0.32, "visibility": 0.96},
                "right_knee": {"x": 0.5, "y": 0.5, "visibility": 0.96},
                "right_ankle": right_ankle,
            },
        })
    body = {"movement": "squat", "view": "side", "samples": frames}
    with TestClient(app) as client:
        squat_res = client.post("/api/replay/squat", json=body)
        measure_res = client.post("/api/replay/measure", json=body)
    assert squat_res.status_code == 200
    data = squat_res.json()
    assert data["side"] == "right"
    assert data["reason"] is None
    assert data["repetition_timestamps_ms"] == [1000]
    assert all(s["values"]["knee_angle"] == s["values"]["right_knee_degrees"] for s in data["samples"])
    assert measure_res.status_code == 200
    assert measure_res.json()["repetition_timestamps_ms"] == [1000]
