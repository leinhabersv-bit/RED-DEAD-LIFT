# SafeMove final integration checkpoint

The isolated `codex/p5-final-integration` branch starts at
`c8a9216580f1a6dc83a0ec32c4b91612ac0cedd0`. Main already contains Blocks C
and D and the exact P5 report privacy commit. The previous application-factory
conflict was resolved upstream. The one Block E-only commit
`999dd9f29c007996d8b6a35d7356a6cc21cde731` remains outside this checkout.
Its [hosted run](https://github.com/leinhabersv-bit/RED-DEAD-LIFT/actions/runs/49501873511)
has now passed all eight jobs. Git's merge simulation against this main
reported no conflict. No merge was performed.

## Verified synthetic path

`backend/tests/test_p5_trusted_flow.py` uses the existing authenticated review
factory configuration and the private server publisher. It exercises explicit
consent, issued capture references, duplicate publication, browser override
rejection, foreign-owner completion denial, trusted completion, stable report
IDs, and private PDF delivery on current and legacy routes. Existing
PostgreSQL tests cover expiry, Stop, withdrawal and safety revision changes.
The full HTTP harness runs real PostgreSQL RPCs and RLS against disposable
roles while HTTPX emulates Supabase Auth and PostgREST.

The public FastAPI app leaves the assessment-authority router unmounted. The
optional account Vercel entry point also leaves the review flag off. Preserve
both settings until integration and release approval. The public replay and
camera-only paths remain separate from trusted evidence issuance. Use the
loopback [mock development guide](MOCK_DEVELOPMENT.md) for a synthetic UI demo,
and the disposable backend test for the trusted pipeline. Label both
synthetic. Browser camera analysis and frozen P1 outputs require their own
approved producer-to-assessment mapping before they may create trusted scores.

## Integration and release gates

- P1 owns the producer provenance and measurement mapping to the approved
  squat protocol. Do not treat descriptive, speculative or absent-confidence
  evidence as a completed trusted result.
- P2 owns safety, scope of consent and trusted review. Block C and D are
  offline acceptance modules. Keep Block E outside the integration branch
  until the exact hosted gate or a separately approved equivalent is met.
- P3 owns authenticated capture handoff, Stop and receipt-based completion.
  P4 owns stale coaching and audio suppression and private report downloads.
  Bind pending responses to owner, attempt, request and authority revision.
- P5 must verify both fresh and migrated full Supabase stacks, including real
  Auth tokens, PostgREST exposure, RLS and service-role RPC access. Use only
  disposable synthetic accounts. PostgreSQL plus HTTP mocks does not satisfy
  that gate.
- Hosted CI must run on the resulting integration commit. Preview and
  production settings, exact CORS and Auth callback origins, tenant separation
  and environment-scoped secrets require P5 verification before deployment.
  Review preview automation before publication. No hosted credentials or builds
  were used here.
- Shared route registration, hosted accounts, hosted writes, deployment, live
  providers and production wearable ingestion require their applicable
  approvals. No merge to main is authorized.

## Local results

The default backend suite recorded 1,051 passes and 52 skips, including the
opt-in SQL flow. The new mounted path passed independently in both fresh and
upgrade PostgreSQL lanes. Each lane applied ten migrations, passed five SQL
suites, and recorded 40 pytest passes and one prefix-only skip. Contracts had
159 passes and generated bindings matched with 56 TypeScript fixtures checked.
Frontend lint, all 124 API/frontend tests and the production build passed
locally. These results describe local execution.


## Disposable Supabase Auth and PostgREST setup

The publication checkout has no Supabase CLI or Docker-compatible container
runtime available. Prepare this lane in a separate disposable directory with
the CLI, a running container engine, Python 3.13, PostgreSQL client tools, the
reviewed migration files and free loopback ports. Use locally issued
publishable and server-only keys and two synthetic email/password identities.
No hosted account, hosted database URL or production credentials are needed
for the local lane. Keep credentials and SMTP test messages outside Git.
[Supabase CLI setup](https://supabase.com/docs/guides/local-development/cli/getting-started)

1. **Fresh:** Initialize an unlinked project with `supabase init`, copy in the
   reviewed migrations, then run `supabase start` and
   `supabase db reset --local` in that disposable project. Verify the API and
   database endpoints point to loopback. Keep local Auth and PostgREST enabled.
2. **Upgrade:** In a separate disposable project, start from the agreed
   pre-consent-replay prefix through `20261214110000_squat_publication.sql`.
   Create the two synthetic accounts through local Auth and record synthetic
   legacy records and consent. Apply
   `20261214120000_assessment_consent_replay.sql` and
   `20261215090000_atomic_screening_alert.sql` in order against that local
   database without resetting it. Verify historical report IDs survive and the
   old grant and active authority no longer qualify.
3. Create or sign in two local password identities using the normal Auth flow.
   Use the local mail catcher when confirmation is enabled. Run the app factory
   with explicit local `SupabaseAccess` and `enable_assessment_authority=True`;
   keep the public entry point unchanged. Use account access tokens through
   the HTTP boundary and keep the writer and private publisher role
   server-side. A separate direct SQL publisher connection is required for
   the synthetic fixture.
4. Exercise consent, issue, Stop, expiry, withdrawal and a safety revision
   change. Verify duplicate publication is idempotent, the browser cannot
   supply evidence, and account B cannot read, complete or download account
   A's assessment. Verify current and legacy PDF routes return private
   no-store responses and unauthorized responses expose no bytes. Verify
   caller-role PostgREST access separately from privileged RPC access.
5. P3/P4 run browser acceptance against an approved disposable origin and
   configuration. Cover server-issued references, Stop, withdrawal, account
   changes, delayed guidance, audio cancellation and late PDF downloads.
   The current browser configuration rejects loopback Supabase origins, so
   browser testing needs approved test wiring or an approved isolated tenant.
   Keep the production origin checks in place.

Record the exact SHA, CLI/runtime versions, migration prefix, both results
and sanitized HTTP status codes. Do not link the disposable projects or pass a
remote database URL to reset commands.
[Supabase local migration workflow](https://supabase.com/docs/guides/local-development/cli-workflows)
