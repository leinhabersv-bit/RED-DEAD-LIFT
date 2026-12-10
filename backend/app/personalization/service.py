from datetime import UTC, datetime
from uuid import UUID, uuid4

from .repository import UserIntelligenceRepository
from .schemas import (
    BodyRegion,
    InjuryCreate,
    InjuryRecord,
    InjuryUpdate,
    PainCreate,
    PainHistory,
    PainRecord,
    ProfileCreate,
    ProfileRecord,
    ProfileResponse,
    ProfileUpdate,
    Side,
)
from .sport_dna import SportDNA


class RecordNotFoundError(Exception):
    pass


class ProfileAlreadyExistsError(Exception):
    pass


class UserIntelligenceService:
    def __init__(self, repository: UserIntelligenceRepository, sport_dna: SportDNA):
        self._repository = repository
        self._sport_dna = sport_dna

    def create_profile(self, user_id: UUID, data: ProfileCreate) -> ProfileResponse:
        record = self._repository.add_profile(user_id, ProfileRecord(id=uuid4(), **data.model_dump()))
        if record is None:
            raise ProfileAlreadyExistsError("A profile already exists for this user.")
        return self._profile_response(record)

    def get_profile(self, user_id: UUID) -> ProfileResponse:
        record = self._repository.get_profile(user_id)
        if record is None:
            raise RecordNotFoundError("Profile has not been created.")
        return self._profile_response(record)

    def update_profile(self, user_id: UUID, changes: ProfileUpdate) -> ProfileResponse:
        record = self._repository.update_profile(user_id, changes)
        if record is None:
            raise RecordNotFoundError("Profile has not been created.")
        return self._profile_response(record)

    def _profile_response(self, record: ProfileRecord) -> ProfileResponse:
        sport_dna = self._sport_dna.select(record.classification, record.primary_sport)
        return ProfileResponse(**record.model_dump(), sport_dna=sport_dna)

    def add_injury(self, user_id: UUID, data: InjuryCreate) -> InjuryRecord:
        record = InjuryRecord(id=uuid4(), **data.model_dump())
        return self._repository.add_injury(user_id, record)

    def list_injuries(self, user_id: UUID) -> tuple[InjuryRecord, ...]:
        return self._repository.list_injuries(user_id)

    def update_injury(self, user_id: UUID, injury_id: UUID, changes: InjuryUpdate) -> InjuryRecord:
        record = self._repository.update_injury(user_id, injury_id, changes)
        if record is None:
            raise RecordNotFoundError("Injury record was not found.")
        return record

    def add_pain(self, user_id: UUID, data: PainCreate) -> PainRecord:
        record = PainRecord(id=uuid4(), recorded_at=datetime.now(UTC), **data.model_dump())
        return self._repository.add_pain(user_id, record)

    def get_pain_history(self, user_id: UUID) -> PainHistory:
        records = tuple(sorted(
            self._repository.list_pain(user_id), key=lambda record: record.recorded_at, reverse=True
        ))
        body_map: dict[BodyRegion, dict[Side, list[UUID]]] = {}
        for record in records:
            region = body_map.setdefault(record.region, {})
            region.setdefault(record.side, []).append(record.id)
        return PainHistory(records=records, body_map=body_map)
