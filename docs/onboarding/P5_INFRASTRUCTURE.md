# P5 — Infrastructure and integration onboarding

Work on **feat/infrastructure**. Maintain **contracts/**, shared backend and frontend schemas and entry points, **frontend/src/services/**, shared configuration and manifests, **.github/workflows/**, **backend/mock_api/**, deployment infrastructure, integration tests, and team documentation.

Coordinate with the owner before editing movement or ML, personalization or safety or provider code, migrations, or feature UI folders. Only wire shared routes after the relevant owners approve their interfaces and handoff. Read [AGENTS.md](../../AGENTS.md) and
the [team workflow](../TEAM_WORKFLOW.md) before editing.

## Requirements and branch setup

Install Git, Python 3.13, and Node.js 24 with npm. VS Code is optional. Use
Windows PowerShell on Windows or Terminal on macOS. Use the repository root,
the folder containing README.md and AGENTS.md, for the commands below.
For the workflow and secret checks, install the binary for your OS and CPU
and put it on your PATH. The audit used actionlint 1.7.12 and Gitleaks 8.30.1.
[actionlint release](https://github.com/rhysd/actionlint/releases/tag/v1.7.12) ·
[Gitleaks release](https://github.com/gitleaks/gitleaks/releases/tag/v8.30.1)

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
git switch feat/infrastructure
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
.\.venv\Scripts\python.exe -m backend.mock_api --scenario camera-only
```

### macOS Terminal

```sh
python3.13 --version
node --version
npm --version
python3.13 -m venv .venv
./.venv/bin/python -m pip install -r backend/requirements.txt -r contracts/requirements.txt
npm --prefix frontend ci
SAFEMOVE_ENV=development SAFEMOVE_ENABLE_MOCK=1 ./.venv/bin/python -m backend.mock_api --scenario camera-only
```

Wait for the Uvicorn startup message. In another terminal, run the check
for your OS. A mock response is synthetic even where the live wire format
has no data_mode field.

```powershell
$mockHeaders = @{ Authorization = ('Bearer ' + 'mock-user') }
Invoke-RestMethod 'http://127.0.0.1:8010/api/progress' -Headers $mockHeaders
```

```sh
mock_bearer=mock-user
curl --fail -H "Authorization: Bearer $mock_bearer" http://127.0.0.1:8010/api/progress
```

Progress contains a synthetic entry with a null wearable. The Vite starter remains independent, and the existing production API keeps its own route inventory.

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

Maintain OpenAPI operations, the Draft 2020-12 model bundle, generated Pydantic and TypeScript bindings, fixture validation, and draft review. Confirm the mock stays separate from the production app. Read the [contract guide](../../contracts/API_CONTRACTS.md)
and [OpenAPI draft](../../contracts/openapi.yaml). Start with the [fixture banks](../../contracts/fixtures), with coaching/screening_hold and coaching/provider_unavailable for integration boundaries and http/health for boot checks.
Use the [mock scenario guide](../MOCK_DEVELOPMENT.md#select-a-scenario) to
switch cases. Keep fixtures synthetic.

Run the mock server and Vite in separate terminals. Check the scenario
endpoint above, regenerate from reviewed contract changes, and run both
suites and frontend checks locally before requesting review.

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
.\.venv\Scripts\python.exe -m contracts.generate --check --typescript-fixtures
.\.venv\Scripts\python.exe .github/scripts/check_repository.py
actionlint .github/workflows/ci.yml
git diff --check
gitleaks git --no-banner --redact=100 --log-opts="--full-history -m HEAD"
```

macOS Terminal

```sh
./.venv/bin/python -m pytest -q backend/tests contracts/tests
(cd frontend && npm run lint && npm exec -- tsc -b && npm run test:api && npm run build)
./.venv/bin/python -m contracts.generate --check --typescript-fixtures
./.venv/bin/python .github/scripts/check_repository.py
actionlint .github/workflows/ci.yml
git diff --check
gitleaks git --no-banner --redact=100 --log-opts="--full-history -m HEAD"
```

The current frontend client suite reports six passing tests. Lint and TypeScript should exit successfully, and the build should write frontend/dist/.

## Daily Git workflow and troubleshooting

1. Start with git status --short --branch. Stay on feat/infrastructure and preserve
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
If generated files drift, inspect the canonical OpenAPI and model bundle before running python -m contracts.generate. Review the diff and verify hosted jobs against the exact revision rather than assuming a local pass carries over.

## Definition of done and integration handoff

- [ ] Implement and validate the owned change. Add focused unit and edge-case
  coverage and demonstrate compatibility using synthetic fixtures.
- [ ] Verify shared behavior across supported runners, fixture and binding drift, production mock-mode protection, secret scanning, and all existing checks. Record unverified conditions.
- [ ] Collect each owner's entry point, review sign-off, commands and outcomes, synthetic fixtures, open decisions, and authorization requirements before proposing coordinated integration.
- [ ] Record exact setup and test commands, observed results, known limitations,
  dependencies, interface changes that require approval, and integration
  steps. Leave shared wiring for P5 after review.
