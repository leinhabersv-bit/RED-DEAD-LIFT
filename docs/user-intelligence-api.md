# SafeMove user intelligence API

Milestone 1 covers profiles, SPORT-DNA movement candidates, injury history, and pain logging with a body map. The request and response formats are provisional pending shared contract approval.

## Local setup

From `backend/`, run the following with the project's Python environment active.

```powershell
$env:SAFEMOVE_ENV = "development"
$env:SAFEMOVE_ENABLE_MOCK = "1"
python -m uvicorn --factory app.main:create_app --host 127.0.0.1 --port 8000
```

Set both switches to use the shared local demo identity with synthetic data. Its in-memory repository resets on restart. Without the demo switches or Supabase configuration, protected routes return 503. Supabase mode requires a signed-in user and persists these records. [Database and screening setup](database-and-screening.md) · [Synthetic request bodies](../backend/tests/fixtures/user_intelligence.json)

FastAPI publishes interactive documentation and the full field and enum definitions. [Swagger UI](http://127.0.0.1:8000/docs) · [OpenAPI JSON](http://127.0.0.1:8000/openapi.json)

## Endpoints

| Method and path | Success | Behavior |
| --- | --- | --- |
| `POST /api/profile` | `201` | Creates a profile and returns it with `id` and `sport_dna`. A second create returns `409`. |
| `GET /api/profile` | `200` | Returns the profile and current SPORT-DNA candidates. Returns `404` before profile creation. |
| `PATCH /api/profile` | `200` | Updates supplied fields and returns the full profile. Returns `404` before profile creation. |
| `POST /api/injury-history` | `201` | Adds an injury and returns the record with a UUID `id`. |
| `GET /api/injury-history` | `200` | Returns an array of injuries in creation order. An empty history returns `[]`. |
| `PATCH /api/injury-history/{injury_id}` | `200` | Updates supplied fields on the specified injury and returns the full record. An unknown UUID returns `404`. |
| `POST /api/pain` | `201` | Adds a pain record and returns it with a UUID `id` and server-generated UTC `recorded_at`. |
| `GET /api/pain` | `200` | Returns `records` and `body_map`, with record IDs grouped by body region and side. |

Send JSON for writes. PATCH accepts any subset of the corresponding create fields. An empty object returns the current record. A `422` validation error identifies the first invalid field. Feature errors use `{ "code": "validation_error", "message": "Invalid request field 'body.age'." }`. The other error codes are `not_found` (`404`) and `profile_already_exists` (`409`).

## Profile and SPORT-DNA

```json
{
  "classification": "athlete",
  "age": 26,
  "activity_level": "high",
  "primary_sport": "badminton",
  "training_experience": "intermediate",
  "training_days_per_week": 4,
  "fitness_goals": ["Build endurance", "Practice footwork"]
}
```

`classification` accepts `athlete` and `non_athlete`. Age is an integer from 1 to 120. Training frequency is an integer from 0 to 7 training days per week. `fitness_goals` accepts an empty array or up to 10 nonblank strings. Omit `primary_sport` on create or send `null` to leave it unspecified. Send `null` on PATCH to clear it.

The built-in mappings cover football (including `soccer`), basketball, badminton, running, cricket, weightlifting, general fitness, and non-athletes. The non-athlete classification selects its own mapping. The result has a `status`, `mapping_key`, `candidates`, and `message`. Each candidate contains a `movement` identifier and an `explanation`. Use these results for prototype screening design only.

| `sport_dna.status` | Result |
| --- | --- |
| `mapped` | Returns the configured mapping key and ordered candidates. |
| `no_sport_selected` | Returns `null` for the key and an empty candidate array for an athlete without a primary sport. |
| `unsupported_sport` | Preserves the entered sport on the profile and returns `null` for the key and an empty candidate array. |

The service uses the injectable `SportDNA` mapping. The default mapping and explanations live in [sport_dna.py](../backend/app/personalization/sport_dna.py).

## Injury history

Each record requires `region`, `injury_type`, `side`, `injury_date`, `recovery_status`, and `professional_clearance_status`. Use a `YYYY-MM-DD` calendar date on or before the current UTC date. `injury_type` is free text. The API stores the user's report of professional clearance. Injury and pain entries can be recorded before profile creation.

To update an injury, use its returned `id` in the PATCH path and send the fields to change, such as `{ "recovery_status": "recovered" }`.

## Pain records and body map

Each record requires `region`, `side`, `intensity`, `pain_type`, `duration_minutes`, `onset`, `progression`, `activity_related_symptoms`, and `red_flags`. `location_details` is optional. `intensity` accepts integers from 0 to 10, and `duration_minutes` accepts nonnegative integers. `activity_related_symptoms` requires `timing` and accepts optional `activity` and `symptoms` text.

The `red_flags` object requires these fields. Use JSON `true` or `false` for an answer and `null` for unknown. SAFE-GATE considers recent pain logs alongside a fresh intake. [Database and screening setup](database-and-screening.md) · [MedlinePlus emergency symptoms](https://medlineplus.gov/ency/article/001927.htm) · [NHS sprains and strains](https://www.nhs.uk/conditions/sprains-and-strains/)

- `chest_pain`
- `difficulty_breathing`
- `fainting_or_loss_of_consciousness`
- `new_numbness_or_weakness`
- `unable_to_bear_weight`

`GET /api/pain` returns full records and a `body_map` of `region → side → [record UUIDs]`. Both list newest timestamps first. A bilateral record appears under `bilateral`. An empty history returns `{ "records": [], "body_map": {} }`.

## Tests

Run `python -m pytest -q` from `backend/` with the project's Python environment active. The suite uses synthetic inputs and a fresh in-memory app for each user intelligence API test.
