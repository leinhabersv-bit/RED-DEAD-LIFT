# P5 disposable database acceptance, 2026-12-15

Base 960133b88bc5c11fdad3c08a9c049acf5f223ac8 plus local P5 tests and migration 10.
No C/D snapshot, hosted access, real records or provider calls. Local PostgreSQL
used simulated Auth roles and claims for the SQL and pytest runs. Separate API
runs used GoTrue, PostgREST and a local gateway with synthetic users and a
test-only loopback settings override for the shared verifier.

## Migration order and recovery

Use the ten SQL files under supabase/migrations in ascending timestamp order,
each transactionally. Check the ledger and existing role names before applying.
Start with user intelligence, assessments, longitudinal history, trusted squat
and report IDs. Continue with consent, authority, private publication,
consent replay and atomic screening alerts. Pause legacy writers before publication. The publisher role is
cluster-wide and requires a separately provisioned least-privilege worker.
The upgrade seeded a report after file five and legacy authority after file seven.
The report ID survived. The old session was revoked and consent became unknown.
Require fresh consent. Never reactivate revoked sessions on application rollback.
Keep a verified pre-change backup, pause writes on failure and prefer a reviewed
forward correction. Rolling back application code alone cannot restore old grants
or reconstruct missing alert content.

## Results and limits

Fresh and upgraded databases each passed authorization, longitudinal, trusted squat,
report and atomic screening alert SQL suites and 891 backend tests. The single excluded prefix-only test
passed separately after migration seven. Includes concurrent publication, withdrawal,
revision changes, rollback, retry and private publisher permission checks.
The API run required UTC database timezone for raw PostgREST timestamp assertions.
Two permanent users and an anonymous user exercised profile isolation, consent replay,
withdrawal, Stop, private PDFs, history pagination and direct RPC denials.
Authority routes were mounted explicitly for review. Shared identity accepts a
valid anonymous token, while profile access returns 403 and RLS hides rows.
Keep a permanent-account check before privileged actions. Repeating a pain POST
creates a second entry. Avoid automatic retries. Local HS256 tokens were verified.
JWKS rotation was covered by test keys only. Hosted key rotation, storage policies,
full historical adherence over PostgREST and actual worker-login provisioning
remain unverified. PDFs were streamed directly.

## P2 review required before cutover

With service_role call safemove_complete_assessment for two distinct synthetic
owners and sessions with separate movement rows but the same screening alert ID.
After migration nine, the second call returned HTTP 204. Owner B had one session,
one movement and zero alerts. The old alert insert ignored ID conflicts. Direct browser
access returned 403. FastAPI uses safemove_complete_trusted_squat which separately
checks the alert and rolls back on mismatch. Keep that wrapper intact.

[Migration 10](../supabase/migrations/20261215090000_atomic_screening_alert.sql) replaces only
the generic writer. CREATE OR REPLACE preserves the existing grants. No historical
migration or trusted wrapper changed. Review with P2 before integration.

The [regression suite](../supabase/tests/atomic_screening_alert.sql) reproduced
silent loss at migration nine and passed after ten. Run it with psql -X -v
ON_ERROR_STOP=1 -f supabase/tests/atomic_screening_alert.sql against a disposable
target only. It rolls back synthetic rows. Both database paths passed all five SQL
suites. The separate UTC Auth and PostgREST run applied only repository migrations.
A collision returned 409 and left no partial session or movement. A corrected
request succeeded and its retry preserved the report ID and exactly one alert.

Before rollout, audit past completions against expected alerts. The migration
prevents new collisions from committing partial writes. It cannot recover lost
alerts. If verification fails, pause completion writes and investigate before
resuming. Reverting to the earlier writer would reintroduce silent loss.
