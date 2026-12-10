# SafeMove environment strategy

Keep local development, mock development, staging, and production distinct.
Each deployable target gets a pinned source revision, approved origins,
explicitly scoped secrets and its own data boundary. Configuration names below
describe existing settings or a proposed hosting policy. Values and domains for
actual hosted environments are assigned during approved provisioning.

| Environment | App and API mode | Data and secrets | Origins and auth |
| --- | --- | --- | --- |
| Local development | `SAFEMOVE_ENV=development`, `SAFEMOVE_ENABLE_MOCK=0`, frontend real client against the local API when integration is needed. | Use developer-only local files and synthetic data by default. A separately approved dev Supabase tenant may be configured for narrow checks. Both providers off. | Bind to loopback. Use an exact local UI origin consistently for Vite, CORS and approved development Auth callbacks. |
| Mock development | Run Vite in dev with `VITE_API_MODE=mock`. The loopback fixture API requires `SAFEMOVE_ENV=development` and `SAFEMOVE_ENABLE_MOCK=1`. | Synthetic fixtures only. No Supabase credentials, provider keys, login, or real account state. The provider loader resolves this mode as mock and disables both providers. | Loopback-only frontend and API. No hosted callback. The mock token is scoped to the local fixture service. |
| Staging | Synthetic candidate initially uses a separate static fixture entry point. An integrated staging candidate uses real-mode client and hardened production configuration values (`SAFEMOVE_ENV=production` with mock flag off). The current provider loader has no `staging` mode. | Separate staging host projects and Supabase tenant. Synthetic test accounts only until all authenticated-data gates are passed and data use is approved. No production keys or copied production rows. Both providers off during initial acceptance. | Stable staging HTTPS UI and API origins. Set the staging Auth Site URL to the staging UI. Allow exact tested staging callbacks on that UI only. |
| Production | Approved release artifact, production configuration, real API mode, and mock disabled. | Dedicated production service and Supabase tenant. Use server secret storage. Providers remain off until approved for this environment. Use the approved retention and deletion rules. | Canonical production HTTPS origins. Exact callback allowlist on the production UI. Gate internal diagnostics separately from public health. |

Do not set staging to mock development or reuse a production project in a
preview. Preview deployments are fixture-only unless reviewed as a dedicated
isolated target. A build's `VITE_` values are public and fixed in the emitted
assets. Promote a pinned source revision with target-specific settings and
rerun gate checks for each artifact.

## Configuration inventory

| Settings | Exposure and use |
| --- | --- |
| `VITE_API_MODE`, `VITE_API_BASE_URL` | Public frontend mode and configured API origin. A hosted integrated build uses real mode and the approved HTTPS API. |
| `VITE_MOCK_API_BASE_URL`, `VITE_MOCK_SCENARIO` | Public development-only selectors. Omit from hosted integrated and production builds. A hosted synthetic entry point must use its reviewed fixture strategy. |
| `VITE_SUPABASE_URL`, `VITE_SUPABASE_PUBLISHABLE_KEY` | Public Auth/Data API project URL and publishable key. Configure only after the target's auth and policy gates. Publishable keys rely on RLS and scoped roles. |
| `VITE_POSE_WASM_URL`, `VITE_POSE_MODEL_URL`, `VITE_POSE_DELEGATE` | Public asset/delegate settings documented on P3. These names are not in P5's current Vite allowlist. Review and validate their exposure before depending on overrides. |
| `SAFEMOVE_ENV`, `SAFEMOVE_ENABLE_MOCK` | Backend mode and mock opt-in. Use only for the intended mode. Keep demo and fallback repositories out of the hosted real entry point. |
| `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY` | Backend project origin and publishable key. These may also be public on their frontend equivalents. The backend supports `SUPABASE_ANON_KEY` as a legacy alias. |
| `SUPABASE_SECRET_KEY`, `SUPABASE_SERVICE_ROLE_KEY` | Backend-only elevated auth. The latter is a legacy alias. Provision only when an approved server operation requires privilege. Never substitute either for a user-scoped client. |
| `ADAPTION_ENABLED`, `ELEVENLABS_ENABLED` | Backend-only enablement flags. Default off. Enable only on a named environment after separate approval. Independently review P2 adapter switches so backend defaults cannot be bypassed. |
| `ADAPTION_API_KEY`, `ELEVENLABS_API_KEY` | Backend-only provider credentials. Never put them in Vite settings, build logs, preview variables or CI. Rotate by environment and least-privilege scope. |
| `ADAPTION_BASE_URL`, `ADAPTION_ORGANIZATION_ID`, `ADAPTION_MODEL_ID`, `ELEVENLABS_BASE_URL`, `ELEVENLABS_MODEL_ID`, `ELEVENLABS_VOICE_ID`, and each provider's `*_TIMEOUT_SECONDS` / `*_MAX_RETRIES` | Server configuration. Use documented HTTPS origins and approved workspace IDs. Provider policies keep potentially billable operations single-attempt regardless of the retry setting. |
| `PORT`, `PYTHON_VERSION` | Hosting/runtime settings. Render supplies the port. Pin the reviewed Python release. Use an explicit one-worker start command for the first staging candidate. |

CORS allowlisting, health/readiness wiring and request-size/rate controls are
implementation gates. The current FastAPI app only has the explicit loopback
origin allowlist. Do not assume a new environment variable will override it.

## Origin and redirect policy

- Web and API origins are exact scheme, host and port combinations. Allow only
  the matching UI origin at the backend, with the reviewed methods and headers
  such as `Authorization` and `Content-Type`. Require HTTPS outside loopback.
  Keep cookie credential support off unless an approved flow requires it.
  Never add wildcard production CORS or use CORS as an ownership check.
- Configure Supabase Site URL and confirmation/recovery redirect URLs for the
  exact app origin and reviewed paths. Require same-origin recovery redirects
  in the frontend. Test deep links, expired links, sign-out and wrong-origin
  rejection. Keep unapproved wildcard preview domains out of shared project
  allowlists. The callback path is settled with P3 and P5 before exposure.
  [Supabase redirect rules](https://supabase.com/docs/guides/auth/redirect-urls)
- Restrict the browser's outbound destinations in deployed security policy
  to the required API, Auth and approved asset origins. Use least-privilege
  camera permissions and opt-in local capture. Keep direct media and storage
  routes private. Review cross-origin model/WASM headers when assets are hosted
  separately.

## Secrets, health, and logs

- Keep real `.env` files ignored. Inject secrets only into the appropriate
  backend runtime via an approved secret store. Restrict who can read or
  change the host configuration. Record metadata such as secret owner, purpose
  and rotation date rather than values. Use short-scope deploy credentials
  only after approval. Current CI needs no runtime secrets.
- Use generic `/health` for liveness. Maintain an internal or operator-only
  readiness evidence path for required config and project compatibility,
  approved API routes and the current database revision. Configure unauthenticated
  status output without provider internals, user identifiers or admin keys.
  Optional AI failures leave readiness and visual guidance independent.
- Log environment, revision, fixed route template, status, elapsed time and
  a server-generated correlation ID. Redact headers, cookies, tokens, query
  strings, signed report links, request and response bodies, prompts, symptoms,
  camera frames and recordings. Check platform, reverse proxy and app logs
  separately. Disable raw access logs where the logging layer cannot redact
  them. Verify retention, access controls and deletion in a synthetic drill.
  [Provider observability](PROVIDER_RELIABILITY.md#observability)
