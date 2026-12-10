# SafeMove P2 readiness and integration handover

**Decision for 10 December 2026 — suitable for local synthetic verification. Hold production release.** The backend and SQL tests passed locally. P5 contract reconciliation, authoritative P1 inputs and session ownership, authenticated staging verification, and qualified clinical review are open release gates.

## Feature status

| Status | Scope |
| --- | --- |
| Completed in the P2 branch | Profile, sport selection, injury history and pain APIs. Deterministic SAFE-GATE and adaptive screening. Rule-based recommendations, coaching messages and practice generation. Assessment and practice records, score and joint comparisons, symptom trends, scoped alerts and on-demand PDF reports. |
| Partially implemented | Supabase auth and persistence adapters plus RLS-tested migrations. Screening returns candidates without server-issued sessions. Recommendations and generated practice plans are transient. Alert reconciliation can display current evidence during a write outage. There is no shared session/decision freshness or trusted P1 analysis reference, no client contract parity, and no hosted verification. |
| Simulated | In-memory local demo, fixture movement analyses, symptom/report examples, provider HTTP responses and Supabase Auth/API calls. Adaption mock is the default. VOICE-X uses local intent routing and can return deterministic text without ElevenLabs. |
| Pending | Live P1, Adaption and ElevenLabs end-to-end acceptance, P3/P4 authenticated integration, staging traffic and privacy checks, shared consent and data provenance, clinical approval and release sign-off. Optional wearable connectivity and ingestion have only schema scaffolding. |

## Functional testing

The routed implementation covers public service info, profile create/read/update, injury create/list/update, pain submission/history, SAFE-GATE, adaptive screening, recommendations, deterministic coaching, practice generation, assessment completion, progress dashboard/practice logs, pain trends, alert listing/acknowledgement, private reports, external coaching, speech and chat. The tests cover the supported movements and finding vocabulary, unsupported sports, response abstention, compatible versus incomparable observations, practice adherence, same-day deduplication, partial datasets, and legacy assessment rows. The [API contract audit](P2_API_CONTRACT_AUDIT.md) lists every method and path.

## Safety testing

| Check | Observed behavior |
| --- | --- |
| Urgent holds | Any affirmative supported current or recent stored warning sign takes precedence over scores, clearance claims and missing intake. No movement, recommendation, or practice is returned. Approved safety text can be voiced independently of the visual message. |
| Consult holds | Missing/conflicting critical answers, unresolved injuries, recent concerning symptoms, and multi-day persistent or worsening trends block screening and practice. Repeat reports can remain persistent as intensity decreases. |
| AI cannot override safety | SAFE-GATE runs before the provider. Adaption receives only eligible, allowlisted finding/practice pairs. Invalid, missing, duplicated or additional pairs fall back to server-rendered copy. Conversation turns re-evaluate stored evidence and preserve earlier restrictions. |
| Scores versus symptoms | The same test produces a 29-point score increase and a separate consult alert. A positive score or trend cannot lower a symptom decision. |
| Missing data and low confidence | Missing safety answers lead to a hold. Unsupported/missing findings and low or absent confidence abstain. Rules require 0.80 for guidance and default to 0.70 plus matching conditions for comparisons. No comparable delta is computed for unsupported observations. |
| Before, during and after activity | The same deterministic gate handles repeated intake and stored reports at each stage. Persistent/worsening tests exercise past reports. Real-time camera/UI stop enforcement, server-owned decision freshness and authenticated P3/P4 sequencing still need staging acceptance. |

## Security testing

- **Authentication and authorization.** Supabase verifies bearer tokens at `/auth/v1/user`. Missing/invalid tokens, anonymous accounts and other-user resource reads are covered by tests. With no Supabase config, protected routes return 503 unless both local demo switches are set. The shared demo user cannot download reports. Keep demo bound to a loopback listener.
- **Cross-user boundaries and RLS.** Reads use the verified user's token and explicit owner scoping. PostgreSQL tests exercised all 11 protected tables, anonymous roles, allowed owner writes, disallowed cross-owner writes/references, RPC restrictions, and atomic completion. Service-role writes use a separate server credential after verified auth and rely on explicit scope plus database constraints. Embedded SQL tests simulated Supabase Auth claims. Live token verification, project grants, and PostgREST behavior still need two staging accounts.
- **Input and output handling.** Pydantic checks UUIDs, strict symptom values and flags, movement codes, confidence bounds, timestamps, duplicate movements and unknown body fields. Invalid upstream identities and unreadable or invalid database payloads produce a generic 503. P5 still needs gateway request limits, stable cursor handling, and bounded payloads for arbitrary `metrics/forecast` JSON and large histories.
- **Report access.** The verified owner's assessment UUID scopes download. Another account receives the same 404 as an unavailable report. Responses use attachment, no-sniff and private no-store headers. Failure paths return bounded messages and avoid serializing exception details.
- **Credentials and logs.** Backend options and service credentials stay server-side. Demo fixtures use dummy values, and P2 provider calls omit raw symptom reports, account IDs, tokens, and chat questions. Application warnings and PDF rendering logs contain generic messages or exception types. Staging infrastructure still needs to suppress/redact access-log URL and query IDs, disable body/Authorization capture, and verify provider retention and observability. Gitleaks scanned the local Git refs and tracked plus unignored candidate files with zero findings. The audit inspected fixture provenance and file paths for private health material. The audit found synthetic records and no apparent real health records in that scope.

## Reliability testing

| Scenario | Result and boundary |
| --- | --- |
| Provider timeouts, throttling, bad bodies and invalid AI suggestions | Injected HTTP failures and wall-clock timeouts exercised bounded Adaption retry, deterministic coaching fallback and ElevenLabs text fallback. The visual safety outcome is available independently of audio. |
| Database outage and malformed upstream data | Timeout and provider failures map to 503 and block guidance. An explicit urgent intake retains escalation when prior history cannot load. If alert persistence alone fails, current symptom alerts remain visible and the feed retries reconciliation on a later read. Acknowledgement requires a stored alert. |
| Missing environment variables | Partial Supabase configuration fails startup. Absent Supabase configuration keeps protected endpoints closed unless local mock is explicitly enabled. Missing Adaption credentials/model use mock. Missing ElevenLabs key or voice uses text. Partial longitudinal credentials allow reads with a working reader. Writes requiring the writer return 503. |
| Duplicate requests | Profile creation conflicts. Assessment completion coalesces matching owner/UUID/fingerprint retries atomically and rejects changed submissions. Practice retries compare by owner and ID. Alert reconciliation uses deterministic IDs and acknowledges once. Injury/pain creates are ordinary POST operations and duplicate retries can create multiple records. |
| Empty and malformed datasets | Empty histories yield explicit empty/insufficient states. Invalid request types and values yield 422. Invalid database shapes yield 503. Legacy observations remain accessible without fabricated comparable results. |
| PDF generation | Valid private attachment, missing or inaccessible report, incompatible observations, multi-page tables and forced renderer failure are covered. A synthetic two-page sample was regenerated and visually inspected. Both pages rendered legibly with Poppler font lookup warnings for Symbol and ArialUnicode. Long-history performance and multilingual font coverage still need staging acceptance. |

## API contract audit

The P5 draft has 22 operations. P2 exposes 27, with 18 matching method/path pairs. Key changes requiring P5 approval include profile write methods, trusted assessment and safety IDs, list pagination, JSON error envelopes, input/output provenance, capability discovery, and PDF/audio delivery. No shared schema, fixture, generated binding, or frontend client was changed. [Full operation, field, type, enum and error comparison](P2_API_CONTRACT_AUDIT.md)

## Code quality

The audit reused the longitudinal symptom classifier in SAFE-GATE and preserved the recent-pain check separately. It removed the report-specific cache wrapper by applying the privacy policy in the existing protected route class. It consolidated PostgREST body decoding/row checks, removed duplicate JSON parsing in assessment and alert reads, and kept generic failures at the trust boundary. The backend application import scan found no unused imports. No schemas or migrations needed changes for these fixes.

## Test commands and actual results

| Check | Result |
| --- | --- |
| Full backend suite from `backend/` using Python 3.13.15 | **170 passed**, 1 Starlette deprecation warning about `httpx` with `TestClient`. The Windows sandbox blocked asyncio's local socket-pair setup, so the suite ran with the granted test execution permission. |
| `UV_NO_CACHE=1 uv pip check --python .venv/Scripts/python.exe` from the root | **Passed**, 54 installed packages compatible in the project virtual environment. |
| Import and OpenAPI generation | **Passed**, `app.main:app` imports and exposes 27 business operations. |
| Ordered migrations and SQL assertions | **3 migrations and 2 SQL scripts passed** in disposable PostgreSQL via PGlite 0.6.3 (engine-reported 19.0), with minimal `auth.users`, JWT claim helpers and Supabase roles. This exercised SQL and RLS, with hosted Auth and the Data API mocked separately in Python. |
| Redacted Gitleaks v8.30.1 | **Passed** on the four locally available commits and the 107 tracked and unignored candidate files. |
| Git whitespace and staged diff | **Passed**. The feature checkout already contained uncommitted P2 work. The index remained empty of changes. |
| Hosted staging, provider calls and contract CI | **Pending** for this candidate. The connected Supabase inventory had no identifiable SafeMove staging project. The branch was compared directly to P5's draft. Its canonical contract test pack is absent from the local checkout. |

~~~powershell
# From the repository root, with the project virtual environment already set up.
$env:UV_NO_CACHE = "1"
uv pip check --python .venv/Scripts/python.exe
Set-Location backend
..\.venv\Scripts\python.exe -c "from app.main import app; print(app.title)"
..\.venv\Scripts\python.exe -m pytest -q
..\.venv\Scripts\python.exe -m scripts.generate_sample_report
~~~

The Python tests use their own synthetic adapter configuration. The optional sample command writes an ignored file under `output/pdf/`. Use `--output` to place it elsewhere. In POSIX shells, use `../.venv/bin/python` from `backend/`.

## Architecture and file ownership

| Area | Location and owner |
| --- | --- |
| Profile and movement eligibility | P2 owns `backend/app/personalization/`. Routers validate input, request-scoped adapters verify ownership and load history, and SPORT-DNA and SAFE-GATE compute deterministic assessments. `backend/app/safety/` is a reserved folder. |
| Longitudinal data and alerts | P2 implementation under `backend/app/longitudinal/`. Assessment completion uses a single privileged database transaction. Reports use the same comparison and symptom rules. |
| Coaching, voice and PDF | P2 owns `backend/app/integrations/` and `backend/app/reports/`. Providers can order accepted choices or synthesize server-approved text. ReportLab renders an owner-scoped assessment alongside the available self-reported data. |
| Schema and tests | P2 owns `supabase/migrations/`, the feature SQL tests and P2 backend tests/fixtures. |
| Shared entry points and clients | P5 owns `backend/app/main.py`, shared configuration and dependencies, `contracts/`, shared API client, CI and deployment. P1 owns movement analysis/provenance. P3 and P4 consume the approved contracts. |

### Setup and configuration

Use Python 3.13 in a repository-root `.venv`. On Windows, use P5's platform-aware dependencies during integration. The current branch's historical manifest has an unmarked `uvloop` requirement. A direct clean Windows install must filter it out until P5's environment marker is carried over. The example below keeps the branch pins and filters only that non-Windows dependency for this shell session.

~~~powershell
# From the SafeMove repository root.
py -3.13 -m venv .venv
$requirements = Join-Path $env:TEMP "safemove-p2-windows-requirements.txt"
Get-Content backend/requirements.txt |
  Where-Object { $_ -notmatch '^uvloop==' } |
  Set-Content -LiteralPath $requirements
.\.venv\Scripts\python.exe -m pip install -r $requirements

# Separate local synthetic environment.
$env:SAFEMOVE_ENV = "development"
$env:SAFEMOVE_ENABLE_MOCK = "1"
$env:ADAPTION_MODE = "mock"
Set-Location backend
..\.venv\Scripts\python.exe -m uvicorn --factory app.main:create_app --host 127.0.0.1 --port 8000
~~~

On Linux/macOS, use `python3.13 -m venv .venv` and install `backend/requirements.txt` directly with `.venv/bin/python -m pip`. Use the same two demo environment values in that shell, then start Uvicorn from `backend/` with `../.venv/bin/python`. For authenticated staging, ensure demo flags and inherited local provider settings are removed and inject credentials from the environment or secret store. The root `.env.example` covers provider variables. Avoid adding environment files, service keys, reports, or real data to Git.

| Environment variables | Required use |
| --- | --- |
| `SAFEMOVE_ENV=development` and `SAFEMOVE_ENABLE_MOCK=1` | Joint opt-in for local synthetic mode. An app without Supabase and without both settings keeps protected endpoints unavailable. |
| `SUPABASE_URL` with `SUPABASE_PUBLISHABLE_KEY` (legacy `SUPABASE_ANON_KEY`) | Supabase Auth and Data API. Use the project origin over HTTPS, or an explicit local stack origin for testing. P3/P4 supply a signed-in permanent test account's bearer token. |
| `SUPABASE_SECRET_KEY` (legacy `SUPABASE_SERVICE_ROLE_KEY`) | Required for the privileged longitudinal writes and alert persistence. Store server-side and scope to the same project. |
| `ADAPTION_MODE`, `ADAPTION_API_KEY`, `ADAPTION_MODEL_ID`, `ADAPTION_TIMEOUT_SECONDS` | Use `mock` locally. Live needs the project API key and the evaluated hosted model ID agreed by P1/P2. Default budget is 4 seconds. |
| `ELEVENLABS_API_KEY`, `ELEVENLABS_VOICE_ID`, `ELEVENLABS_MODEL_ID`, `ELEVENLABS_TIMEOUT_SECONDS`, `ELEVENLABS_ZERO_RETENTION` | Optional live speech requires a key and valid voice. Defaults are `eleven_multilingual_v2` and 5 seconds. Verify the chosen account's retention controls before enabling zero retention or releasing speech. |

### Database migrations

Apply these files in order on a disposable or staging Supabase project configured by P5.

1. `20261209133303_safemove_user_intelligence.sql` creates user profile, injury and symptom tables, owner policies and the invoker history RPC.
2. `20261209133308_safemove_assessments.sql` creates assessment, movement, recommendation, plan, progress, alert, report and device tables with owner-linked relationships and read policies.
3. `20261209141125_safemove_longitudinal.sql` adds assessment fingerprints, alert provenance and acknowledgement, flexible practice records, and the service-role-only completion RPC.

Use the Supabase CLI with P5's local config to apply the migrations. The two SQL files are transactional assertion scripts, so execute them directly against the disposable database with `psql -X -v ON_ERROR_STOP=1 -f supabase/tests/authorization.sql` and `psql -X -v ON_ERROR_STOP=1 -f supabase/tests/longitudinal.sql`. Supply the local database connection through the shell environment. Both suites roll back their fixture inserts. Verify the migration list, RLS advisors, Auth role and schema exposure on staging before any shared database rollout. [Supabase RLS documentation](https://supabase.com/docs/guides/database/postgres/row-level-security)

### Router registration for P5

The feature app already registers the following factories in `backend/app/main.py`. P5 should compose them once in its entry point after approving the contract mapping. Each factory owns `/api` and the protected data dependency. Use the same deterministic rules and library across paths.

~~~python
app.include_router(create_user_intelligence_router(sport_dna, safe_gate))
app.include_router(create_screening_router(safe_gate, sport_dna))
app.include_router(create_recommendation_router(safe_gate, sport_dna, practice_library))
app.include_router(create_longitudinal_router(safe_gate, sport_dna, longitudinal_rules))
app.include_router(create_report_router(safe_gate, longitudinal_rules))
app.include_router(create_integration_router(
    safe_gate, sport_dna, practice_library, coaching_provider, speech_provider,
))
~~~

Keep P5's shared liveness, middleware, origin configuration and contract bindings. Wire the backend state for the selected repository adapter, Supabase access, and provider instances before serving protected routes. Use a consistent reviewed trend configuration for assessment completion, screening, guidance and reports before tuning the prototype defaults.

### API request and response examples

These are current P2 feature-branch examples. Use `Content-Type: application/json` for JSON and `Authorization: Bearer <access_token>` in Supabase mode.

~~~http
POST /api/profile
Content-Type: application/json

{"classification":"non_athlete","age":30,"activity_level":"moderate","training_experience":"beginner","training_days_per_week":2,"fitness_goals":[]}
~~~

The 201 profile contains the generated `id`, the submitted fields, nullable `primary_sport`, and `sport_dna` with the selected mapping and movement candidates. Run the following hold request even before creating a profile to exercise incomplete-intake behavior.

~~~http
POST /api/safety/check
Content-Type: application/json

{}
~~~

~~~json
{
  "status": "consult",
  "reason_codes": ["injury_history_unconfirmed", "missing_current_symptoms", "missing_profile", "missing_red_flag_answers", "professional_clearance_unconfirmed"],
  "allowed_movements": [],
  "restricted_movements": ["squat", "lunge", "running", "jump", "deadlift"],
  "movement_restriction_reasons": {
    "squat": ["injury_history_unconfirmed", "missing_current_symptoms", "missing_profile", "missing_red_flag_answers", "professional_clearance_unconfirmed"],
    "lunge": ["injury_history_unconfirmed", "missing_current_symptoms", "missing_profile", "missing_red_flag_answers", "professional_clearance_unconfirmed"],
    "running": ["injury_history_unconfirmed", "missing_current_symptoms", "missing_profile", "missing_red_flag_answers", "professional_clearance_unconfirmed"],
    "jump": ["injury_history_unconfirmed", "missing_current_symptoms", "missing_profile", "missing_red_flag_answers", "professional_clearance_unconfirmed"],
    "deadlift": ["injury_history_unconfirmed", "missing_current_symptoms", "missing_profile", "missing_red_flag_answers", "professional_clearance_unconfirmed"]
  },
  "explanation": "Your information requires review before movement screening can proceed. This prototype provides neither diagnoses nor medical clearance.",
  "escalation_message": "Complete the missing information before repeating the safety check. Seek professional guidance if unsure."
}
~~~

For a private file use `GET /api/report/<owned_assessment_uuid>` with the bearer header. On success, save the 200 response as a PDF using its `Content-Disposition` filename. In a genuine no-match case the API replies `404 {"code":"not_found","message":"Report not found."}`.

Other examples and full schemas by area are in [user intelligence](user-intelligence-api.md), [screening](database-and-screening.md), [guidance](movement-guidance-api.md), [longitudinal progress](longitudinal-progress-api.md), [external AI and voice](external-ai-integration.md), and [reports](reports-api.md).

### Mock data and demo

Use `backend/tests/fixtures/user_intelligence.json` for valid create bodies and `synthetic_movement_analysis.json` for guidance. Use the dated templates under `synthetic_longitudinal.json` to reproduce trends and use the [example dashboard](examples/longitudinal-dashboard.json) for display. Store data in a disposable instance. Restarting the local in-memory server clears it. For the smoke sequence, create a clear synthetic profile, run safety and screening, submit an allowlisted movement finding, then submit a recorded symptom and rerun guidance. Inspect the blocked plan and the independent alert. Use the offline sample script for the local PDF and seeded Supabase staging for authenticated downloads. The P5 mock server and canonical fixture banks live on main and are separate from the P2 branch demo.

## Known limitations and release blockers

1. **Safety and data provenance.** Guidance currently trusts accepted caller-supplied movement fields and the assessment route accepts a caller-selected UUID. P5 and P1 must wire verified session and analysis ownership, safety decision freshness, and approved provenance before use with real records. Current self-reported clearance remains self-reported.
2. **Isolation and operability.** A worker restart or load-balanced request can lose a process-local conversation. Conversation IDs are owner-scoped and expire. Histories and on-demand reports can grow without API pagination or admission limits. Duplicate create requests can grow symptom and injury logs, and client-supplied UUID conflicts reveal that an ID is already occupied without exposing its record.
3. **Retention and dependencies.** Reports combine assessment-time safety with profile, injury, symptom and alert data available when generated. Consent, retention, deletion/export and sharing rules still need team approval. Carry P5's Windows requirements marker, evaluate the TestClient deprecation, and reconcile public info/readiness, proxy limits and CORS for staging.
4. **Service credentials.** The P2 branch includes provider adapters but this audit used test doubles. Live Supabase, the evaluated Adaption model, and ElevenLabs voice credentials, policy and smoke tests are external dependencies.

## Pending clinical review

A qualified reviewer should sign off on the five warning signs, urgency wording and localization, eligibility and age thresholds, the pain look-back/persistence and worsening rules, movement exclusions and contraindications, the practice library and its progression/stop conditions, and how uncertainty is presented in PDFs and voice. Review reports for the distinction between movement observations, reported symptoms and clinician findings. Keep the demo synthetic until these reviews and the authenticated staging checks are complete. [MedlinePlus example of symptoms requiring prompt assessment](https://medlineplus.gov/ency/article/007425.htm)

## P5 integration order

1. Resolve the [contract differences](P2_API_CONTRACT_AUDIT.md) with P1, P3 and P4. Approve session and safety decision issuance, fresh owner-verified references, error envelopes, pagination, statuses, and report/audio transport.
2. Reconcile P5's existing entry point, request limits, CORS, consent/provenance configuration, dependency markers, and protected-router wiring with the P2 adapter. Run contract generation/checks and the full backend and SQL suites from the combined revision.
3. Apply the three migrations to disposable Supabase staging. Validate two permanent users plus anonymous access across Auth, Data API, report and conversation paths. Confirm JWT settings, grants and RLS advisors, privileges, 503 behavior, logging redaction, and the configured secret manager.
4. Exercise profile → safety → screening → owned session → P1 analysis → coaching/voice → progress and report from P3/P4. Include missing fields, low confidence, deteriorating symptoms with high scores, unauthorized report download, and provider fallbacks.
5. Obtain clinical review and staging provider/privacy sign-off. Confirm rollback, explicitly approved demo fallback, and P5 acceptance before any production merge or deployment.

## GitHub readiness

The local branch is `feat/personalization-safety` at `8352053` with an existing unstaged feature implementation and the audit edits. `git diff HEAD` covers tracked changes and the candidate scan includes the untracked P2 code, docs, migrations and tests. The audit left the Git index unchanged. A tracked README line-ending normalization notice appeared. No commit, branch push, pull request publication, or merge was performed.

**Proposed commit message**

~~~text
fix(p2): harden SafeMove safety and data access for integration
~~~

**Draft pull request description**

> ## Summary
>
> - Deliver P2 personalization, screening, safety, movement guidance, longitudinal progress, alerts, provider fallbacks and private PDF reports.
> - Make synthetic mode opt-in, hold guidance on persistent or worsening symptoms, and preserve current alerts when persistence fails.
> - Validate Supabase responses, apply private cache controls, and document P5 contract gaps and the integration sequence.
>
> ## Verification
>
> - Backend on Python 3.13.15 passed 170 tests, with one TestClient deprecation warning.
> - Applied three migrations and passed both SQL suites on disposable PostgreSQL with simulated Supabase Auth claims.
> - Confirmed Git whitespace and redacted secret scans of available history and the candidate tree.
>
> ## Release gates
>
> - P5 approval for contract alignment, trusted P1 and session wiring, authenticated staging and SQL policy verification.
> - Clinical approval for escalation, thresholds, practice content and report/voice language.
> - Live Adaption/ElevenLabs and provider privacy checks, if enabled for release.
