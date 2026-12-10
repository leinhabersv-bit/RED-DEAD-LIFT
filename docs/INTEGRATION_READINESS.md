# SafeMove integration readiness

Audit snapshot for December 10, 2026. Local execution covered the
`feat/infrastructure` worktree at `ad7c10b`, including the existing uncommitted
Milestone 8D patch. At entry, that patch had eight modified tracked files and
five untracked files. The index was empty. Hosted CI reflects committed tips
only. GitHub branch and PR metadata were queried read-only with the GitHub
connector. No local tracking refs were updated.

## Published branches and CI

Counts compare each published tip to the published infrastructure tip. The
columns count commits unique to the respective side of the merge base. Push
CI is the observed run for that exact tip. [GitHub branches](https://github.com/leinhabersv-bit/RED-DEAD-LIFT/branches)

| Published branch | Tip and commit subject | Branch only | Infrastructure only | Push CI |
| --- | --- | ---: | ---: | --- |
| `main` | `e6bbbe5` Merge #14, assessment inner layout | 25 | 6 | [Passed](https://github.com/leinhabersv-bit/RED-DEAD-LIFT/actions/runs/48487355714) |
| `feat/infrastructure` | `ad7c10b` Prepare ElevenLabs catalog and voice infrastructure | 0 | 0 | [Passed](https://github.com/leinhabersv-bit/RED-DEAD-LIFT/actions/runs/48502703475) |
| `feat/personalization-safety` | `284a919` Add personalization, safety, and progress features | 1 | 15 | No matching push or PR run returned |
| `feat/assessment-ui` | `77e56bb` Tune landing and assessment for phones and laptops | 21 | 6 | [Failed](https://github.com/leinhabersv-bit/RED-DEAD-LIFT/actions/runs/48368624519) |
| `feat/assessment-inner-layout` | `bf9fa68` Reorganize the onboarding and safety screens | 24 | 6 | [Passed](https://github.com/leinhabersv-bit/RED-DEAD-LIFT/actions/runs/48487342018) |
| `feat/frontend-site-cleanup` | `6e91155` Update frontend entry and remove starter assets | 4 | 6 | [Passed](https://github.com/leinhabersv-bit/RED-DEAD-LIFT/actions/runs/48482223152) |
| `feat/frontier-assessment-design` | `97d782d` Restyle the assessment overview to match Frontier | 20 | 6 | [Passed](https://github.com/leinhabersv-bit/RED-DEAD-LIFT/actions/runs/48485792920) |
| `feat/frontier-assessment-polish` | `86c33a3` Polish Frontier's full assessment journey | 22 | 6 | [Passed](https://github.com/leinhabersv-bit/RED-DEAD-LIFT/actions/runs/48486604927) |
| `feat/frontier-backend` | `3bbc699` Improve Frontier layout and controls on phones | 7 | 6 | [Passed](https://github.com/leinhabersv-bit/RED-DEAD-LIFT/actions/runs/48483119897) |
| `feat/frontier-team-integration` | `ba4cf0b` Keep assessment home navigation visible on phones | 18 | 6 | [Passed](https://github.com/leinhabersv-bit/RED-DEAD-LIFT/actions/runs/48484783449) |
| `feat/mobile-hero-blend` | `0947a84` Blend mobile artwork into the Frontier hero | 11 | 6 | [Passed](https://github.com/leinhabersv-bit/RED-DEAD-LIFT/actions/runs/48484011461) |
| `feat/mobile-movement-art` | `45ab7c4` Give deadlift artwork a clearer mobile frame | 9 | 6 | [Passed](https://github.com/leinhabersv-bit/RED-DEAD-LIFT/actions/runs/48483693320) |
| `feat/western-ui` | `814edbb` Restyle movement assessment site with Frontier art | 2 | 6 | [Passed](https://github.com/leinhabersv-bit/RED-DEAD-LIFT/actions/runs/48480138951) |

The connector returned one open PR, [#5, P3 onboarding and assessment UI](https://github.com/leinhabersv-bit/RED-DEAD-LIFT/pull/5).
Its [PR CI](https://github.com/leinhabersv-bit/RED-DEAD-LIFT/actions/runs/48368643250)
and the P3 push run each show seven successful jobs and a cancelled macOS
backend job. No failing test step was identified in the job data. All eight
jobs passed for the published infrastructure tip. There is no hosted run for
the local M8D/9A worktree. Effective branch protection, rulesets, required
checks and bypass permissions were inaccessible through the available branch
metadata. Have the repository owner confirm them before selecting a release ref.
[GitHub rulesets](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/managing-rulesets/available-rules-for-rulesets)

Neither assigned `feat/movement-engine` nor `feat/coaching-dashboard` was
listed in the two returned branch pages. This is a visibility gap. Ask P1
and P4 for their intended revision or review artifact before scheduling their
handoff. No inference about unpublished work follows from the branch list.

## P1–P5 readiness matrix

Published source inspection establishes the presence and wiring of code.
Results attributed to teammates come from their handoffs and were not rerun
as part of the local infrastructure suite.

| Owner | Verified implementation or published evidence | Interfaces and runtime readiness | Blockers and next handoff |
| --- | --- | --- | --- |
| P1 — Movement intelligence | Draft analyze/predict operations, generated bindings and synthetic scenarios exist on infrastructure. P3 has client calls for measured analysis and planned forecasts. No P1 implementation revision was identified in the assigned branch listing. | API registration, trusted analysis provenance, numerical thresholds, persistence, and live camera/input behavior remain unverified. The draft models abstention, session IDs, confidence and coordinate conventions. | Obtain the P1 review ref. Demonstrate accepted, restricted, low-confidence and mismatched-session cases against P3 and P2. Confirm MediaPipe placement and the shape and freshness of authoritative results. |
| P2 — Personalization and safety | Published routers and services cover intake, safety, screening, longitudinal data, reports and provider adapters. Owner handoff reports 27 operations, 18 method/path matches with the 22-operation P5 draft, and local SQL/RLS checks. Three migration files are published on P2; infrastructure has only a migration placeholder and a separate review-only proposal. | Published app factory can register P2 services. The exported `main` app explicitly disables personalization. Auth, error envelopes, session issuance, pagination, provenance and PDF/audio delivery need reconciliation. P2 pins `uvloop` without the infrastructure Windows marker. Provider flags and a transient Adaption POST retry differ from the shared M8D policy. | Review one route/wire map and migration lineage with P5. Agree on session ownership and freshness, least-privilege auth, private media, cross-user verification, dependency markers and the no-replay provider path. Treat local P2 SQL results as teammate-reported evidence. [P2 handoff](https://github.com/leinhabersv-bit/RED-DEAD-LIFT/blob/feat/personalization-safety/docs/P2_READINESS_HANDOVER.md) |
| P3 — Onboarding and assessment frontend | Published entry point, local safety UI, camera lab, fixture playback and typed calls for profile/safety/screening and analysis exist. Source has synthetic fallback and P4 events. PR reports local unit/browser checks with fixture-based forecast and a canvas camera stream. | The standalone entry has no token from an integrated shell. Live movement needs a server-owned P2 decision/session and P1 adapter. Forecast is still planned in the draft. P3 pose asset overrides need explicit review against P5’s Vite public allowlist. Hosted CI remains red at the PR tip. | Recheck full hosted CI. Review the intended router and auth flow, actual device-camera behavior, local/CDN model assets, and a P4 receiver for assessment and safety events. [P3 handoff](https://github.com/leinhabersv-bit/RED-DEAD-LIFT/blob/feat/assessment-ui/docs/P3_INTEGRATION.md) |
| P4 — Coaching and dashboard frontend | Draft coaching/progress/alert/report/voice operations and synthetic fixtures exist. P3 publishes assessment-complete, voice-cue and voice-stop events. No assigned receiver revision was identified. | Protected routing, token use, revision-scoped audio, report delivery and local fallback behavior are unverified for a P4 app. Backend adapters and P3 events are upstream dependencies. | Obtain P4's review ref and demonstrate mock navigation, sign-out cleanup, immediate visual safety, stale audio cancellation and authorized reports. |
| P5 — Infrastructure and deployment | Verified on the local worktree: three public FastAPI business routes, shared auth and Supabase helpers, contract generator, separate mock app and provider safeguards. Published `main` also contains Vercel config and a FastAPI shim. | Shared tooling passes locally. Protected route registration, full SPA routing, HTTPS cross-origin behavior, authenticated staging and distributed provider limits require integration. Existing production builds deny mock mode. | Keep the local 8D patch intact. Agree on canonical source and ownership boundaries, then validate the smallest isolated staging candidate against the [release checklist](RELEASE_CHECKLIST.md). |

## Shared paths to reconcile

- **P5/P2** — `backend/app/main.py`, dependency manifests, auth and
  authorization modules, Supabase client scopes, the shared API error format,
  and public route registration. Keep the portable `uvloop` marker and run the
  combined pinned dependency set through all CI runners.
- **P5/P3/P4** — `frontend/src/App.tsx`, service modules, `frontend/vite.config.ts`,
  package scripts, Vite public variables and deployment rewrites. Choose one
  shell and source of token, routing, session and safety state. Validate
  restoration on refresh and deep links before accepting protected traffic.
- **P2/P5** — P2's published providers use a different transport, flags and
  audio profile. The Adaption adapter can retry a transient POST. Reconcile
  one provider path and explicit workspace entitlement before activation.
- **Deployment ownership** — `main` rewrites `/assessment` to the SPA and
  `/api/info` and `/health` to the Python shim. The shim imports the default
  FastAPI application with P2 disabled. The proposed Vercel/Render split
  requires an explicit decision on the shim, API origin, hosted CORS, and
  artifact routing. A green CI run alone provides no deployed route evidence.
  [Published Vercel config](https://github.com/leinhabersv-bit/RED-DEAD-LIFT/blob/main/vercel.json) ·
  [Published FastAPI entry](https://github.com/leinhabersv-bit/RED-DEAD-LIFT/blob/main/backend/app/main.py)

The recommended next milestone is **9B — Build and verify a synthetic-only
staging candidate**. Pin the source revision, review the static demo build
target and site routing, package one Render-compatible core API, and exercise
both locally. Ask for separate approval before provisioning any host.
