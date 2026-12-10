# SafeMove authentication and authorization

Milestone 7B adds shared authentication helpers. The existing FastAPI public
routes and API contract `1.0.0-draft.1` remain unchanged. Feature owners can
test the helpers in isolated routes and call the browser service without
building identity UI or connecting real application data.

## JWT verification

The development project's **public** Auth JWKS returned HTTP 200 and
published one ES256 P-256 verification key. That confirms public key
availability. Live signup, login, and access-token verification were outside
this milestone. Automated tests use locally generated keys and fake Auth
responses. [Supabase signing keys](https://supabase.com/docs/guides/auth/signing-keys)

- An ES256 or RS256 token must name a published signing key by `kid`.
  Verification pins the algorithm, key type, and ES256 curve, and uses the
  configured project's HTTPS JWKS URL. Token-supplied key URLs are ignored.
- The process caches JWKS for five minutes. A new key ID can trigger a
  refresh, with a short cooldown to bound repeated requests. Failed refreshes
  never extend expired cache entries. Currently valid cached keys can still
  verify tokens during an outage. A removed key may remain usable until the
  cache expires.
- For HS256, Supabase Auth's `GET /auth/v1/user` verifies the exact bearer
  token using the project publishable key. SafeMove checks the claims only
  after Auth succeeds and matches the returned user ID to `sub`. The
  verifier requires neither a JWT signing secret nor a Supabase secret key
  for this check. An asymmetric token with an invalid signature is denied
  without trying the legacy path. [Supabase JWT verification](https://supabase.com/docs/guides/auth/jwts)
- Both paths require the configured project issuer ending in `/auth/v1`,
  audience `authenticated`, role `authenticated`, a UUID subject, integer
  expiration and issued-at times, and a valid not-before claim when present.
  There is no clock grace period. Providers time out after four seconds per
  HTTP operation, with redirects and environment proxies disabled.

## Backend usage for P2

Use `CurrentUser` from `backend.app.authorization` as a FastAPI dependency.
For data access, inject `scoped_supabase` using FastAPI's `Depends`.
The dependency creates and closes a user-scoped Supabase client with the
verified caller's token. It checks that the configured project still matches
the issuer. A handler can use the resulting identity like this:

```python
from typing import Annotated

from fastapi import Depends
from supabase import Client

from backend.app.authorization import CurrentUser, require_owner, scoped_supabase

# Example dependency signature for an isolated P2 handler.
def handle_owned_resource(user: CurrentUser, db: Annotated[Client, Depends(scoped_supabase)]):
    row = load_from_user_scoped_repository(db, user.user_id)
    require_owner(user, row.owner_id)
    return row
```

The repository function in the example represents P2's future data layer.
Load owners from trusted storage. Caller-supplied IDs locate resources and
provide no evidence of ownership. Scope lookups to the verified user. Use
`require_owner` to conceal a cross-user record as 404 and `forbidden()` for
a known, denied operation. Missing or invalid bearer tokens receive a generic
401 with `WWW-Authenticate: Bearer`. Verification infrastructure failure
returns a generic 503 and the route does not execute.

`privileged_operation(user, authorize=...)` requires a trusted,
operation-specific server policy that explicitly allows the verified UUID.
Keep authorized work narrowly scoped. A user-supplied admin flag,
JWT user metadata, or possession of a regular session grants no elevated
permission. Ordinary handlers use `scoped_supabase`. Application checks
do not establish database isolation. Table and storage RLS policies and
cross-user tests are still required.

## Browser service for P3

Import `getConfiguredAuthService()` from `frontend/src/services/auth.ts`.
The service uses the existing browser client with PKCE. It exposes:

| Method | Result or purpose |
| --- | --- |
| `register(email, password)` | Returns a session state or `confirmation-required` when confirmation is pending |
| `login(email, password)`, `logout()` | Password sign-in and local sign-out |
| `getSession()`, `onAuthStateChange(listener)` | UI-safe session state and an unsubscribe function |
| `refreshSession()` | Refreshes the SDK session, sharing concurrent refresh attempts |
| `requestPasswordReset(email, redirectTo)`, `updatePassword(password)` | Requests recovery using a same-origin callback and completes the password update with a usable session |

Keep `authenticated`, `anonymous`, `disabled`, `rejected`, and
`unavailable` UI states distinct. An authenticated state supplies the user
ID and expiry for presentation. It carries no tokens. Release the event
subscription when a screen unmounts. Recheck the session when it regains focus
or an authenticated operation fails. Use a generic reset confirmation and
never display raw provider errors. Coordinate the allowed callback URL and
email confirmation policy before exercising recovery on a live project.

The service checks both SDK and token expiry and refreshes within 30 seconds
of expiry. Failed refreshes return no usable bearer. Logout blocks new bearer
retrieval and invalidates pending token work in the service. Clear screen data
and cancel in-flight API work on sign-out. Local logout does not promise
immediate invalidation of a JWT already issued by Supabase. The backend
remains the authority for identity and permissions. [Supabase sessions](https://supabase.com/docs/guides/auth/sessions)

## Authenticated API requests for P4

Use `createConfiguredApiClient()` from `frontend/src/services/api.ts`. For
protected real-mode operations it waits for a fresh bearer, including refresh
time in the request deadline. Anonymous or unusable sessions produce a local
401 and no HTTP request. Treat 401 as a session problem, 403 as a policy
denial, and 503 as temporary service unavailability. Public operations
skip token lookup. Real bearer requests require HTTPS outside loopback and
the configured mock origin is rejected before token lookup.
The mock client supplies only its synthetic development token, and the real
auth service stays disabled in mock mode. [Mock development](MOCK_DEVELOPMENT.md)

## Configuration and troubleshooting

- Follow [Supabase setup](SUPABASE_SETUP.md). The same project origin and
  publishable key are used on both sides. No new environment variables are
  required. Keep the Supabase secret key in the backend and keep local env
  files out of Git. CI uses generated signing keys and synthetic users.
- For 401 errors, check the session, project issuer, audience, and local
  clock. Treat 503 as a configuration, network, or provider problem. Review
  the public JWKS and service availability without logging the token or
  provider response body.
- For a disabled browser service, check real versus mock mode and the
  frontend public settings. When the browser rejects a recovery redirect,
  pass a path on the app's own origin and check the approved Supabase
  redirect list.

## Decisions before route integration

P5 and affected owners still need to approve the FastAPI exception adapter
that will map 401, 403, 404, and 503 to draft `ApiError` envelopes, the
contract annotation for `WWW-Authenticate`, the approved audience and
issuer policy, the meaning of privileged application roles, and revocation
requirements for sensitive actions. The helpers currently use FastAPI's
generic error detail. No shared wire contract changed.
