# Supabase development setup

SafeMove uses the existing `safemove-dev` project. This milestone supplies
shared configuration and a read-only connectivity verifier. The real
FastAPI route inventory and the draft wire contracts remain unchanged.

## Configure the Frontier Vercel project

Apply the SQL in [supabase/migrations](../supabase/migrations) in timestamp order. Enable email sign-in in Supabase and use the Frontier deployment as the Auth site URL. Set `SUPABASE_URL` and `VITE_SUPABASE_URL` to the same hosted project origin. Set `SUPABASE_PUBLISHABLE_KEY` and `VITE_SUPABASE_PUBLISHABLE_KEY` to that project's publishable key. The account profile, safety, and coaching endpoints use the authenticated caller's token and row-level security. These operations use the publishable key.

Redeploy the Vercel project after setting the browser variables. Open **Account safety and coaching** in the assessment overview and verify profile creation, a safety decision, and sign-out with a test account. Use synthetic answers for deployment checks.

## Configure locally

Use Python 3.13 and Node.js 24. Work from the repository root. Keep existing
`backend/.env` and `frontend/.env.local` files. If you need a new file, use
the appropriate example and fill it locally from the project's API settings.

### Windows PowerShell

```powershell
py -3.13 -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r backend/requirements.txt
npm.cmd --prefix frontend ci
if (-not (Test-Path backend/.env)) { Copy-Item backend/.env.example backend/.env }
if (-not (Test-Path frontend/.env.local)) { Copy-Item frontend/.env.example frontend/.env.local }
```

### macOS Terminal

```sh
python3.13 -m venv .venv
./.venv/bin/python -m pip install -r backend/requirements.txt
npm --prefix frontend ci
test -e backend/.env || cp backend/.env.example backend/.env
test -e frontend/.env.local || cp frontend/.env.example frontend/.env.local
```

| File and variable | Use |
| --- | --- |
| `backend/.env` · `SUPABASE_URL` | Hosted HTTPS project origin |
| `backend/.env` · `SUPABASE_PUBLISHABLE_KEY` | Public project key, paired with the caller's JWT for user-scoped HTTP requests |
| `backend/.env` · `SUPABASE_SECRET_KEY` | Backend-only key for explicitly authorized privileged work and the full connectivity verifier |
| `frontend/.env.local` · `VITE_SUPABASE_URL` | Public hosted HTTPS project origin |
| `frontend/.env.local` · `VITE_SUPABASE_PUBLISHABLE_KEY` | Browser-public project key |

Use the API origin from the project's Connect dialog. The exact Supabase
dashboard project root URL is also accepted and converted locally to the
API origin. Credentials go only to the resulting project origin. API paths,
query strings, custom domains, and local Supabase URLs are outside this
configuration. Backend process variables take precedence over a local file.
Existing backend `SUPABASE_ANON_KEY` and `SUPABASE_SERVICE_ROLE_KEY` names
work as legacy fallbacks with matching JWT roles. Prefer the current names.
[Supabase API keys](https://supabase.com/docs/guides/getting-started/api-keys)

## Verify live connectivity

Run the verifier only with an authorized development project configuration.
It reads local settings without printing them.

Windows PowerShell

```powershell
.\.venv\Scripts\python.exe -m backend.scripts.verify_supabase
```

macOS Terminal

```sh
./.venv/bin/python -m backend.scripts.verify_supabase
```

Expected result for a reachable project with both valid keys:

```text
Network: reachable (HTTP 401)
Publishable key: accepted (HTTP 200)
Secret key: accepted (HTTP 200)
```

The unauthenticated Auth health request establishes reachability and tests
whether the gateway requires a key. The publishable key then calls the same
health endpoint. The secret key reads the Data API's OpenAPI root status.
The verifier uses GET, does not query tables or read response bodies, and
does not follow redirects. Exit code 0 means both keys were accepted, 1
means verification was incomplete, and 2 signals invalid configuration.
A skipped secret check can mean the key is absent or the initial probe
could not establish an appropriate gateway response.

### Troubleshooting

- **Configuration error:** Check the supplied variable names and the project URL.
  Copy current keys from the correct project and keep the secret backend-only.
- **Network error or timeout:** Check DNS, firewall, TLS trust, and whether
  the project is awake. The verifier uses direct HTTPS and an eight-second
  HTTP timeout per request. It ignores environment proxy and TLS overrides.
- **Reachable with rejected key:** Check that the key belongs to this project
  and has not been revoked. A 401 or 403 on a keyed request means the gateway
  was reachable and did not accept the credential or access.
- **Inconclusive:** A redirect, service error, or an unexpectedly public
  health response leaves key validity unresolved. Check Supabase service and
  project health before trying again.

## Security and team handoff

- Keep both local env files ignored. Commit example files with empty
  placeholders only. Use approved secret storage for deployed backends.
  Keep credentials and sensitive database error bodies out of logs, issues,
  screenshots, and chat. Vite exposes an explicit allowlist and rejects
  privileged Supabase keys supplied through browser variables.
- **P2:** Use the [shared authentication dependency and scoped client](AUTHENTICATION.md)
  for future real user operations. The lower-level Supabase client factories
  are transport helpers. Fixture mode and CI use no credentials.
- **P3:** Use `getBrowserSupabase()` from
  `frontend/src/services/supabase.ts`. Handle its `ready`, `disabled`,
  or `invalid` state. It returns disabled in mock API mode without opening
  an SDK client. The browser SDK receives only the publishable key.
- Authentication UI, route-level enforcement, database schema and migrations,
  row-level security, and live feature integration remain separate milestones.
  Key acceptance verifies gateway configuration.
  Table access and user isolation require their own checks after approval.

The [mock development guide](MOCK_DEVELOPMENT.md) still applies. Automated
tests use synthetic settings and do not run the live verifier.
