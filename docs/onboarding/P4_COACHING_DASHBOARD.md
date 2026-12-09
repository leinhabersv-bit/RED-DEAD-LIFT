# P4 — Coaching dashboard onboarding

Work on **feat/coaching-dashboard**. Build coaching, dashboard, and voice UI in **frontend/src/features/coaching/**, **frontend/src/features/dashboard/**, and **frontend/src/features/voice/**. Own their feature tests.

Coordinate with P5 before editing shared routes, frontend/src/App.tsx, frontend/src/services/, frontend/src/types/, contracts/, or manifests. P2 owns backend coaching and voice adapters. Coordinate with P1 and P2 about movement evidence and safety status. Read [AGENTS.md](../../AGENTS.md) and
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
git switch feat/coaching-dashboard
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
.\.venv\Scripts\python.exe -m backend.mock_api --scenario provider-unavailable
```

### macOS Terminal

```sh
python3.13 --version
node --version
npm --version
python3.13 -m venv .venv
./.venv/bin/python -m pip install -r backend/requirements.txt -r contracts/requirements.txt
npm --prefix frontend ci
SAFEMOVE_ENV=development SAFEMOVE_ENABLE_MOCK=1 ./.venv/bin/python -m backend.mock_api --scenario provider-unavailable
```

Wait for the Uvicorn startup message. In another terminal, run the check
for your OS. A mock response is synthetic even where the live wire format
has no data_mode field.

```powershell
$mockHeaders = @{ Authorization = ('Bearer ' + 'mock-user') }
Invoke-RestMethod 'http://127.0.0.1:8010/api/integrations/status' -Headers $mockHeaders
```

```sh
mock_bearer=mock-user
curl --fail -H "Authorization: Bearer $mock_bearer" http://127.0.0.1:8010/api/integrations/status
```

Provider capabilities report unavailable with synthetic failures. The Vite starter loads at http://127.0.0.1:5173. The mock voice fallback is text-only.

### Start Vite in a second terminal

Run from the same repository root. Closing either terminal stops that service.
Open [the local Vite page](http://127.0.0.1:5173).

Windows PowerShell

```powershell
$env:VITE_API_MODE = 'mock'
npm.cmd --prefix frontend run dev -- --host 127.0.0.1 --port 5173 --strictPort
```

macOS Terminal

```sh
VITE_API_MODE=mock npm --prefix frontend run dev -- --host 127.0.0.1 --port 5173 --strictPort
```

## Contract and independent development

Send RecommendationRequest, ExplainRequest, VoiceSpeakRequest, and VoiceChatRequest. Consume CoachingResponse, ExplainResponse, VoiceResult, ProgressPage, AlertsPage, AssessmentReport, and IntegrationStatus. Handle blocked, unavailable, fallback, text-only, and abstained results distinctly. Read the [contract guide](../../contracts/API_CONTRACTS.md)
and [OpenAPI draft](../../contracts/openapi.yaml). Start with the [coaching fixtures](../../contracts/fixtures/coaching.json), [safety](../../contracts/fixtures/safety.json), and [movement](../../contracts/fixtures/movement.json), especially coaching/progress, coaching/voice_coaching, and coaching/provider_unavailable.
Use the [mock scenario guide](../MOCK_DEVELOPMENT.md#select-a-scenario) to
switch cases. Keep fixtures synthetic.

Start Vite and the mock server in separate terminals and confirm the integration status endpoint. Build feature components against generated types or the configured client. Preview with a feature-local harness and let P5 register shared routes. Switch to urgent-provider-unavailable to verify that held sessions still show no actionable content.

## Run tests

Use a fresh terminal from the root for these commands. Python’s shared suite
contains 153 passing tests on the audited foundation. Expect the existing
Starlette TestClient deprecation warning. When you add tests, report the
actual new count and failures.

Windows PowerShell

```powershell
.\.venv\Scripts\python.exe -m pytest -q backend/tests contracts/tests
Push-Location frontend
npm.cmd run lint
npm.cmd exec -- tsc -b
npm.cmd run test:api
npm.cmd run build
Pop-Location
```

macOS Terminal

```sh
./.venv/bin/python -m pytest -q backend/tests contracts/tests
(cd frontend && npm run lint && npm exec -- tsc -b && npm run test:api && npm run build)
```

The current frontend client suite reports six passing tests. Lint and TypeScript should exit successfully, and the build should write frontend/dist/.

## Daily Git workflow and troubleshooting

1. Start with git status --short --branch. Stay on feat/coaching-dashboard and preserve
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
Null audio in a fixture is expected. Verify the text state and do not assume the mock exposes a playable URL or a downloadable PDF.

## Definition of done and integration handoff

- [ ] Implement and validate the owned change. Add focused unit and edge-case
  coverage and demonstrate compatibility using synthetic fixtures.
- [ ] Cover unavailable providers, urgent holds, low confidence, delayed requests, text-only voice, and the distinction between a score-point change and a relative percent.
- [ ] Give P5 the feature entry points and state-to-UI map, P2 the provider and safety states the UI consumes, and P1 any evidence or display assumptions.
- [ ] Record exact setup and test commands, observed results, known limitations,
  dependencies, interface changes that require approval, and integration
  steps. Leave shared wiring for P5 after review.
