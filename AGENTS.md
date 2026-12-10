# SafeMove engineering instructions

## Project context

SafeMove is an AI-powered personalized movement assessment, coaching, and safety
monitoring platform. Its tagline is **Predict. Prevent. Perform.**

The intended stack is React, TypeScript, and Vite for the frontend, FastAPI and
Python for the backend, MediaPipe for movement analysis, Supabase and PostgreSQL
for persistence, Adaption AI for personalization, ElevenLabs for voice, ReportLab
for PDFs, and GitHub Actions for CI.

The Frontier frontend provides the movement library and camera setup guides.
The FastAPI app exposes `GET /`,
`GET /health`, and `GET /api/info`. The API reports Adaption AI, ElevenLabs,
and Supabase as pending. Treat placeholder directories and installed
dependencies as scaffolding. Verify implementation and execution before
claiming feature or provider availability.

## Developer ownership

| Owner | Branch | Owned work |
| --- | --- | --- |
| P1 — Movement Intelligence | `feat/movement-engine` | `backend/app/movement/`, `ml/`, and P1-specific tests |
| P2 — Personalization and Safety | `feat/personalization-safety` | `backend/app/personalization/`, `backend/app/safety/`, `backend/app/reports/`, `backend/app/integrations/`, `supabase/migrations/`, and P2-specific tests |
| P3 — Assessment Frontend | `feat/assessment-ui` | `frontend/src/features/onboarding/`, `frontend/src/features/assessment/`, and P3-specific tests |
| P4 — Coaching Frontend | `feat/coaching-dashboard` | `frontend/src/features/coaching/`, `frontend/src/features/dashboard/`, `frontend/src/features/voice/`, and P4-specific tests |
| P5 — Infrastructure and Integration | `feat/infrastructure` | `contracts/`, shared frontend types and API client, shared application entry points and routing, shared configuration, dependency manifests, GitHub Actions, deployment infrastructure, integration tests, and shared documentation |

Coordinate with the owner before modifying their files. For a change that
crosses ownership boundaries, agree on the interface and review it with the
affected owners. Bring unclear ownership to P5 before editing the disputed
files. See the [team workflow](docs/TEAM_WORKFLOW.md) for common handoffs.

## Git and collaboration

- Run `git status --short --branch` before editing. Develop features on their
  assigned branches and keep direct feature work off `main`.
- Preserve existing uncommitted user changes and other developers’ work. Stop
  before overwriting overlapping edits and coordinate with the owner.
- Use descriptive commit messages when authorized. Never force-push.
- Use pull requests for integration. Run and report relevant checks before
  proposing a merge.
- Require explicit approval before committing, pushing, or merging.

## API contracts

- Use the agreed shared contracts in `contracts/` as the source of truth for
  endpoint paths, request and response shapes, and errors. The
  [1.0 review draft](contracts/API_CONTRACTS.md) marks planned routes explicitly.
  If an approved contract is unavailable, record that dependency and defer
  irreversible interface decisions until the affected owners agree.
- Use consistent `snake_case` JSON fields, UTC timestamps, joint angles in
  degrees, and confidence values in the inclusive range `[0, 1]`.
- Represent missing measurements explicitly using the contract's agreed
  representation. Document coordinate frames, axes, origins, and units wherever
  they affect the interpretation of data.
- Preserve existing field names and types. Propose changes to routes, fields,
  types, units, and error behavior for P5 and affected developers to review
  before implementation.

## Independent development and engineering standards

- Build backend features as modular routers, services, and schemas. Only P5
  registers shared application routes during coordinated integration.
- Build frontend features against typed interfaces and contract-compatible mock
  data. Keep mocks and live integrations distinguishable and clearly label
  synthetic fixtures. Develop against agreed interfaces instead of importing
  unfinished teammate modules.
- Keep code modular, readable, and maintainable. Use explicit Python and
  TypeScript types at interfaces, strict input validation, and consistent
  error handling. Reuse shared business logic and add dependencies only when
  necessary.
- Report real implementation status. Keep placeholders and fallbacks explicit
  and back completion claims with actual execution results.
- Preserve Windows, macOS, and Linux compatibility. Follow the Python 3.13
  and Node.js 24 setup in the [README](README.md). Use the repo's
  `pytest.ini` and retain environment markers for platform-specific packages.

## Security and privacy

- Keep API keys, access tokens, real environment files, private health data,
  and camera recordings out of Git. Use synthetic fixtures and placeholder
  values in `.env.example`. Keep server-side secrets out of frontend bundles,
  including variables with the `VITE_` prefix.
- Enforce authentication and per-user authorization for protected resources.
  Use Supabase row-level security for user data and test access across users.
- Validate external inputs at trust boundaries, use least-privilege permissions,
  and keep credentials, health information, and other sensitive payloads out
  of logs.

## Medical safety

- Safety decisions take precedence over AI-generated recommendations.
- Do not diagnose injuries, claim clinically validated injury probabilities,
  or provide return-to-sport clearance.
- A higher movement score alone cannot establish medical recovery. Treat
  reported symptoms as relevant even when movement scores appear normal.
- Handle missing critical safety information conservatively. When movement
  analysis has low confidence, communicate the uncertainty and withhold
  conclusions the inputs cannot support.
- Obtain qualified professional review of medical safety rules and exercise
  recommendations before relying on them in the product.

## External providers

- Verify current official provider docs and SDK capabilities before writing
  an integration. Use documented interfaces supported by the selected SDK
  version.
- Handle missing credentials, timeouts, and rate limits with documented,
  deterministic fallbacks that respect safety decisions.
- Clearly identify mock, fallback, and live-provider results. Keep provider
  secrets server-side and avoid using real credentials in routine tests or CI.

## Testing and definition of done

A completed feature has a working implementation, validated inputs, unit and
edge-case tests, verified contract compatibility, documentation, and
integration instructions. The handoff includes the actual commands and results,
known limitations, and checks that could not be run.

- **Backend:** From the repository root with the project Python environment,
  run `python -m pip check` and `python -m pytest -q`. Exercise the FastAPI
  app import and verify platform-specific dependency behavior when relevant.
- **Frontend:** From `frontend/`, run `npm ci`, `npm run lint`,
  `npm exec -- tsc -b`, and `npm run build`.
- **Integrity:** From the root, run
  `python .github/scripts/check_repository.py` and `git diff --check`.
  Follow the [README](README.md#continuous-integration) for the Gitleaks check
  and CI reproduction.
- Keep all existing [CI checks](.github/workflows/ci.yml) passing. Report
  local results and hosted results separately. Claim a hosted platform pass
  only after observing a successful job for the relevant revision.
