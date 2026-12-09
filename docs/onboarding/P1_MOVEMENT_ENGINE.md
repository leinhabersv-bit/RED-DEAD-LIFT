# P1 — Movement engine onboarding

Work on **feat/movement-engine**. Build movement analysis and forecasting in **backend/app/movement/** and **ml/**. Own movement-specific tests, including landmark handling, joint angles, confidence and abstention, and all five supported movements.

Coordinate with P2 before touching safety, personalization, or provider code. Coordinate with P5 before editing backend/app/main.py, backend/app/schemas/, contracts/, dependency manifests, or CI. Ask P3 before changing capture UI. Read [AGENTS.md](../../AGENTS.md) and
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
git switch feat/movement-engine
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
.\.venv\Scripts\python.exe -m backend.mock_api --scenario low-confidence
```

### macOS Terminal

```sh
python3.13 --version
node --version
npm --version
python3.13 -m venv .venv
./.venv/bin/python -m pip install -r backend/requirements.txt -r contracts/requirements.txt
npm --prefix frontend ci
SAFEMOVE_ENV=development SAFEMOVE_ENABLE_MOCK=1 ./.venv/bin/python -m backend.mock_api --scenario low-confidence
```

Wait for the Uvicorn startup message. In another terminal, run the check
for your OS. A mock response is synthetic even where the live wire format
has no data_mode field.

```powershell
Invoke-RestMethod 'http://127.0.0.1:8010/health'
```

```sh
curl --fail http://127.0.0.1:8010/health
```

The mock health endpoint reports healthy. The low-confidence scenario returns an abstained analysis with a null score when the typed AnalyzeRequest is submitted.

## Contract and independent development

Consume AssessmentSession, LandmarkFrame, AnalyzeRequest, and PredictRequest. Produce AnalysisResponse, ForecastResponse, findings, baselines, and ghost skeleton data. Preserve 33 landmarks in MediaPipe index order, missing slots, units, coordinate metadata, and measured versus predicted provenance. Read the [contract guide](../../contracts/API_CONTRACTS.md)
and [OpenAPI draft](../../contracts/openapi.yaml). Start with the [movement fixtures](../../contracts/fixtures/movement.json), especially movement/analyze_camera_only, movement/low_confidence, movement/forecast, and movement/ghost.
Use the [mock scenario guide](../MOCK_DEVELOPMENT.md#select-a-scenario) to
switch cases. Keep fixtures synthetic.

Put algorithm code behind a function or feature router in the movement folder. Load movement/analyze_camera_only with backend.mock_api.fixtures.load_fixture and validate your result with build_response using AnalysisResponse or ForecastResponse. Mount only your router in a temporary FastAPI app inside your test. The isolated test example runs today. Add your own test cases when the module exists.

## Run tests

Use a fresh terminal from the root for these commands. Python’s shared suite
contains 153 passing tests on the audited foundation. Expect the existing
Starlette TestClient deprecation warning. When you add tests, report the
actual new count and failures.

Windows PowerShell

```powershell
.\.venv\Scripts\python.exe -m pytest -q backend/tests contracts/tests
.\.venv\Scripts\python.exe -m pytest -q contracts/tests/test_mock_api.py -k "isolated_feature_routers or analyzeMovement or predictMovement"
```

macOS Terminal

```sh
./.venv/bin/python -m pytest -q backend/tests contracts/tests
./.venv/bin/python -m pytest -q contracts/tests/test_mock_api.py -k "isolated_feature_routers or analyzeMovement or predictMovement"
```

The filtered test command should collect the role-related fixture and router cases. A filter that collects no tests has not validated a module.

## Daily Git workflow and troubleshooting

1. Start with git status --short --branch. Stay on feat/movement-engine and preserve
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
Treat 32 or 34 landmarks as malformed input. Test null slots and low confidence independently of any camera or provider.

## Definition of done and integration handoff

- [ ] Implement and validate the owned change. Add focused unit and edge-case
  coverage and demonstrate compatibility using synthetic fixtures.
- [ ] Test all five movements, malformed landmarks, low-confidence abstention, and the distinction between observed and predicted results.
- [ ] Give P3 the coordinate and mirroring assumptions, P2 the result and abstention fixtures, and P5 the router import, supported inputs, and execution results.
- [ ] Record exact setup and test commands, observed results, known limitations,
  dependencies, interface changes that require approval, and integration
  steps. Leave shared wiring for P5 after review.
