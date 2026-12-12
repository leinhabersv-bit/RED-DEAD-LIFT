# SafeMove P2 database migration lineage

11 December 2026 · Local review · Additive sequence proposed for P5 approval

The three 20261209 migrations are the shared baseline. Their Git blob IDs and those of the two SQL assertion scripts match on `feat/personalization-safety` at `284a919498c8f9cda6e2a19fd707b6a23fd1dd4b` and `main` at `d5bbe66ab6a70a3960e7d5218f05bee35f9f1057`. The migration ledger of any hosted database was outside this review. P5's database SQL is a review-only proposal. The available contracts still identify the session/decision interface as draft, and P2's mapping records approval as pending. Treat `main` as the comparison point until P5 supplies the approved integration SHA and contract. [P5 migration plan](https://github.com/leinhabersv-bit/RED-DEAD-LIFT/blob/d5bbe66/docs/DATABASE_MIGRATION_PLAN.md) · [Contract guide](https://github.com/leinhabersv-bit/RED-DEAD-LIFT/blob/d5bbe66/contracts/API_CONTRACTS.md) · [P2 API audit](P2_API_CONTRACT_AUDIT.md)

## One migration sequence

| Order | Migration | Effect |
| --- | --- | --- |
| 1 | `20261209133303_safemove_user_intelligence.sql` | Creates the public profile, injury and pain tables, role grants, timestamp triggers and owner-only screening snapshot RPC. Blob `a95c46e81a3838f236fbf7a868d17a9ea5afa350`. |
| 2 | `20261209133308_safemove_assessments.sql` | Creates the public assessment/result and downstream tables, composite ownership FKs, read policies and writer grants. Depends on the timestamp trigger in step 1. Blob `7610e0e513eea27732ed446ad86cf689aeee96df`. |
| 3 | `20261209141125_safemove_longitudinal.sql` | Adds the completion fingerprint, numeric score precision, plan-optional practice rows, alert provenance/acknowledgement and the completion RPC. Blob `8e1f80fd6b6807b10a039214aa1c1b1c923d5cbf`. |
| 4 | Proposed `20261211130000_safemove_intake_foundation.sql` | Add protected intake revisions, ordered sports, versioned consent and explicit provenance. Extend the legacy schema with nullable compatibility fields and owner-leading paging indexes. Preserve legacy rows, IDs, dates, flags and timestamps. |
| 5 | Proposed `20261211130010_safemove_session_authority.sql` | Add server-owned screenings, decisions and sessions, using a distinct private relation where needed to keep legacy completion rows readable. Add owner/mode/session-bound references to intake, results and alerts, then validate FK constraints. |
| 6 | Proposed `20261211130020_safemove_scoped_writers.sql` | Add atomic writer RPCs and scoped page reads. Enable and force RLS on private relations and restrict grants before committing each migration. At the coordinated API cutover, revoke public-table write paths that would bypass consent, revision or idempotency checks. Verify the new routes and grants together before serving traffic. |

The proposed filenames reserve the relative order. Confirm that their versions follow every shipped migration on P5's integration base before adding the files. On a fresh installation apply 1–6 in order. On an installation with a verified applied prefix, apply its remaining suffix. Compare the ledger, checked-in migration bytes and actual schema/grants before proceeding. Missing ledger entries, gaps, checksum differences, or an independently installed P5 sketch require reconciliation with P5 before execution. Use forward repairs for released state.

Keep the legacy public tables as the source of existing records. P5's private-schema approach fits new authority and write-control relations. Copying the proposal's parallel profile, injury, pain and result tables into the migration directory would create competing sources of truth. Keep authoritative operations behind one writer path. Delay separate Storage provisioning until P5 has approved the private bucket and delivery boundary.

## Persistence, ownership and retry rules

| Area | Baseline and proposed verification |
| --- | --- |
| Profile and sport | `user_profiles` persists one profile per Auth user, including `primary_sport`. Profile and injury updates use a database timestamp trigger. Seed a legacy single sport, preserve it as the first ordered sport where present, and preserve the existing profile UUID and training data. Verify duplicate sport and position constraints, atomic replacement, and unchanged creation time. Use a server-issued profile revision for concurrency control. |
| Injury and pain | Existing injury dates are date-only and pain stores a recorded timestamp, duration in minutes and five nullable flags. Preserve those values, including null answers and fluctuating progression. Add distinct recorded, measured and occurred fields when the approved contract supplies their source. Backfill only facts supported by the row. Verify edits and reloads under A, B and anonymous access and UTC ordering including timestamps that tie. |
| Consent and provenance | Baseline has neither. Add append-only, versioned consent events scoped to owner and the approved applicable mode. Keep legacy consent effectively unknown and legacy provenance explicitly unresolved until verified. Legacy unknowns cannot authorize a session. Never infer consent or label existing rows real or synthetic from age or environment alone. Derive mode at a trusted boundary and reject mixed-mode references. Serialize intake and withdrawal against the same owner revision, and recheck current consent before issuing or using session authority. |
| Session and decision | Legacy completion rows contain a safety status and a caller-selected session UUID, without a decision relation or trusted analysis linkage. Preserve them as historical records. Proposed authority links bind owner and mode plus the expected session/movement where relevant. A pre-screen decision can have no session, and a session's current decision must match that specific session. Persist an intake revision, policy version, assessment/expiry times and status. A current hold, stopped session, expiry or a superseded revision blocks downstream activity. |
| Foreign keys and permissions | Existing movement, report, recommendation, plan, progress and session-linked alert relationships enforce owner scope. The recommendation link also binds safety status. New constraints should bind referenced owner and mode, and also session/movement where those are part of the link. Verify them as writer/admin as well as A/B. The legacy alert's polymorphic `evidence_id` has no FK. Use typed references for authoritative evidence. Existing completion EXECUTE is restricted to `service_role`, which also has broad DML on downstream tables. Keep private tables out of Data API exposure. Use only an explicitly authorized writer, with execute grants on named operations and table privileges scoped to their implementation. Reject anonymous sign-ins at the boundary and retain the database's anonymous-claim predicate. |
| Auth and clients | P5 documents `CurrentUser`, `scoped_supabase`, `require_owner` and `privileged_operation`. Reuse those at integration, deriving the owner from verified context and looking up resources within that owner. The feature branch currently uses a separate `get_user_data_access` adapter. P5's shared verifier does not carry the anonymous flag in its returned user object, so confirm the permanent-account check before authorizing any bypass-RLS write. [P5 auth guide](https://github.com/leinhabersv-bit/RED-DEAD-LIFT/blob/d5bbe66/docs/AUTHENTICATION.md) |
| History | The legacy snapshot aggregates all injuries and all pain after a supplied time. The HTTP repository follows offsets until exhaustion. Use owner/mode-leading keyset indexes and an immutable timestamp plus ID tie-breaker. Bind cursors to owner, mode, route and filters, and fetch at most limit + 1. The draft lists default 20 and range 1–100. Bound the safety snapshot separately. Use indexed summaries or an explicit incomplete-evidence hold on overflow so a page cap cannot hide a safety signal. |
| Retries | Legacy profile create conflicts and injury/pain creates can duplicate. Where the approved contract requires a key, use a unique owner/mode/operation/key receipt and a canonical request fingerprint. Persist receipt and domain changes together. Same key and same request returns the original IDs, timestamps and approved result after rechecking current access. Same key with changed payload conflicts. Verify concurrent same-key requests, independent users/operations, a lost response after commit, and retry after a transaction abort. Keep receipts free of raw request bodies. |

### Atomicity

`longitudinal.sql` calls completion twice and checks a single session, two results and one alert. It forces a check violation in the second result and asserts that the parent session was rolled back. The current RPC also uses `ON CONFLICT (id) DO NOTHING` for the alert after inserting the session and results. A pre-existing alert ID can therefore make completion return success while omitting the intended alert. In the additive writer, accept a conflict only when the stored row is the exact receipt for the same owner, session and event. Otherwise raise and roll back. Exercise a conflicting alert in addition to the existing result failure, and assert the before/after counts and links across all touched tables.

On the new intake transaction, inject failure after the profile, sport or consent write and before recording the receipt. Verify unchanged legacy values and zero partial rows. Repeat with a fresh connection after simulating response loss on a committed request. Verify a single durable intake and the exact same receipt. Race withdrawal against intake/screening and force both lock orderings. Check that a withdrawn or superseded decision grants no activity.

## Commands and observed results

| Command | Result |
| --- | --- |
| `git status --short --branch` from `D:\Projects\Unscripted`, then from `SafeMove` | The parent is outside Git. SafeMove was on the assigned branch with a pre-existing edit to `docs/P2_API_CONTRACT_AUDIT.md`. |
| `git ls-remote --heads origin` | GitHub DNS failed from PowerShell. GitHub's connector compared `main...feat/personalization-safety`: P2 was one ahead and 81 behind, merge base `83520535ee137d5b728589c4c5c6aea96e23c19c`. |
| `git ls-files -s supabase` and GitHub file reads at the pinned main SHA | All three migration blobs and both assertion blobs match. Authorization blob `ac52b31443aefce74559081e77004903fb63be70`. Longitudinal blob `415ec2deab4fc755c88c743de4ec2060a1ef4c5b`. |
| `.\.venv\Scripts\python.exe --version` | Python 3.13.15. |
| `..\.venv\Scripts\python.exe -m pytest -q tests/test_supabase_repository.py -k 'mismatched_identity or privileged_api_keys'` from `backend` | 3 passed, 8 deselected, one Starlette TestClient deprecation warning. These are adapter checks. |
| `Get-Command docker,podman,supabase,psql,postgres,pg_ctl -ErrorAction SilentlyContinue` and `wsl --list --verbose` | No matching database/client/container executables on PATH. WSL reported it was not installed. |
| `npm view @electric-sql/pglite@0.6.3 version --fetch-retries=0 --fetch-timeout=6000` | ENOTFOUND for the package registry. No local PGlite package was found. |

The SQL suite was inspected but was not rerun in this workspace. The prior handover records three migrations and two SQL scripts passing in PGlite with emulated Auth roles. It does not establish a current PostgreSQL, PostgREST, Supabase Auth or Storage result. [Prior handover](P2_READINESS_HANDOVER.md)

## Disposable Supabase verification

Run from a separate, unlinked scratch checkout with P5's approved CLI, container runtime and local config. Set `$env:PGHOST`, `$env:PGPORT`, `$env:PGDATABASE` and `$env:PGUSER` for the disposable loopback database. Supply its local password without echoing credentials. Use synthetic fixtures only. These commands are pending.

```powershell
supabase init # omit when P5's local config is present
supabase start
supabase db reset --local --no-seed
supabase migration list --local
psql -X -v ON_ERROR_STOP=1 -f supabase/tests/authorization.sql
psql -X -v ON_ERROR_STOP=1 -f supabase/tests/longitudinal.sql
supabase db reset --local --version 20261209141125 --no-seed
# Load committed synthetic baseline rows for A and B in this disposable database.
supabase migration up --local
supabase migration list --local
# Execute the approved additive SQL assertions and compare fresh/upgrade results.
supabase stop
```

Run once with a full clean reset and once with legacy fixtures inserted at version 3 before advancing. Compare IDs, row values, timestamps, FK validity, policy/grant inventory and migration versions. Existing assertions insert synthetic Auth users and set simulated JWT claims in a transaction that rolls back. Run them on the empty reset lane before adding committed fixtures. Test real local Auth-issued A and B JWTs, signed-out requests and Supabase anonymous sign-in through the Data API and app. Role assertions alone cannot prove the gateway's API key, JWT and schema routing. Verify the flags with the chosen CLI version, since the unlinked local database is the default in newer versions. [Supabase CLI](https://supabase.com/docs/reference/cli/supabase-db-reset)

## Hosted verification checklist

- [ ] P5 pins the approved base, contract, writer boundary and staging project. Record the ledger and compare the live catalog with the expected prefix. Test backup/restore and the forward-repair procedure before authorizing a staging apply.
- [ ] Confirm RLS, role grants, function ACLs and search paths, protected schema exposure and effective privileges for `PUBLIC`, `anon`, `authenticated` and the writer. Exercise both direct gateway calls and application calls.
- [ ] Create permanent synthetic A and B accounts and test signed-out plus anonymous sign-in. Verify own reads/writes, foreign UUID denial, owner and mode FK violations, and denial of direct writes to results and protected state.
- [ ] Validate round trips for legacy and new profile/sport/injury/pain, UTC timestamps, consent grant and withdrawal, mode isolation, stale/foreign IDs, stopped sessions and authoritative alert/result linkage.
- [ ] Validate limits and owner/filter-scoped cursors under identical timestamps and intervening inserts. Check that bounds on the safety snapshot produce an explicit hold if evidence cannot be resolved.
- [ ] Verify same-key retries and conflicts, independently scoped keys, injected partial writes, post-commit response loss, withdrawal races and alert ID collision. Record status and row counts using synthetic IDs and redacted logs.
- [ ] If P5 enables Storage, verify the private bucket, report ownership, short-lived access, expiration and object deletion. Verify credentials and health payloads stay out of logs. Record the exact deployed SHA, versions, test results and P5 sign-off before rollout.
