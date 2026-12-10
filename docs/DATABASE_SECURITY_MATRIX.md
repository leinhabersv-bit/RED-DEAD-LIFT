# SafeMove database security matrix

**Milestone 7C · P2 review proposal**

The [architecture](DATABASE_ARCHITECTURE.md) defines storage shape and owner
relationships. The [migration plan](DATABASE_MIGRATION_PLAN.md) contains the
SQL sketch and validation cases. This matrix describes intended policy
behavior. It is a design until P2 implements and tests it.

## Roles and authorization

- `anon`, `PUBLIC`, and authenticated requests without a verified subject
  have no personal-data grants or policies. A browser publishable key alone
  does not establish a user identity. Current mock credentials are local
  fixtures and have no authority over any real database.
- `authenticated` is the database role for verified Supabase user requests.
  Read policies compare each row's owner with `(select auth.uid())`.
  The profile is visible only while deletion is inactive. Children require
  the owner's visible profile through a nonrecursive subquery. FastAPI scopes
  ordinary queries using its verified caller token and treats client IDs as
  lookups. P2 must verify that the exact JWT/role reaching PostgreSQL matches
  the backend identity. [SafeMove authentication](AUTHENTICATION.md) ·
  [Supabase RLS](https://supabase.com/docs/guides/database/postgres/row-level-security)
- RLS and grants are separate gates. Force RLS on personal tables, avoid
  unscoped grants, project explicit read columns, and apply every same-owner
  foreign key even for trusted writers. Table owners and roles with
  `BYPASSRLS` warrant independent controls and tests. A service-role call
  is therefore unsuitable for an ordinary user route.
  [PostgreSQL row security](https://www.postgresql.org/docs/current/ddl-rowsecurity.html)
- The proposed schema starts unexposed. Platform permissions such as Realtime,
  Storage, functions, exported views, and schema exposure require separate
  checks. Leave personal tables out of Realtime publications by default.
  Keep internal privileged routines outside exposed schemas, remove default
  execute grants, and review any definer routine's fixed search path, explicit
  actor checks, grants, and lack of caller-controlled dynamic SQL.

## Personal-data policies

The table applies to **ordinary authenticated callers** after the reviewed
release gate. `Own` requires the row's subject and a visible profile.
`Deny` means neither a matching policy nor a direct operation grant is
provided. The SQL proposal includes no direct UPDATE or DELETE grants.

| Table | SELECT | INSERT | UPDATE | DELETE | Trusted writer scope |
| --- | --- | --- | --- | --- | --- |
| `profiles` | Own, public-facing columns only | Deny | Deny | Deny | Bootstrap and edit own profile through the approved transaction. Privacy control columns reserved for the privacy workflow. |
| `profile_sports` | Own | Deny | Deny | Deny | Replace ordered entries atomically with approved profile changes. |
| `consent_events` | Own | Deny | Deny | Deny | Append current-policy events for the verified subject. Preserve historical evidence per approved policy. |
| `injuries` | Own | Own append with current consent, only if approved | Deny | Deny | Direct append is optional. Corrections, access requests, and erasure use the reviewed service. |
| `pain_assessments` | Own | Own append with current consent, only if approved | Deny | Deny | Direct append is optional. No rewriting recorded measurements. |
| `wearable_summaries` | Own | Deny | Deny | Deny | Validated import for a consenting user. No provider access token or device identifier in these rows. |
| `safety_decisions` | Own | Deny | Deny | Deny | Append authoritative decision and any required alert in one transaction. |
| `assessment_sessions` | Own | Deny | Deny | Deny | Create only permitted movements and execute approved lifecycle transitions. |
| `movement_baselines` | Own | Deny | Deny | Deny | Create immutable baseline revisions from approved same-owner sources. |
| `baseline_sources` | Own | Deny | Deny | Deny | Add same-owner, same-movement session links in the baseline transaction. |
| `movement_analyses` | Own | Deny | Deny | Deny | Persist completed or abstained analyses from trusted producers only. |
| `movement_findings` | Own | Deny | Deny | Deny | Write observed or estimated evidence linked to a verified analysis. |
| `movement_forecasts` | Own | Deny | Deny | Deny | Write predictions with explicit provenance or write an abstention. |
| `movement_exposures` | Own | Deny | Deny | Deny | Append bounded observed or estimated windows for the source movement. |
| `coaching_sets` | Own | Deny | Deny | Deny | Write recommendations only under the current applicable permissive safety decision. |
| `recommendations` | Own | Deny | Deny | Deny | Write ordered items alongside the set. Enforce movement restrictions and valid plan membership. |
| `reassessments` | Own | Deny | Deny | Deny | Compare two ordered, distinct sessions using approved same-owner analysis revisions. |
| `safety_alerts` | Own | Deny | Deny | Deny | Emit the alert as part of appending its safety decision. |
| `reports` | Own, excludes Storage keys and MIME internals | Deny | Deny | Deny | Generate and link reviewed summaries, authorized references, and a private PDF if enabled. |

The proposed append grants only permit input columns. The database sets
`user_id` from the verified subject and checks it in `WITH CHECK`.
Even existing row owners cannot assign the owner, generated ID, or audit
timestamp through those grants. Require current consent and reject input for
profiles marked for erasure. Keep the grants disabled until P2 resolves direct
Data API exposure, dataset mode enforcement, retry semantics, and races between
append and consent withdrawal. A reviewed writer transaction taking a profile
lock is preferable if strict serialization is required.

For historical rows, row visibility proves ownership only. Serving an old
coaching set, alert, or report as currently actionable requires fresh
authorization and, where applicable, the current safety decision. Resolve
which historic safety and health events may be exported after withdrawal
before enabling feature routes.

## Explicit trusted operations

| Operation | Why ordinary grants are insufficient | Proposed boundary |
| --- | --- | --- |
| Profile bootstrap, consent append, and correction | Must commit ordered profile and consent changes together and record policy version and withdrawal accurately | User-authenticated, narrowly scoped writer. Derive owner on the server, validate the active consent policy, and apply locked updates without generic admin access. |
| Safety, sessions, movement, and coaching materialization | Untrusted clients must not mint decisions, scores, lifecycle changes, or actionable recommendations | Scoped server-only writer identity with operation-specific grants. Filter by verified owner, validate the producer's authorization, link exact input revisions, and fail on stale holds. Keep runtime workers separate from migration ownership. |
| Wearable import | Source provenance and the consenting subject must be established by the adapter | Authorized integration for a verified owner. Store approved summaries and source metadata. Provider keys and connection state stay outside personal result rows. |
| Report generation and delivery | A protected Storage write and a signed link are needed once a report is ready | Scoped report broker with an explicit operation policy. Check user-scoped report access and exact private key before writing or signing. Gate signing on profile availability and retention. |
| Account closure and retention purge | The workflow must coordinate provider objects, personal rows, and an Auth identity across systems | Separate approved maintenance identity. Validate subject and reason, deny new deliveries, delete via the Storage API, retry failures, then erase the profile and separately authorized Auth account. Keep a minimal audit trail without record contents or credentials. |
| Schema changes and restore | PostgreSQL DDL and backup operations need powers unavailable to runtime roles | Maintainer-only migration identity with approved change review. Restore into isolation, replay erasures before reopening access, and test with non-elevated callers. |

A narrow worker role or server-only callable operation is preferable to a
Supabase service key. If platform operations require a service credential
for Storage or Auth deletion, keep it in the authorized broker or purge job,
never in the browser or scoped user SDK. Require an explicit server policy
before creating an elevated client and verify the target row once more.
A role or function grant is not evidence of patient consent.

## Private reports and release checks

Use a private `safemove-reports` bucket, PDF MIME allowlist, and approved
size cap. Generate an immutable key `<owner-uuid>/<report-uuid>.pdf`. Use the
folder layout as a consistency check. Require an exact match
to server-controlled metadata. Do not infer a user's authority from Storage
`owner_id` on service-created objects. Clients have no direct SELECT, INSERT,
UPDATE, or DELETE access to objects in this bucket. Existing permissive
policies on other buckets must not grant access here.
[Supabase Storage ownership](https://supabase.com/docs/guides/storage/security/ownership)

Prefer an authorized backend download. If the wire response needs a signed
URL, mint one with an approved short lifetime only when the owner can still
access the report. A signed URL is a bearer capability and may remain valid
after sign-out or a policy change until expiry or object removal. Never log
or persist signed URLs. Use the Storage API for object deletion and test
expiry and revocation by removal.
[Supabase private buckets](https://supabase.com/docs/guides/storage/buckets/fundamentals) ·
[Supabase signed downloads](https://supabase.com/docs/guides/storage/serving/downloads)

Before exposing data, P2 and P5 must inspect effective table and column
privileges, policy and role memberships, the API schema list, Storage
policies, routine grants, and Realtime publications against the reviewed
revision. Verify positive owner access, cross-user denial, privilege bypass
tests, and a complete deletion and restore drill. Neither an application test
nor an administrator query proves enforcement for ordinary users.
