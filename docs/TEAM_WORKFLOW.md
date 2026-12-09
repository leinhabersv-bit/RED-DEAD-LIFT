# SafeMove team workflow

Use this reference to find the owner for a change. Follow the
[repository engineering instructions](../AGENTS.md) for the full standards.

| Owner | Assigned branch | Ownership |
| --- | --- | --- |
| P1 — Movement Intelligence | `feat/movement-engine` | `backend/app/movement/`, `ml/`, and P1 tests |
| P2 — Personalization and Safety | `feat/personalization-safety` | `backend/app/personalization/`, `backend/app/safety/`, `backend/app/reports/`, `backend/app/integrations/`, `supabase/migrations/`, and P2 tests |
| P3 — Assessment Frontend | `feat/assessment-ui` | `frontend/src/features/onboarding/`, `frontend/src/features/assessment/`, and P3 tests |
| P4 — Coaching Frontend | `feat/coaching-dashboard` | `frontend/src/features/coaching/`, `frontend/src/features/dashboard/`, `frontend/src/features/voice/`, and P4 tests |
| P5 — Infrastructure and Integration | `feat/infrastructure` | `contracts/`, shared frontend types and API client, shared entry points and routing, shared configuration and dependency manifests, GitHub Actions, deployment, integration tests, and shared docs |

Branch names and paths describe assignments. Some branches may be unpublished,
and some directories may be placeholders or may still need to be created.
See [team readiness](TEAM_READINESS.md) for the branch audit, safe setup
commands, individual onboarding guides, and Codex starter prompts.

## Handoffs

- Verify the branch and working tree before editing. Coordinate with the owner
  before changing files across a boundary. Ask P5 to resolve unclear ownership
  before editing the relevant shared files.
- P1 and P2 coordinate when movement results feed personalization or safety.
  P4 owns the voice UI, and P2 owns backend provider adapters under
  `backend/app/integrations/`.
- P3 and P4 coordinate with P5 on shared types, API client changes, and app
  routes. Feature owners build their modules and P5 wires shared routes.
  P5 and affected owners review shared contracts before an interface changes.
- Use a PR for integration. Include affected owners, contract or fixture
  decisions, actual commands and outcomes, known limitations, and integration
  steps. Get explicit approval before committing, pushing, or merging.
