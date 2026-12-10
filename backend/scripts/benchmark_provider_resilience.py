"""Measure local provider overhead and cancellation using in-memory responses."""

import argparse
import asyncio
from collections.abc import Awaitable, Callable
from statistics import median, quantiles
from time import perf_counter_ns

import httpx
from pydantic import SecretStr

from backend.app.ai_providers.config import ProviderSettings
from backend.app.ai_providers.readiness import check_catalog
from backend.app.ai_providers.reliability import ProviderExecutor


async def sample(operation: Callable[[], Awaitable[object]], count: int) -> list[float]:
    for _ in range(50):
        await operation()
    measurements = []
    for _ in range(count):
        start = perf_counter_ns()
        await operation()
        measurements.append((perf_counter_ns() - start) / 1_000)
    return measurements


def report(label: str, values: list[float]) -> None:
    p95 = quantiles(values, n=100, method="inclusive")[94]
    print(f"{label}: n={len(values)} median={median(values):.2f} us p95={p95:.2f} us")


async def run(iterations: int, cancellations: int) -> None:
    settings = ProviderSettings("adaption", True, SecretStr("benchmark-fixture"), max_retries=0)
    executor = ProviderExecutor()
    response = httpx.Response(200, json={"object": "list", "data": [{"id": "fixture_model"}]})
    transport = httpx.MockTransport(lambda _: response)

    async def reply() -> httpx.Response:
        return response

    async def execute() -> None:
        result = await executor.execute(settings, reply, lambda _: True)
        assert result.ok and result.observation.attempts == 1

    async def catalog() -> None:
        result = await check_catalog(settings, executor, transport=transport)
        assert result.ok and result.value is not None and result.value.model_count == 1

    print("In-memory benchmark. No provider or network traffic.")
    report("direct async callback", await sample(reply, iterations))
    report("executor plus admission and metrics", await sample(execute, iterations))
    report("MockTransport catalog and JSON validation", await sample(catalog, iterations))

    durations = []
    for _ in range(cancellations):
        started = asyncio.Event()

        async def blocked() -> httpx.Response:
            started.set()
            await asyncio.Event().wait()
            raise AssertionError("Expected cancellation")

        task = asyncio.create_task(executor.execute(settings, blocked, lambda _: True))
        await started.wait()
        start = perf_counter_ns()
        task.cancel()
        try:
            await task
        except asyncio.CancelledError:
            durations.append((perf_counter_ns() - start) / 1_000)
        else:
            raise AssertionError("Cancellation did not propagate")
    report("in-flight cancellation propagation", durations)
    assert executor.metrics("adaption").counters["cancellations"] == cancellations


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--iterations", type=int, default=2000)
    parser.add_argument("--cancellations", type=int, default=250)
    args = parser.parse_args()
    if not (2 <= args.iterations <= 100_000 and 2 <= args.cancellations <= 10_000):
        parser.error("Use 2–100000 iterations and 2–10000 cancellations.")
    asyncio.run(run(args.iterations, args.cancellations))


if __name__ == "__main__":
    main()
