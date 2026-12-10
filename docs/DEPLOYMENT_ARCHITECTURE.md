# SafeMove deployment architecture

Milestone 9A is a design and repository audit. SafeMove can be tested locally
with its current infrastructure and synthetic fixtures. Hosted synthetic staging,
integrated staging, authenticated data, and production each require separate
approval and evidence. See the [integration audit](INTEGRATION_READINESS.md)
and [release gates](RELEASE_CHECKLIST.md).

## Current Frontier deployment

[Red Dead Lift Frontier](https://red-dead-lift-frontier.vercel.app/) builds from GitHub's
`main` branch using the repository-root `vercel.json`. It serves the Vite frontend
and FastAPI on the same origin. The assessment uses a live camera. MediaPipe runs
in the browser and FastAPI calculates replay measurements from six lower-body
joint coordinates per retained frame. Raw video stays in the browser.
The provider modules and offline tools are available in the repository for
staging integration. They are not attached to the public assessment or API.

## Proposed staging topology

```text
HTTPS browser -> Vercel static React/Vite application
     |-> Camera and MediaPipe inference run in the browser
     |-> Supabase Auth in the matching environment, after auth approval
     |-> Render FastAPI over HTTPS with a scoped bearer on protected calls
              |-> Same-environment Supabase Data API and private Storage
              `-> Optional Adaption and ElevenLabs through shared controls

GitHub Actions -> Build, test, contract and integrity evidence for a pinned ref
```

- **First staging candidate** — Build a separately reviewed static synthetic
  entry point that can use bundled fixtures. Label all output synthetic. Keep
  camera permissions off unless testing a separate local device harness. Give
  this build no auth or provider credentials, live API origin, or real-data
  upload path. Exercise the current loopback-only mock API locally. The current
  Vite production guard rejects `VITE_API_MODE=mock`; a hosted synthetic build
  needs an isolated fixture delivery path that preserves that guard.
- **Integrated staging** — Use a stable staging web origin, separate Render
  service, and dedicated staging Supabase project. Start with synthetic test
  accounts and providers disabled. Register only contract-reviewed routes.
  Use a separate production project/service/origin set once approved. The
  [environment strategy](ENVIRONMENT_STRATEGY.md) defines the trust boundaries.
- **Canonical API** — Route the browser to the agreed Render URL via a public
  build setting. Resolve the existing Vercel Python shim and `/api/info` and
  `/health` rewrites on `main` before promotion so no parallel path can bypass
  the canonical API. Vercel serves the frontend and reviewed SPA deep links.
  The Render app owns API routing, auth, privacy policy, and worker limits.

## Platform requirements and constraints

Public documentation checked December 10, 2026. Account usage, quota,
deployment rights and plan eligibility must be confirmed before provisioning.

| Platform | Proposed setup and constraints |
| --- | --- |
| Vercel | Build from `frontend/` with Node 24.x, locked `npm ci`, `npm run build`, and `dist` output. Configure SPA refresh/deep links and test asset delivery separately from API routing. Vercel documents Node 24.x as supported. Hobby is restricted to personal noncommercial use and cannot connect Git-organization repositories. Published Hobby limits include 100 GB Fast Data Transfer, one concurrent build, a 45-minute build limit, and a 100 MB static file upload limit. Confirm ownership, intended use and team access before selecting a plan. [Vite deployment](https://vercel.com/docs/frameworks/frontend/vite) · [Node versions](https://vercel.com/docs/functions/runtimes/node-js/node-js-versions) · [Limits](https://vercel.com/docs/limits) · [Fair use](https://vercel.com/docs/limits/fair-use-guidelines) |
| Render | Use a Python web service in repo-root context and pin an available full Python 3.13 patch to match the validated release. Bind to `0.0.0.0:$PORT` with one worker. Free instance resources are 0.1 CPU and 512 MB. Free services can spin down after 15 minutes, typically take around a minute to wake, and share 750 free instance-hours per workspace per month. The filesystem is ephemeral. Bandwidth and build-minute overages can incur charges. Confirm configured limits and leave autodeploy off for a reviewed first release. Free capacity suits intermittent synthetic checks. [FastAPI deploy](https://render.com/docs/deploy-fastapi) · [Python](https://render.com/docs/python-version) · [Free services](https://render.com/docs/free) · [Instance sizes](https://render.com/docs/blueprint-spec) |
| Supabase | Use Auth for identity, Postgres for durable per-user state, and private Storage only after the migration and RLS gates. Free currently documents two active projects under the applicable owner/admin limit, 500 MB database per project, 50,000 monthly active users, 1 GB file storage and 5 GB uncached egress. Low activity over seven days can trigger pausing. Verify the dedicated staging slot, target region, egress, backup/restore, and email route. Default hosted SMTP is limited to organization team recipients and documented at two messages per hour. [Billing](https://supabase.com/docs/guides/platform/billing-on-supabase) · [Pricing](https://supabase.com/pricing) · [Pausing](https://supabase.com/docs/guides/platform/free-project-pausing) · [SMTP](https://supabase.com/docs/guides/auth/auth-smtp) |
| GitHub Actions | Existing CI verifies frontend, backend on Linux/Windows/macOS, generated contracts, mocks, tracked paths and secret scanning. Require the chosen SHA's completed checks for a release. Use read-only permissions for CI. Standard hosted runner usage in public repositories is free. Private repository usage is subject to plan-specific compute and storage allowances, so confirm actual repository entitlements and spend settings. [Actions billing](https://docs.github.com/en/billing/concepts/product-billing/github-actions) |
| Adaption and ElevenLabs | Optional server-side enhancements. Keep them disabled through synthetic and authenticated staging acceptance. Each catalog request requires confirmed billing behavior. Any later paid inference or synthesis needs separate activation approval, exact keys/scopes/models/voice and retention terms, a workspace budget, and an audited deterministic fallback. See the [provider reliability policy](PROVIDER_RELIABILITY.md), [Adaption](ADAPTION_INTEGRATION.md), and [ElevenLabs](ELEVENLABS_INTEGRATION.md). |

The alternative during an unresolved Hobby eligibility, cost, or project-slot
decision is the existing local synthetic harness. If measured Render cold
starts or memory make the agreed staging verification unreliable, seek approval
for an always-on or larger instance based on those measurements. A second host
or a temporary database is unnecessary for 9A.

## Proposed Render process and verification

Review these settings for the core API after a release ref is chosen. The
actions in this milestone were local. The current infrastructure entry only
serves `/`, `/health`, and `/api/info` as public business routes.

```sh
# Build command from repository root
python -m pip install -r backend/requirements.txt

# Start command. Render supplies PORT.
python -m uvicorn backend.app.main:app --host 0.0.0.0 --port "$PORT" --workers 1 --no-access-log
```

Use `/health` for coarse process health. It must respond quickly without
contacting an external provider or querying personal data. A separate release
readiness check should verify the route set, expected build identity,
configuration presence, and migration compatibility. For integrated staging,
use a scoped operator check for required Supabase connectivity and Auth key
availability. Cache or run these checks outside high-frequency health traffic.
If Auth or persistence is unavailable, protected routes fail closed with a
generic error. Optional providers never determine host readiness. Render can
use HTTP health checks to gate deploys and detect an unhealthy process.
[Render health checks](https://render.com/docs/health-checks)

## Security and resources

- Use HTTPS for all hosted traffic, including Auth callbacks, API calls and
  media. Keep CORS to exact approved origins, methods and headers. Trust
  forwarded headers only at the known hosting boundary. Keep authenticated
  content private and out of shared caches. Verify current user identity,
  authorization, consent, ownership and context revision before protected
  reads, writes or playback. RLS and least-privilege database grants backstop
  application checks. Use the [DB security matrix](DATABASE_SECURITY_MATRIX.md).
- Generate PDFs on demand or store them in a private bucket with owner-bound
  metadata, tight MIME/size limits and authorized backend delivery. Signed
  URLs, if approved, are short-lived and kept out of logs and shared caches.
  The local filesystem is scratch space for bounded transient work. No raw
  camera recordings, raw reports or health details go to providers or logs.
- Implement request limits at the service edge and application boundary after
  route review. As an initial synthetic tuning target, evaluate the existing
  mock ceiling of 2 MiB for movement JSON and smaller per-route bounds for
  standard JSON. Measure valid fixtures before selecting limits. Enforce body
  ceilings on streamed input, reject oversized requests with a reviewed `413`,
  and use per-user/per-route quotas plus coarse unauthenticated IP throttles.
  Rate-limit auth, capture submission, PDF generation and synthesis separately.
- Run MediaPipe in the browser and keep frame rate, capture duration, payload
  size and asset memory bounded. Review WASM/model version alignment, HTTPS
  camera permissions, asset caching, MIME types and cross-origin requirements.
  Benchmark on representative phones and laptops. Test cold start separately
  from steady-state API latency. Measure startup and peak RSS, CPU and event
  loop delay, request p95 and concurrent PDF rendering on a candidate host.
  No production capacity values were measured in 9A.
- Start with one worker and one service instance. Prefer scoped HTTP access to
  Supabase where suitable. Inventory the exact Postgres and pooler limits for
  the selected compute before adding direct SQL connections. If direct access
  is approved, use TLS, choose the Supabase connection mode that matches
  network and driver requirements, bound pool size and wait time, and reserve
  connections for operations and migrations. Monitor peak connections and
  pool waits. [Supabase connection modes](https://supabase.com/docs/guides/database/connecting-to-postgres)
- Count requests and approved input size separately from billed credits. Render
  cold starts and upstream/provider latency compound, so set deadlines and
  keep visual safety and core assessment independent of enhancement. One
  worker bounds local concurrency only. Restarts, overlapping deploys, other
  environments and account key holders can bypass local budgets and dedupe.
  Require provider-side quotas and a reviewed shared ledger before supporting
  concurrent live deployments. Use the [provider runbook](PROVIDER_FAILURE_RUNBOOK.md).
