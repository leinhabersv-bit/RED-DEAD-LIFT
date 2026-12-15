# SafeMove Phase 10 release runbook

## Revision and current state

- Main is `528d8e07b2974d93f25fb16b5f768f10a265ea1d` after [PR #64](https://github.com/leinhabersv-bit/RED-DEAD-LIFT/pull/64). Its Git tree matches candidate `957a348fcb652fa163925788287c99379db15870` exactly. Candidate production build, browser and database checks carry over to this tree. [Main CI](https://github.com/leinhabersv-bit/RED-DEAD-LIFT/actions/runs/49472154872)
- GitHub reports a successful [Vercel deployment check](https://vercel.com/leinhabersv-bits-projects/red-dead-lift-frontier/A9xG2tg7eryCaWgToVX4Ttv27Nem) under `leinhabersv-bits-projects/red-dead-lift-frontier`. Authenticated Vercel project and domain lookup failed with 403. The team authorization endpoint returned 404. The production alias revision and previous deployment ID require owner access.
- Public HTTPS checks on `https://red-dead-lift-frontier.vercel.app` returned 200 for home, the account deep link and `/health`. The account status route returned 200, `Cache-Control: no-store` and `configured: false`. An unauthenticated profile request returned 503. The account adapter catches invalid client settings and yields the same health response as missing configuration.
- The connected Supabase account shows one healthy project without verified Frontier ownership or mapping. Do not select it by name or status alone. No attributable Render service URL or management access was found.

## Target configuration

Keep the existing same-origin Vercel topology for this release. The Vite output is `frontend/dist`, and `api/index.py` handles the API. A split Render backend would require a deliberate change to routing. Existing relative `/api/*` calls stay on the Vercel origin even if a frontend environment variable is changed.

| Setting | Intended value |
| --- | --- |
| Production origin | `https://red-dead-lift-frontier.vercel.app`, subject to owner confirmation of the canonical domain |
| Browser build | `VITE_API_MODE=real`. For same-origin operation leave `VITE_API_BASE_URL` unset or set it to the canonical origin. Never use a local example URL in production. |
| Account browser build | `VITE_SUPABASE_URL` and `VITE_SUPABASE_PUBLISHABLE_KEY` from the approved production project. |
| Account API runtime | `SUPABASE_URL` and `SUPABASE_PUBLISHABLE_KEY` from the same project. Use `SUPABASE_SECRET_KEY` only for reviewed server operations needing elevated access. Never expose it in `VITE_*` or logs. |
| Optional providers | `ADAPTION_ENABLED=0`, `ELEVENLABS_ENABLED=0`. Keep the app deployment gates and the separate provider ledger disabled. |
| CORS | Same-origin requires no extra grant. If explicit cross-origin access is approved, add only the exact HTTPS frontend origin in `SAFEMOVE_CORS_ORIGINS`. The current app also includes two loopback dev origins by default. Confirm production preflights from approved and disallowed origins before relying on split hosting. |
| Supabase Auth | Site URL is the confirmed canonical origin. Allow only exact callbacks used by the approved flow, starting with the canonical root for the existing default confirmation redirect. Verify email confirmation, deep links, restore and sign-out with synthetic accounts. Preview callbacks must point to separate test Auth. Avoid a production wildcard. [Supabase redirects](https://supabase.com/docs/guides/auth/redirect-urls) |

Inspect settings by name and scope with the project owner. Verify build-time and runtime values against the project reference without exporting secrets. Use an isolated staging project for synthetic accounts. Host level `/health` is liveness only. `/api/account/status` reports configuration parsing. Auth readiness requires a real signed-in profile read and a cross-user denial in the intended environment.

## Activation sequence after approval

1. Confirm the Vercel project, production branch, exact deployment and rollback ID, approved Supabase project reference and owner. Review Vercel automatic domain assignment before any settings change or build.
2. Record a verified database backup and restore path. Compare the hosted migration ledger to the ten committed files in ascending timestamp order. Rehearse the missing suffix on a disposable clone. Apply only the confirmed missing suffix to the explicitly approved project. Application migrations include `20261215090000_atomic_screening_alert.sql`. `deployment/provider_admission.sql` is outside the migration chain. Preserve old report IDs and reissue consent where migration 9 made legacy authority ineligible.
3. Verify Auth, PostgREST grants, RLS, no anonymous and foreign-user access, and `private, no-store` report responses using a reviewed synthetic flow. Keep assessment-authority review routes and private publisher disabled on production unless independently approved. Browser replay remains descriptive. Test denied camera access and visual safety with AI flags off.
4. Verify the exact Vercel artifact and account configuration before assigning public traffic. Confirm HTTPS, health and configuration, then repeat authenticated A/B checks. Confirm no real test patient data or secrets reach logs. Protect previews and scope them to the staging environment.
5. Keep replay at the validated maximum of 240 samples per request. Vercel's default function request ceiling is 4.5 MB. Project-specific edge quotas and lower per-route body limits are unverified. Measure bounded synthetic traffic in staging and verify 413/rate-limit behavior there before opening higher-volume use. Logs should retain route, status, request ID and duration only. Exclude headers, keys, signed URLs, health details, pose payloads and PDFs. [Vercel function limits](https://vercel.com/docs/functions/limitations)

## Recovery

If auth, isolation, private caches or safety fail, pause affected writes and traffic. Keep providers off. Route traffic to the recorded prior compatible Vercel deployment, then recheck health and auth before reopening. App rollback cannot reverse consent invalidation or restore lost alerts. Prefer a reviewed forward repair. Restore the database only under an approved recovery plan with reconciliation for intervening writes. Vercel rollback has implications for subsequent automatic domain assignment. [Vercel rollback](https://vercel.com/docs/instant-rollback)

This preparation used public GETs and read-only account discovery. Application deployment, hosted writes and live provider requests require separate authorization.
