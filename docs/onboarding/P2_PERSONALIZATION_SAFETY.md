# P2 — Personalization and safety onboarding

Work on **feat/personalization-safety**. Build independent personalization, safety, and reporting modules in **backend/app/personalization/**, **backend/app/safety/**, **backend/app/reports/**, **backend/app/integrations/**, and **supabase/migrations/**. Own the corresponding feature tests. The reports directory is assigned to P2 and can be created when needed.

Coordinate with P1 before changing movement code and with P5 before editing contracts/, shared schemas, backend/app/main.py, package manifests, or CI. Coordinate voice and coaching changes with P4. Read [AGENTS.md](../../AGENTS.md) and
the [team workflow](../TEAM_WORKFLOW.md) before editing.

## Requirements and branch setup

Install Git, Python 3.13, and Node.js 24 with npm. VS Code is optional. Use
Windows PowerShell on Windows or Terminal on macOS. Use the repository root,
the folder containing README.md and AGENTS.md, for the commands below.
For a first checkout, open a terminal in your projects folder:

```sh
git clone https://github.com/leinhabersv-bit/RED-DEAD-LIFT.git
cd RED-DEAD-LIFT
```

If you already have a checkout, open the repository root and skip cloning.
Verify the [branch readiness plan](../TEAM_READINESS.md#branch-readiness-and-commands)
before switching. Stop if the assigned branch is missing or the status shows
unexpected work.

```sh
git status --short --branch
git fetch origin
git switch feat/personalization-safety
git status --short --branch
```

## Install dependencies and start the mock

Use one block for your OS. These commands create an isolated Python
environment at .venv and install the locked npm packages. Calling Python by
its environment path avoids activation and PowerShell-policy problems.
Mock development uses loopback and requires no provider accounts or keys.

### Windows PowerShell

```powershell
py -3.13 --version
node --version
npm.cmd --version
py -3.13 -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r backend/requirements.txt -r contracts/requirements.txt
npm.cmd --prefix frontend ci
$env:SAFEMOVE_ENV = 'development'
$env:SAFEMOVE_ENABLE_MOCK = '1'
.\.venv\Scripts\python.exe -m backend.mock_api --scenario urgent-provider-unavailable
```

### macOS Terminal

```sh
python3.13 --version
node --version
npm --version
python3.13 -m venv .venv
./.venv/bin/python -m pip install -r backend/requirements.txt -r contracts/requirements.txt
npm --prefix frontend ci
SAFEMOVE_ENV=development SAFEMOVE_ENABLE_MOCK=1 ./.venv/bin/python -m backend.mock_api --scenario urgent-provider-unavailable
```

Wait for the Uvicorn startup message. In another terminal, run the check
for your OS. A mock response is synthetic even where the live wire format
has no data_mode field.

```powershell
$mockHeaders = @{ Authorization = ('Bearer ' + 'mock-user') }
Invoke-RestMethod 'http://127.0.0.1:8010/api/alerts' -Headers $mockHeaders
```

```sh
mock_bearer=mock-user
curl --fail -H "Authorization: Bearer $mock_bearer" http://127.0.0.1:8010/api/alerts
```

The alerts response contains a synthetic urgent alert. Coaching and voice requests in this scenario return blocked instead of a provider fallback.

## Contract and independent development

Consume UserProfile, InjuryRecord, PainRecord, AnalysisResponse, and optional WearableSnapshot. Produce SafetyDecision, ScreeningResponse, CoachingResponse, report, voice, and provider-status responses. An urgent or consult hold takes precedence over scores, coaching, and fallback. Read the [contract guide](../../contracts/API_CONTRACTS.md)
and [OpenAPI draft](../../contracts/openapi.yaml). Start with the [profiles](../../contracts/fixtures/profiles.json), [safety](../../contracts/fixtures/safety.json), and [coaching](../../contracts/fixtures/coaching.json), especially safety/consult, safety/urgent, and coaching/provider_unavailable.
Use the [mock scenario guide](../MOCK_DEVELOPMENT.md#select-a-scenario) to
switch cases. Keep fixtures synthetic.

Build services and routers behind dependency interfaces. Use FixtureStore, CoachingFixtures, and VoiceFixtures in isolated router tests and substitute them through FastAPI dependency overrides. You can exercise a hold and a provider fallback without Supabase or any external API.

## Run tests

Use a fresh terminal from the root for these commands. Python’s shared suite
contains 153 passing tests on the audited foundation. Expect the existing
Starlette TestClient deprecation warning. When you add tests, report the
actual new count and failures.

Windows PowerShell

```powershell
.\.venv\Scripts\python.exe -m pytest -q backend/tests contracts/tests
.\.venv\Scripts\python.exe -m pytest -q contracts/tests/test_mock_api.py -k "isolated_feature_routers or safety_hold or provider or response_overlays"
```

macOS Terminal

```sh
./.venv/bin/python -m pytest -q backend/tests contracts/tests
./.venv/bin/python -m pytest -q contracts/tests/test_mock_api.py -k "isolated_feature_routers or safety_hold or provider or response_overlays"
```

The filtered test command should collect the role-related fixture and router cases. A filter that collects no tests has not validated a module.

## Daily Git workflow and troubleshooting

1. Start with git status --short --branch. Stay on feat/personalization-safety and preserve
   any local work. Fetch origin to see remote changes. Use the
   [safe synchronization steps](../TEAM_READINESS.md#synchronize-an-existing-branch)
   for your assigned branch and stop if histories have diverged.
2. Make one testable change in your owned area. Run the relevant tests,
   inspect git diff, and note any contract questions or limitations.
3. Share results for review. Get explicit approval before committing, pushing,
   or merging. Use a descriptive commit message and a PR for shared integration.

If pip or npm reports the wrong version, recheck the version commands above.
On Windows, use npm.cmd and the full virtual-environment Python path. If
port 8010 is busy, see the [mock troubleshooting guide](../MOCK_DEVELOPMENT.md#troubleshooting-and-limits).
Missing provider credentials are expected in mock mode. Gather no real patient data or provider keys for this workflow.

## Definition of done and integration handoff

- [ ] Implement and validate the owned change. Add focused unit and edge-case
  coverage and demonstrate compatibility using synthetic fixtures.
- [ ] Exercise all four statuses, missing critical inputs, denied actions, provider failure and fallback, and optional wearable input. Record which clinical policy still requires qualified review.
- [ ] Give P3 and P4 the review status and examples for each safety state, P1 the required inputs, and P5 the router and adapter imports, migration order and ownership assumptions.
- [ ] Record exact setup and test commands, observed results, known limitations,
  dependencies, interface changes that require approval, and integration
  steps. Leave shared wiring for P5 after review.
