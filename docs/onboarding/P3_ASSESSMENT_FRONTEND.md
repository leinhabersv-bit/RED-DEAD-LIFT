# P3 — Assessment frontend onboarding

Work on **feat/assessment-ui**. Build onboarding and assessment UI in **frontend/src/features/onboarding/** and **frontend/src/features/assessment/**. Own their feature tests.

Coordinate with P5 before editing shared routing, frontend/src/App.tsx, frontend/src/services/, frontend/src/types/, Vite config, contracts/, or manifests. Coordinate with P1 on capture coordinates and with P2 before changing the interpretation of safety states. Read [AGENTS.md](../../AGENTS.md) and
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
git switch feat/assessment-ui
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
.\.venv\Scripts\python.exe -m backend.mock_api --scenario non-athlete-beginner
```

### macOS Terminal

```sh
python3.13 --version
node --version
npm --version
python3.13 -m venv .venv
./.venv/bin/python -m pip install -r backend/requirements.txt -r contracts/requirements.txt
npm --prefix frontend ci
SAFEMOVE_ENV=development SAFEMOVE_ENABLE_MOCK=1 ./.venv/bin/python -m backend.mock_api --scenario non-athlete-beginner
```

Wait for the Uvicorn startup message. In another terminal, run the check
for your OS. A mock response is synthetic even where the live wire format
has no data_mode field.

```powershell
$mockHeaders = @{ Authorization = ('Bearer ' + 'mock-user') }
Invoke-RestMethod 'http://127.0.0.1:8010/api/profile' -Headers $mockHeaders
```

```sh
mock_bearer=mock-user
curl --fail -H "Authorization: Bearer $mock_bearer" http://127.0.0.1:8010/api/profile
```

The profile endpoint returns classification non_athlete. The Vite starter loads at http://127.0.0.1:5173. Feature screens appear only after your own module is mounted in an isolated harness or integrated by P5.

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

Send ProfileRequest, InjuryRequest, PainRequest, SafetyCheckRequest, ScreeningRequest, and AnalyzeRequest. Consume UserProfile, SafetyDecision, ScreeningResponse, and AnalysisResponse. Use the generated types and select the mock through createConfiguredApiClient. Read the [contract guide](../../contracts/API_CONTRACTS.md)
and [OpenAPI draft](../../contracts/openapi.yaml). Start with the [profiles](../../contracts/fixtures/profiles.json), [safety](../../contracts/fixtures/safety.json), and [movement](../../contracts/fixtures/movement.json), especially profiles/non_athlete, safety/consult, movement/frame, and movement/analyze_camera_only.
Use the [mock scenario guide](../MOCK_DEVELOPMENT.md#select-a-scenario) to
switch cases. Keep fixtures synthetic.

Start the mock and Vite in separate terminals. Exercise the profile endpoint directly first. Develop and test feature components with typed synthetic payloads and keep any temporary preview inside your owned feature area. Use the mock-mode API client to cover profile submission, camera-only capture, and safety holds without editing shared App.tsx.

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

1. Start with git status --short --branch. Stay on feat/assessment-ui and preserve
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
If switching scenarios has no effect, restart Vite after changing its environment and check which client mockScenario override is in use.

## Definition of done and integration handoff

- [ ] Implement and validate the owned change. Add focused unit and edge-case
  coverage and demonstrate compatibility using synthetic fixtures.
- [ ] Exercise athlete and beginner onboarding, camera-only input, all safety outcomes, unavailable and cancelled requests, and the 33-slot landmark shape.
- [ ] Give P5 the component entry point, proposed navigation and loading states, mock scenario steps, and any capture assumptions that P1 has reviewed.
- [ ] Record exact setup and test commands, observed results, known limitations,
  dependencies, interface changes that require approval, and integration
  steps. Leave shared wiring for P5 after review.
