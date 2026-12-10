# RED-DEAD-LIFT

[Red Dead Lift Frontier](https://red-dead-lift-frontier.vercel.app/) is the production site. See the [frontend guide](frontend/README.md) for the live API and local development commands.

## Team engineering

- [Shared agent instructions and engineering standards](AGENTS.md)
- [Developer ownership and handoffs](docs/TEAM_WORKFLOW.md)
- [Draft API contracts, validation, and team handoff](contracts/API_CONTRACTS.md)
- [Independent mock development and scenario guide](docs/MOCK_DEVELOPMENT.md)
- [Team readiness, branch plan, onboarding, and Codex prompts](docs/TEAM_READINESS.md)
- [Secure Supabase setup and connectivity verification](docs/SUPABASE_SETUP.md)
- [Authentication and authorization handoff](docs/AUTHENTICATION.md)
- [Database architecture proposal](docs/DATABASE_ARCHITECTURE.md)
- [Database migration and local validation plan](docs/DATABASE_MIGRATION_PLAN.md)
- [Database and private Storage security matrix](docs/DATABASE_SECURITY_MATRIX.md)
- [External AI provider infrastructure and handoff](docs/AI_PROVIDER_INFRASTRUCTURE.md)
- [Adaption setup, catalog verification, and evaluation](docs/ADAPTION_INTEGRATION.md)
- [ElevenLabs setup, catalog verification, and voice handoff](docs/ELEVENLABS_INTEGRATION.md)
- [Provider resilience and offline verification](docs/PROVIDER_RELIABILITY.md)
- [Staging provider failure runbook](docs/PROVIDER_FAILURE_RUNBOOK.md)
- [Staging and production deployment architecture](docs/DEPLOYMENT_ARCHITECTURE.md)
- [Repository audit and team integration readiness](docs/INTEGRATION_READINESS.md)
- [Environment isolation and configuration](docs/ENVIRONMENT_STRATEGY.md)
- [Release gates, verification, and rollback](docs/RELEASE_CHECKLIST.md)

- [Onboarding and movement assessment](docs/P3_INTEGRATION.md)
- [Personalization and user intelligence API](docs/user-intelligence-api.md)
- [Screening and movement guidance API](docs/movement-guidance-api.md)
- [Longitudinal progress API](docs/longitudinal-progress-api.md)
- [Coaching and voice integration](docs/external-ai-integration.md)
- [Assessment PDF downloads](docs/reports-api.md)

## Mock development quick start

Use [the platform-specific commands](docs/MOCK_DEVELOPMENT.md#start-from-the-repository-root)
with Python 3.13 and Node 24. Start the fixture server separately from Vite.
For macOS and Linux, from the repository root:

```sh
python3.13 -m venv .venv
./.venv/bin/python -m pip install -r backend/requirements.txt -r contracts/requirements.txt
npm --prefix frontend ci
SAFEMOVE_ENV=development SAFEMOVE_ENABLE_MOCK=1 ./.venv/bin/python -m backend.mock_api
```

In a second terminal from the repository root:

```sh
VITE_API_MODE=mock npm --prefix frontend run dev -- --host 127.0.0.1 --port 5173 --strictPort
```

The fixture API listens on `127.0.0.1:8010` and Vite listens on
`127.0.0.1:5173`. Feature modules opt into the shared API client when they are
ready. The Frontier homepage includes the movement library and camera setup guides.

## Backend setup and tests

Install Python 3.13 and run these commands from the repository root. The
supported development setup uses a root-level `.venv`. Uvicorn can use
`uvloop` on macOS and Linux and falls back to Python's asyncio on Windows.

### Windows PowerShell

```powershell
py -3.13 -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r backend/requirements.txt
.\.venv\Scripts\python.exe -m pytest -q
```

To run the same suite with `backend/` as the working directory:

```powershell
cd backend
..\.venv\Scripts\python.exe -m pytest -q
```

### macOS Terminal

```sh
python3.13 -m venv .venv
./.venv/bin/python -m pip install -r backend/requirements.txt
./.venv/bin/python -m pytest -q
```

To run the same suite with `backend/` as the working directory:

```sh
cd backend
../.venv/bin/python -m pytest -q
```

Both working directories use the root `pytest.ini` to resolve imports from
`backend/`. The health tests run without external service credentials.

## Continuous integration

The [CI workflow](.github/workflows/ci.yml) runs on pushes to `main` and
`feat/**` and on pull requests targeting `main`. New runs cancel older runs
for the same event type and ref. CI uses read-only repository access and requires
no external service credentials.

- **Frontend CI** uses Node.js 24 on Ubuntu. It caches npm downloads by
  `frontend/package-lock.json` and checks installation, lint, types, the API
  client, and the build.
- **Backend CI** uses Python 3.13 on Ubuntu, Windows, and macOS. It caches pip
  downloads by `backend/requirements.txt`, checks dependency consistency,
  imports the FastAPI app, verifies that Windows excludes `uvloop`, and
  runs pytest from the repository root.
- **API contracts** validates the OpenAPI draft, shared schemas, generated
  bindings, synthetic fixtures, and mock API on Ubuntu, Windows, and macOS. The
  [contract guide](contracts/API_CONTRACTS.md#validate-locally) lists the commands.
- **Repository integrity** checks tracked JSON (including TypeScript's JSON
  with comments), accidental environment and dependency files, and whitespace
  in the push or PR diff. Gitleaks scans Git
  history reachable from the checked-out commit and redacts findings in logs.
  Only `.env.example` is allowed among tracked dotenv files, and examples must
  contain placeholder values.

### Reproduce a CI failure locally

For frontend failures, run these commands from `frontend/` with Node.js 24.
If `npm ci` reports a manifest mismatch, update and review
`package-lock.json` alongside the intended dependency change.

```sh
npm ci
npm run lint
npm exec -- tsc -b
npm run test:api
npm run build
```

For backend failures, use the Python 3.13 virtual environment configured
above. From the repository root, run the following with that environment's
`python` command. On Windows, use a fresh virtual environment when verifying
that the requirement marker excludes `uvloop`.

```sh
python -m pip check
python -c "from fastapi import FastAPI; from backend.app.main import app; assert isinstance(app, FastAPI)"
python -m pytest -q
```

For integrity failures, run these checks from the repository root with Python
3.13 and the Gitleaks version pinned in the workflow. The whitespace command
checks local changes against your local `origin/main`; use the base SHA shown
in the GitHub event when reproducing a specific push or PR comparison.

```sh
python .github/scripts/check_repository.py
git diff --check origin/main
gitleaks git --no-banner --redact=100 --log-opts="--full-history -m HEAD"
gitleaks git --staged --no-banner --redact=100
```

If integrity flags a local-only file, remove it from the Git index and keep it
ignored. If Gitleaks reports a real credential, revoke or rotate it and notify
the repository maintainers. A later deletion leaves the credential in history.
