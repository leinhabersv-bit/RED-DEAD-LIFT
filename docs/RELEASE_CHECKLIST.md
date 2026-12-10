# SafeMove release checklist

Each gate needs evidence for the exact release revision, the target environment,
the approving owner and any rollback action. The gates below remain pending
until reviewed and demonstrated. This audit performs no deployment, migration
or provider activation. Use the [audit snapshot](INTEGRATION_READINESS.md),
[deployment architecture](DEPLOYMENT_ARCHITECTURE.md), and [environment plan](ENVIRONMENT_STRATEGY.md).

| Gate | Required evidence before proceeding | Owners |
| --- | --- | --- |
| Candidate selection | Identify canonical branch and SHA. Preserve M8D review boundaries. Resolve shared app, dependencies, provider adapter, CORS and routing changes. Verify effective branch rules, required CI jobs and release approvers. Obtain a completed green hosted run for the candidate and archive the build and review evidence. | P5 and affected owners |
| Synthetic-only staging | Demonstrate the isolated static fixture build with explicit synthetic labeling, fake inputs, zero real backend/auth/provider destinations, and no exposed secrets. Verify deep links and asset delivery. Review Vercel eligibility and quotas. Optionally verify one separate Render core API with no real data. Obtain deployment approval before provisioning. | P5, P3, P4 |
| Integrated staging | Freeze owners' approved compatibility map and dependency versions. Register only agreed endpoints. Test production-like HTTPS, exact CORS, auth failure behavior, safe request/response limits, and version-matched mock outcomes. P1/P2 must establish trusted analysis/session references and P3/P4 must demonstrate the intended routing and safety handoff. | P1–P5 |
| Database migrations | Reconcile P2's published migrations with the P5 review-only proposal. Run approved migrations and role assertions in a disposable unlinked stack. Check constraints, order, grants, RLS, private bucket, backup/restore and forward repair. Review and authorize apply for the exact isolated target. Never release tables ahead of their access controls. | P2 and P5 |
| Live authentication | Use dedicated staging Auth and synthetic A/B accounts. Verify signup and mail delivery, login, refresh, recovery, expiry, project/issuer mismatch, invalid claims, session revocation policy, sign-out, and exact redirect allowlists. Confirm authorization errors are safe and routes fail closed during Auth or DB outage. Verify admin credentials remain backend-only. | P3, P2, P5 |
| Cross-user isolation | Test anonymous, owner, other user and narrow privileged paths through API, Data API/SQL roles and Storage. Cover read, write, lists and cursors, cross-user resource references, stale consent and report/media download. Prove protected responses cannot leak through shared caches or logs. Review bucket permissions and deletion behavior. | P2 and P5 |
| E2E acceptance | Test onboarding to authorized assessment, confidence abstention, urgent/consult, stale session, coaching/progress and private reports where enabled. Include real target-browser routing, authorized device-camera checks, logout cleanup, fallback under both provider outages, and audio cancellation after a safety revision. Use synthetic or approved consented test material only. | P1–P5 |
| Provider activation | Per provider, obtain non-billable catalog clearance and separate paid operation approval. Confirm account rights, region, voice license, retention, exact model/voice, scopes, approved input, spend cap, egress and quota. Demonstrate circuit recovery, no replay, kill switch, and no-audio visual fallback. Establish shared idempotency and budget control before parallel deployment. Leave the second provider off until its own signoff. | P1/P2/P5, P4 for playback |
| Production release | Require signed-off scope and data handling, accepted safety rules, cross-user tests, least-privilege secrets, backup and restore drill, redacted telemetry, target load measurements, and an on-call owner. Obtain release and cost approval with an exact rollout and rollback revision. Keep optional providers disabled unless approved separately. | Release owner, P5 and affected teams |

Before account holders enter health data, require the integrated staging,
migration, live authentication, cross-user isolation and E2E gates. Add
approval for the actual data categories, retention and deletion, hosting
access, and safety rules. Keep staging synthetic while any of these items are
unresolved. Public health and fixture tests alone do not authorize data use.

## Verification commands

From the repo root with Python 3.13 and the project virtual environment:

```sh
python -m pip check
python -c "from fastapi import FastAPI; from backend.app.main import app; assert isinstance(app, FastAPI)"
python -m pytest -q
python -m pytest -q contracts/tests
python -m contracts.generate --check --typescript-fixtures
python .github/scripts/check_repository.py
actionlint .github/workflows/ci.yml
git diff --check
gitleaks git --no-banner --redact=100 --log-opts="--full-history -m HEAD"
gitleaks git --staged --no-banner --redact=100
```

From `frontend/` with Node 24, run `npm ci`, `npm run lint`,
`npm exec -- tsc -b`, `npm run test:api`, and `npm run build`. Scan the built
public assets and validate changed documentation links. For uncommitted
review, stage proposed paths in a separate credential-free checkout for the
staged secret and integrity checks. See [CI reproduction](../README.md#continuous-integration).

## Rollback and incident recovery

1. Record the candidate frontend and backend artifact IDs, previous verified
   artifacts, data schema state, and target-specific public configuration.
   Preserve an independent previous build. Render Free exposes a limited
   rollback history. Keep the frontend/backend API pair compatible throughout
   the rollback and record who can perform it. [Render Free rollback limits](https://render.com/docs/free)
2. Stop exposure immediately for cross-user access, stale or unsafe guidance,
   credential leakage, major auth failures or runaway spend. Disable the
   affected feature/provider, restrict protected traffic, retain visual safety
   and inform the release owner. Rotate exposed credentials and record only
   sanitized evidence. Use the [provider failure runbook](PROVIDER_FAILURE_RUNBOOK.md).
3. Restore the last compatible app pair if safe. Prefer forward repair for
   database schema or data changes. A data rollback requires an approved,
   rehearsed restore procedure, reconciliation of concurrent writes, and
   replay of applicable deletions. Do not roll application code backward across
   an incompatible database revision without a compatibility plan.
4. Retest health, actual authorized reads and denials, fallback and browser
   behavior using synthetic accounts. Confirm exact restored versions and
   inspect sanitized counters before reopening traffic. An optional provider
   can stay disabled throughout recovery.
