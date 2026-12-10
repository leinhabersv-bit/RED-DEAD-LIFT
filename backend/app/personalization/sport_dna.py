import re
from collections.abc import Mapping

from .schemas import Classification, Movement, MovementCandidate, SportDNAResult, SportDNAStatus


DEFAULT_SPORT_MAPPINGS: Mapping[str, tuple[MovementCandidate, ...]] = {
    "football": (
        MovementCandidate(movement=Movement.RUNNING, explanation="Running reflects repeated strides during play."),
        MovementCandidate(movement=Movement.LUNGE, explanation="A lunge samples the split stance used when reaching for the ball."),
    ),
    "basketball": (
        MovementCandidate(movement=Movement.JUMP, explanation="Takeoff and landing are part of rebounding and shooting."),
        MovementCandidate(movement=Movement.SQUAT, explanation="The squat samples hip and knee bending used in a ready stance."),
    ),
    "badminton": (
        MovementCandidate(movement=Movement.LUNGE, explanation="A forward lunge resembles reaching for a low shuttle at the net."),
        MovementCandidate(movement=Movement.JUMP, explanation="Takeoff and landing occur in jump smashes."),
    ),
    "running": (
        MovementCandidate(movement=Movement.RUNNING, explanation="Running directly samples the runner's stride."),
        MovementCandidate(movement=Movement.LUNGE, explanation="A lunge offers a slower view of loading one leg in a split stance."),
    ),
    "cricket": (
        MovementCandidate(movement=Movement.RUNNING, explanation="Running reflects movement between wickets and in the field."),
        MovementCandidate(movement=Movement.SQUAT, explanation="A squat samples the lowering motion used when fielding a ground ball."),
    ),
    "weightlifting": (
        MovementCandidate(movement=Movement.SQUAT, explanation="Squatting resembles the receiving position used in a clean or snatch."),
        MovementCandidate(movement=Movement.DEADLIFT, explanation="The deadlift samples lifting from the floor through hip and knee extension."),
    ),
    "general_fitness": (
        MovementCandidate(movement=Movement.SQUAT, explanation="A squat samples lowering and standing up through the hips and knees."),
        MovementCandidate(movement=Movement.LUNGE, explanation="A lunge samples lowering and rising with one foot ahead of the other."),
    ),
    "non_athlete": (
        MovementCandidate(movement=Movement.SQUAT, explanation="A squat resembles the lowering and rising used when sitting in a chair."),
    ),
}

SPORT_ALIASES = {"soccer": "football", "non_athletes": "non_athlete"}


def sport_key(name: str) -> str:
    key = re.sub(r"[\s_-]+", "_", name.strip().casefold())
    return SPORT_ALIASES.get(key, key)


class SportDNA:
    def __init__(self, mappings: Mapping[str, tuple[MovementCandidate, ...]] = DEFAULT_SPORT_MAPPINGS):
        self._mappings = {sport_key(name): tuple(candidates) for name, candidates in mappings.items()}

    def select(self, classification: Classification, primary_sport: str | None) -> SportDNAResult:
        if classification == Classification.NON_ATHLETE:
            key = "non_athlete"
        elif not primary_sport:
            return SportDNAResult(
                status=SportDNAStatus.NO_SPORT_SELECTED,
                mapping_key=None,
                candidates=(),
                message="Choose a primary sport to see its prototype screening candidates.",
            )
        else:
            key = sport_key(primary_sport)

        candidates = self._mappings.get(key)
        if candidates is None:
            return SportDNAResult(
                status=SportDNAStatus.UNSUPPORTED_SPORT,
                mapping_key=None,
                candidates=(),
                message="The prototype has no screening candidates configured for this profile.",
            )

        return SportDNAResult(
            status=SportDNAStatus.MAPPED,
            mapping_key=key,
            candidates=candidates,
            message="For prototype screening design only.",
        )
