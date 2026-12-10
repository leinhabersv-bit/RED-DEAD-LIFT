# SafeMove database and adaptive screening

SAFE-GATE and ASPG are conservative prototypes for synthetic testing. A qualified healthcare professional must review the decision rules, movement restrictions, and escalation language before real-world use. A SAFE-GATE result offers no diagnosis or medical clearance, including when the status is `eligible`. The warning-sign prompts draw on public guidance. The thresholds and movement rules are prototype settings. [MedlinePlus emergency symptoms](https://medlineplus.gov/ency/article/001927.htm) · [NHS sprains and strains](https://www.nhs.uk/conditions/sprains-and-strains/)

## Setup

For a local synthetic demo without Supabase, set `SAFEMOVE_ENV=development` and `SAFEMOVE_ENABLE_MOCK=1`. From `backend/`, run `python -m uvicorn --factory app.main:create_app --host 127.0.0.1 --port 8000` with the project’s Python environment active. The demo uses a shared identity and an in-memory repository scoped to the app instance. Tests can inject a fresh repository and a separate identity.

For Supabase mode, set `SUPABASE_URL` to the project origin and `SUPABASE_PUBLISHABLE_KEY` to its publishable key. `SUPABASE_ANON_KEY` also accepts the legacy anon key. Pass the signed-in user's Supabase access token as `Authorization: Bearer <access_token>` to the profile, injury, pain, and screening endpoints. The backend verifies the token with Supabase Auth and uses the same token on Data API requests. It rejects anonymous accounts and privileged API keys. Partial configuration fails at startup. [Supabase Data API permissions](https://supabase.com/docs/guides/api/securing-your-api) · [Supabase row-level security](https://supabase.com/docs/guides/database/postgres/row-level-security)

## API

| Method and path | Response |
| --- | --- |
| `POST /api/safety/check` | A decision with `status`, `reason_codes`, `allowed_movements`, `restricted_movements`, `movement_restriction_reasons`, `explanation`, and `escalation_message`. |
| `POST /api/screening/generate` | The same decision under `safety`, plus a `movements` entry for every supported movement with its selection, reason codes, and explanation. |

Both endpoints use the same intake shape. This example represents affirmative confirmation of the saved injury history, no current relevant symptoms, answered red flags, and self-reported absence of a clearance requirement.

```json
{
  "injury_history_confirmed": true,
  "has_current_symptoms": false,
  "current_symptoms": [],
  "red_flags": {
    "chest_pain": false,
    "difficulty_breathing": false,
    "fainting_or_loss_of_consciousness": false,
    "new_numbness_or_weakness": false,
    "unable_to_bear_weight": false
  },
  "professional_clearance": {"status": "not_required"}
}
```

When symptoms are present, set `has_current_symptoms` to `true` and provide `region`, `intensity` from 1 to 10, and `progression` for each symptom. Use `null` or omit an unanswered red-flag response. For `cleared_with_restrictions`, provide `restricted_movements` using the supported movement IDs. The intake describes the current check. The backend reads the profile, saved injuries and recent pain records under the authenticated identity. Decisions return HTTP 200, malformed intake returns 422, and a data outage blocks generation with 503 unless a red flag in the submitted intake already warrants an urgent response. The OpenAPI schema lists all field values. [Local Swagger UI](http://127.0.0.1:8000/docs)

| Status | Default behavior |
| --- | --- |
| `eligible` | The full intake and stored history meet the prototype criteria. SPORT-DNA still determines which movements are relevant. |
| `caution` | Reduce the candidate set for applicable professional restrictions, mild localized pain, or some recovering injuries with self-reported clearance. |
| `consult` | Pause screening for missing or conflicting information, unresolved injuries, recorded denial or unspecified restrictions, recent pain intensity of 4 or above, and persistent or worsening symptoms. Users under 18 and cases with no available movements also pause. |
| `urgent` | Pause screening and provide urgent escalation for an affirmative red flag. An affirmative answer in the last 24 hours of pain logs also takes precedence over a negative intake answer. |

`SafetyRules` supports a stricter minimum age, lower consult intensity threshold, and longer pain-log review window. Checks are deterministic for the same intake, stored snapshot, and configuration. Any urgent or consult status removes all allowed movements. The only screening candidates are entries with `selected: true`. SPORT-DNA can propose squat, lunge, running, jump, and `deadlift`. The API marks the `deadlift` variant as `unloaded`, meaning an unloaded hip hinge. An unmapped sport returns explanations with every movement excluded. Neither endpoint accepts generated safety decisions or AI overrides, and both recheck safety on every request. Use `/api/screening/generate` for actionable candidates, since the Milestone 1 profile response shows the underlying SPORT-DNA mapping.

## Database

The first migration creates `user_profiles`, `injury_history`, and `pain_logs`. The second creates `assessment_sessions`, `movement_results`, `recommendations`, `practice_plans`, `progress_records`, `safety_alerts`, `reports`, and optional `device_records`. Records use database-generated UUIDs and timezone-aware timestamps. Ownership starts at `auth.users`. Composite foreign keys enforce the same owner along assessment, recommendation, and plan relationships. [Versioned migrations](../supabase/migrations)

Signed-in users can read their own rows and create profile, injury, and pain entries. They can update selected profile and injury fields. Generated records are read-only to signed-in users. The database validates that every recommendation references a session with a matching `eligible` or `caution` status. Screening endpoints return candidates and record applicable alerts when the server writer is configured. Assessment completion is a separate operation.

## Verification

Run `python -m pytest -q` from `backend/`. The P2 handover records the full backend and embedded PostgreSQL results, including tests for direct urgent flags, multi-day pain holds, verified database identities, and user isolation. [P2 readiness handover](P2_READINESS_HANDOVER.md) · [SQL authorization tests](../supabase/tests/authorization.sql)

Hosted verification is pending approval to apply the migrations to a designated test project. After approval, verify the migrations and security advisors there, run the authorization SQL against a disposable database, and exercise both API endpoints with two real Supabase users and an unauthenticated client. Confirm Data API grants and RPC exposure, signed-in requests and token rejection, ownership isolation, row persistence, and the exercise block for urgent and consult responses. No hosted database was modified for this milestone.
