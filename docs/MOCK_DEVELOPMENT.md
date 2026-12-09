# Independent mock development

The mock API serves synthetic fixtures for every operation in the
[SafeMove draft contract](../contracts/openapi.yaml), including profile, injury,
pain, safety, screening, movement, forecasts, recommendations, progress,
alerts, reports, coaching, voice, and integration status. It is a separate
loopback process. The existing FastAPI app serves real-mode health and starter
metadata. Its planned routes remain available only through this development
mock until integration.

## Start from the repository root

Install Python 3.13 and Node.js 24. Keep the server and Vite in separate
terminals. No Docker, provider account, or credentials are needed.

### Windows PowerShell

Terminal one:

```powershell
py -3.13 -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r backend/requirements.txt -r contracts/requirements.txt
npm.cmd --prefix frontend ci
$env:SAFEMOVE_ENV = 'development'
$env:SAFEMOVE_ENABLE_MOCK = '1'
.\.venv\Scripts\python.exe -m backend.mock_api --scenario healthy-athlete
```

Terminal two:

```powershell
$env:VITE_API_MODE = 'mock'
npm.cmd --prefix frontend run dev -- --host 127.0.0.1 --port 5173 --strictPort
```

Tests from the repository root:

```powershell
.\.venv\Scripts\python.exe -m pytest -q backend/tests contracts/tests
.\.venv\Scripts\python.exe -m contracts.generate --check --typescript-fixtures
npm.cmd --prefix frontend run test:api
```

### macOS Terminal and Linux

Terminal one:

```sh
python3.13 -m venv .venv
./.venv/bin/python -m pip install -r backend/requirements.txt -r contracts/requirements.txt
npm --prefix frontend ci
SAFEMOVE_ENV=development SAFEMOVE_ENABLE_MOCK=1 ./.venv/bin/python -m backend.mock_api --scenario healthy-athlete
```

Terminal two:

```sh
VITE_API_MODE=mock npm --prefix frontend run dev -- --host 127.0.0.1 --port 5173 --strictPort
```

Tests from the repository root:

```sh
./.venv/bin/python -m pytest -q backend/tests contracts/tests
./.venv/bin/python -m contracts.generate --check --typescript-fixtures
npm --prefix frontend run test:api
```

## Select a scenario

Set a server-wide default with `--scenario NAME`. Override it for one client
with `VITE_MOCK_SCENARIO`, the client's `mockScenario` option, or the
`X-SafeMove-Mock-Scenario` header on a direct request.

```sh
mock_bearer=mock-user
curl -H "Authorization: Bearer $mock_bearer" -H "X-SafeMove-Mock-Scenario: urgent" http://127.0.0.1:8010/api/alerts
```

```powershell
$mockBearer = 'mock-user'
curl.exe -H "Authorization: Bearer $mockBearer" -H "X-SafeMove-Mock-Scenario: urgent" http://127.0.0.1:8010/api/alerts
```

| Scenario | Development behavior |
| --- | --- |
| `healthy-athlete`, `non-athlete-beginner` | Athlete and beginner profile fixtures |
| `previous-knee-injury`, `persistent-pain`, `worsening-symptoms` | Caution with prior injury, consult with persistent symptoms, and consult with worsening symptoms |
| `eligible`, `caution`, `consult`, `urgent` | Four explicit synthetic safety states |
| `squat`, `lunge`, `running`, `jump`, `deadlift` | Default movement for progress and reports. Analyze and predict use the movement in the typed request body. |
| `low-confidence`, `abstention`, `movement-deterioration` | Pose uncertainty and abstention, or a synthetic forecast with a deterioration finding |
| `camera-only`, `synthetic-wearable` | Null or synthetic wearable data in progress |
| `provider-unavailable`, `urgent-provider-unavailable` | Text-only fallback, or an urgent hold that blocks fallback |
| `network-timeout` | Adds a five-second delay to protected requests. Use a shorter client timeout to exercise this state. |
| `invalid-request`, `unauthorized`, `server-error` | Injects structured 422, 401, or 500 responses on protected routes |

Use the same scenario throughout a synthetic assessment. The mock's
consult and urgent fixtures block actionable screening, coaching, and voice
responses, including provider fallback. Restricted analysis and forecast
abstain. Missing critical screening information selects the canned consult
fixture. These are scripted interaction states for development.

## Frontend API client

[createConfiguredApiClient](../frontend/src/services/api.ts) chooses mode and
base URL from Vite configuration. It exposes named OpenAPI operations with
generated request and response types:

```ts
import { createConfiguredApiClient } from "../../services/api.ts";

const api = createConfiguredApiClient({ mockScenario: "camera-only" });
const controller = new AbortController();
const result = await api.request("getProgress", { query: { limit: 20 } }, {
    signal: controller.signal,
    onState: state => console.debug(state.status),
});
```

The client returns `success`, `error`, `unavailable`, or `cancelled`.
`onState` receives `loading` before the final result. The default timeout
is four seconds per attempt. Set `timeoutMs` per client or request, or set
`retryReads: false` to disable retries. It retries a GET at most once for a
network error, timeout, or eligible transient HTTP response, and respects a
server retry delay by leaving the retry to the caller. POST and PUT requests
are never replayed. The `getToken` callback supplies optional real-mode bearer
auth on protected operations. Mock mode sends only the synthetic `mock-user`
token, and real mode rejects a response marked `X-SafeMove-Mode: mock`.

| Setting | Default or purpose |
| --- | --- |
| `VITE_API_MODE` | `real` by default. Set `mock` explicitly for Vite development. |
| `VITE_API_BASE_URL` | Real API base URL. Defaults to browser origin when unset. Use `http://127.0.0.1:8000` for the local existing FastAPI app. |
| `VITE_MOCK_API_BASE_URL` | `http://127.0.0.1:8010`. Also accepts a loopback localhost URL over HTTP. |
| `VITE_MOCK_SCENARIO` | Optional. If unset, the mock server's default applies. |
| `SAFEMOVE_ENV`, `SAFEMOVE_ENABLE_MOCK` | Set to `development` and `1` in the mock process. The launcher binds to loopback. |

Use [frontend/.env.example](../frontend/.env.example) and
[the root .env.example](../.env.example) as templates. Vite can read ignored
`frontend/.env.local`; export server settings explicitly in the terminal.
The root provider entries are optional placeholders for future server-side
configuration. Mocks ignore them. A missing real bearer token leaves the
request unauthenticated, and mock mode needs no provider credentials. Keep
secrets out of every `VITE_` variable.

To switch to real mode, set `VITE_API_MODE=real`, set the real base URL, and
restart Vite. Run the existing FastAPI app from the root with
`python -m uvicorn backend.app.main:app --host 127.0.0.1 --port 8000` using the
project environment. Mock and real deployments use separate entry points.
Vite refuses a build explicitly configured for mock mode.

## Team handoff

| Owner | Independent workflow |
| --- | --- |
| P1 | Use `backend.mock_api.fixtures.load_fixture("movement/analyze_camera_only")` and the landmark, forecast, and abstention fixtures in isolated router tests. Use `build_response("AnalysisResponse", payload)` to check your own output. |
| P2 | Substitute `FixtureStore`, `CoachingFixtures`, or `VoiceFixtures` through a local dependency override. Test consult, urgent, and provider-outage scenarios without touching providers or P1 logic. |
| P3 | Use the configured client for profile, injury, pain, safety, and assessment work. Start with `non-athlete-beginner`, then exercise `previous-knee-injury`, `consult`, and `urgent`. |
| P4 | Use the same client for coaching, progress, report, alert, voice, and provider status flows. Exercise `low-confidence`, `provider-unavailable`, and `network-timeout`. |
| P5 | Maintains generated operation bindings, shared client, mock infrastructure, CI, and contract drift checks. Owns later registration of reviewed routes. |

See the [isolated router test examples](../contracts/tests/test_mock_api.py)
and [contract guide](../contracts/API_CONTRACTS.md) for fixture validation.
Run `python -m contracts.generate` after an approved OpenAPI change.

## Troubleshooting and limits

- **Connection refused or CORS failure:** Verify the server is running on
  `127.0.0.1:8010` and Vite uses port `5173`. The mock accepts only
  `localhost` and `127.0.0.1` hosts and the two Vite loopback origins on
  port 5173. To change the API port, pass `--port` to the server and update
  `VITE_MOCK_API_BASE_URL`.
- **401, 422, or mode error:** Check the selected scenario and mode. Direct
  calls to protected mock routes need the synthetic bearer token. Mock requests
  reject `data_mode: real`. For a production build, select real mode or
  remove the mock setting.
- **Timeout appears late:** The default client can make two GET attempts.
  Turn off read retries to demonstrate a single timeout.
- **Unchanged data after a write:** Reads and writes use stateless fixtures.
  Valid writes return a synthetic response but do not persist. Fixture pages
  contain at most one item and issue no cursors. Mock auth tests request
  handling only. User authorization, consent enforcement, real provider calls,
  uploads, and persistence belong to later integration.
- **No audio or PDF download:** Voice responses are synthetic text with null
  audio. Reports return JSON with no PDF asset. No camera capture, scoring,
  prediction, medical decisions, or smartwatch connectivity runs in the server.
