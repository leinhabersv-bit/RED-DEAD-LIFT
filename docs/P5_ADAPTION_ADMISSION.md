# P5 Adaption admission review

The product factory still returns deployment_controls_required for otherwise
configured live inference. No production routes, secrets or project changes.
The separate [review schema](../deployment/provider_admission.sql) is outside
the Supabase migration chain. It creates no login and no policy row. Do not
install on a hosted project as part of ordinary assessment migrations.

## Runner contract

Use one isolated ledger for all replicas and rollouts sharing an approved account.
Only a trusted server can derive a stable opaque operation ID. Keep it identical
on retry and across releases. Never accept an arbitrary replacement ID from a
browser. The runner stores a digest, ticket, timestamps, policy generation and
reserved cost. No user records, prompts, responses or credentials are needed.

[ReservedAdaptionExecutor](../backend/app/ai_providers/reserved.py) extends the
existing executor. Inject a short-lived async transaction factory with only the
runner role, read committed isolation, bounded connection and statement timeouts,
and commit on successful exit. Never use a transaction spanning network I/O.
Inject a current-authority lookup bound to the operation, owner, provider consent,
session, safety and evidence revision. It must reject absent or changed authority.
Repeat authority checks before browser delivery. A final check cannot revoke
bytes already sent. The worker circuit remains local.

The private policy pins one provider, workspace and model and defaults disabled. Per-minute
starts and concurrency are shared. Each operation reserves an integer worst-case
cost against a cumulative ceiling. Test costs are arbitrary units. No automatic
refund, reset or retry occurs. An ambiguous timeout, cancellation or crash can
leave a slot occupied. Disable admissions, reconcile against provider records
and release confirmed terminal slots under operator review. Keep the digest and
cost to prevent replay. Replacing the ledger would lose these protections.

Administrators can set enabled=false on the singleton policy. Every policy update
rotates the generation, including re-enabling. A request already admitted could
still be billed after a switch change. Old generations cannot release their
answers through the completion check. Stop the runner and restrict network egress
independently for emergency shutdown. Losing the store fails closed.

## Offline reproduction

Use a new disposable loopback PostgreSQL cluster with p5.disposable=yes and an
authenticated role for the privilege test. Create an empty database named p5_empty
and apply the review SQL there in one transaction as the test administrator.
Close that connection. Use Python 3.13 with psycopg 3 and set P5_DISPOSABLE_PORT
only for this test process. The tests clone the template per case. Stop and
dispose of the cluster afterwards. No provider credentials are needed.

Run python -m pytest -q with these files under backend/tests/

- test_shared_adaption.py
- test_external_ai.py
- test_provider_resilience.py
- test_ai_providers.py
- test_adaption_eval.py

Local result on December 15, 2026 was 211 passed with one Starlette warning.
Independent executors used separate database connections in one process.
Without the disposable port the database-specific tests skip.

## Release blockers

The inference adapter does not send the catalog organization header. A policy
match checks local settings only. Confirm actual credential workspace binding
and supported routing with P2 before any live operation. Confirm the exact model,
entitlement, upstream retention, request minimization, maximum billable input
and output, pricing and provider-side limits. The ledger cannot guarantee a
currency limit without a verified upper bound. Provision restricted runtime
credentials, prove multi-replica behavior and validate sanitized telemetry.
Catalog access and synthetic inference each need separate explicit approval.
