"""Run from the checkout root: PYTHONPATH=backend:backend/tests python backend/tests/benchmark_five_movements.py"""

import argparse
import json
import platform
from dataclasses import replace
from statistics import median
from time import perf_counter_ns

from app.movement.unified_evidence import evaluate_offline
from five_movement_cases import cases, numeric_angle


def benchmark(iterations: int) -> dict:
    rows = []
    for case in cases():
        def evaluate(frames, **binding):
            return evaluate_offline(replace(case.binding, **binding), frames, coordinates="normalized")

        result = evaluate(case.frames)
        first = result.observations[0]
        event = next(phase.timestamp_ms for phase in first.phases if phase.phase == case.event)
        angular_error = abs(numeric_angle(result, case.metric) - case.angle)
        scaling = []
        deterministic = True
        period = case.frames[-1].timestamp_ms + case.frames[1].timestamp_ms - case.frames[0].timestamp_ms
        for factor in (1, 2, 4):
            frames = tuple(replace(frame, timestamp_ms=frame.timestamp_ms + repeat * period)
                           for repeat in range(factor) for frame in case.frames)
            expected = evaluate(frames)
            durations = []
            for _ in range(iterations):
                start = perf_counter_ns()
                sample = evaluate(frames)
                durations.append(perf_counter_ns() - start)
                deterministic &= sample == expected
            runtime = median(durations) / 1e6
            scaling.append({"frames": len(frames), "cycles": len(expected.observations),
                            "median_ms_per_clip": runtime, "median_us_per_input_frame": runtime * 1000 / len(frames)})
        missing = evaluate(tuple(replace(frame, left={}, right={}) for frame in case.frames))
        rejected = [evaluate(case.frames, view="front").reason, evaluate(case.frames, protocol="unregistered_v1").reason]
        rows.append({
            "movement": case.movement, "protocol": case.protocol, "angular_metric": case.metric,
            "expected_angle_degrees": case.angle, "absolute_angle_error_degrees": round(angular_error, 12),
            "event": case.event, "expected_event_ms": case.time, "observed_event_ms": event,
            "absolute_event_error_ms": abs(event - case.time),
            "expected_count": case.count, "observed_count": len(result.observations), "outcome": result.outcome,
            "available_metrics": list(result.available_metrics), "unavailable_metrics": list(result.unavailable_metrics),
            "missing_landmarks": {"outcome": missing.outcome, "reason": missing.reason},
            "rejection_reasons": rejected, "deterministic": deterministic, "scaling": scaling,
        })
    return {"schema_version": 1, "data": "synthetic_only", "python": platform.python_version(),
            "platform": f"{platform.system()} {platform.machine()}", "iterations_per_size": iterations, "movements": rows}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--iterations", type=int, default=30)
    args = parser.parse_args()
    if args.iterations < 1:
        parser.error("--iterations must be positive")
    print(json.dumps(benchmark(args.iterations), indent=2, allow_nan=False))
