"""Run from the root with PYTHONPATH=backend:backend/tests."""

import json
import platform
from collections import Counter
from math import sqrt
from statistics import fmean, median
from time import perf_counter_ns

from app.movement.precog import HORIZONS, MODELS, forecast
from precog_cases import PATTERNS, authored


def benchmark(iterations=20):
    rows = []
    for movement in range(5):
        for horizon in HORIZONS:
            for model in (None, *MODELS):
                errors = []
                paired = []
                runtimes = []
                abstentions = Counter()
                worse = []
                deterministic = True
                for pattern in PATTERNS:
                    case = authored(movement, pattern, horizon)
                    result = forecast(case.request, case.samples, case.phases, model=model)
                    for _ in range(iterations):
                        start = perf_counter_ns()
                        sample = forecast(case.request, case.samples, case.phases, model=model)
                        runtimes.append(perf_counter_ns() - start)
                        deterministic &= sample == result
                    if result.predicted is None:
                        abstentions[result.reason] += 1
                        continue
                    error = result.predicted - case.expected
                    errors.append(error)
                    persistence = forecast(case.request, case.samples, case.phases, model="persistence")
                    if persistence.predicted is not None:
                        baseline_error = abs(persistence.predicted-case.expected)
                        paired.append(baseline_error)
                        if abs(error) > baseline_error + 1e-10:
                            worse.append(pattern)
                rows.append({
                    "movement": case.request.capture.movement, "metric": case.request.metric,
                    "unit": result.unit, "horizon_ms": horizon, "model": model or "selected",
                    "cases": len(PATTERNS), "forecast_count": len(errors), "availability_rate": len(errors)/len(PATTERNS),
                    "abstention_rate": sum(abstentions.values())/len(PATTERNS), "abstention_reasons": dict(abstentions),
                    "mae": fmean(map(abs, errors)) if errors else None,
                    "rmse": sqrt(fmean(error**2 for error in errors)) if errors else None,
                    "signed_bias": fmean(errors) if errors else None,
                    "paired_persistence_mae": fmean(paired) if paired else None,
                    "worse_than_persistence_cases": worse, "median_runtime_us": median(runtimes)/1000,
                    "deterministic": deterministic,
                })
    return {"schema_version": 1, "data": "synthetic_only", "python": platform.python_version(),
            "platform": f"{platform.system()} {platform.machine()}", "iterations_per_case": iterations, "results": rows}


if __name__ == "__main__":
    print(json.dumps(benchmark(), indent=2, allow_nan=False))
