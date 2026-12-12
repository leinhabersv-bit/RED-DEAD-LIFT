"""Prepare or consume one approved synthetic Adaption inference on an isolated runner."""

import argparse
import asyncio
import os
from pathlib import Path
import re

from backend.app.ai_providers.config import ProviderConfigurationError, load_provider_configuration
from backend.app.ai_providers.reliability import ProviderExecutor, RequestBudget
from backend.app.integrations.adaption.provider import AdaptionCoachingProvider, CoachingInput, CoachingOption
from backend.app.integrations.transport import ProviderFailure
from backend.app.personalization.recommendation_schemas import FindingCode, PracticeLibrary
from backend.app.personalization.schemas import Movement


def smoke_context() -> CoachingInput:
    option = CoachingOption(finding_code=FindingCode.BILATERAL_ASYMMETRY, practice_id="supported_shallow_squat")
    library = PracticeLibrary.load(Path(__file__).resolve().parents[1] / "app/personalization/practice_library.json")
    if not any(
        item.id == option.practice_id and item.assessment_movement == Movement.SQUAT
        and option.finding_code in item.finding_codes for item in library.practices
    ):
        raise ValueError("Synthetic smoke pair is absent from the practice library.")
    return CoachingInput(task="recommend", language="en", movement=Movement.SQUAT, options=(option,))


def reserve_receipt(directory: Path, approval: str) -> None:
    if not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9_-]{0,79}", approval):
        raise ValueError("Use the approved receipt identifier.")
    with (directory / f"adaption-inference-{approval}.used").open("x", encoding="utf-8") as receipt:
        receipt.write("Reserved before send. Keep this receipt even if the outcome is unknown.\n")
        receipt.flush()
        os.fsync(receipt.fileno())


async def run(args: argparse.Namespace) -> int:
    context = smoke_context()
    if not (args.approval and args.receipts and args.expected_model):
        print("Live execution requires the inference approval ID, receipt directory and exact approved model.")
        return 2

    try:
        config = load_provider_configuration(only="adaption")
        settings = config.adaption
        if (config.environment != "development" or not settings.enabled or not settings.api_key
                or settings.model_id != args.expected_model or settings.organization_id):
            raise ProviderConfigurationError("Use the isolated runner and a credential scoped to the approved account and model.")
        executor = ProviderExecutor(budgets={"adaption": RequestBudget(max_requests=1)})
        provider = AdaptionCoachingProvider(settings, executor)
        reserve_receipt(args.receipts, args.approval)
    except FileExistsError:
        print("Inference approval already consumed. Provider attempts: 0.")
        return 2
    except (OSError, ValueError):
        print("Inference configuration or receipt reservation failed. Provider attempts: 0.")
        return 2

    try:
        await provider.infer(context, operation_id=f"smoke-{args.approval}")
    except ProviderFailure as error:
        observation = executor.availability(settings)
        status = observation.failure.http_status if observation.failure else None
        print(f"Live synthetic inference unverified ({error.code}). Attempts {observation.attempts}, HTTP {status or 'unknown'}.")
        print("Reconcile the consumed receipt before any new approval.")
        return 1
    latency = executor.availability(settings).latency_ms
    print(f"Verified live synthetic inference for the exact approved model. HTTP 200, one POST in {latency} ms.")
    return 0


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--live", action="store_true")
    parser.add_argument("--approval", help="Recorded inference approval ID from P5 or the account owner.")
    parser.add_argument("--receipts", type=Path, help="Pre-existing private receipt directory on the authorized runner.")
    parser.add_argument("--expected-model", help="Exact approved direct hosted model ID.")
    args = parser.parse_args()
    if not args.live:
        smoke_context()
        print("Prepared one synthetic pair for the Chat Completions smoke. Provider attempts: 0.")
        return 0
    return asyncio.run(run(args))


if __name__ == "__main__":
    raise SystemExit(main())
