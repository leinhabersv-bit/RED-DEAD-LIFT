# SafeMove team readiness

Audit snapshot for **9 December 2026**. The [team workflow](TEAM_WORKFLOW.md)
defines ownership. The [mock guide](MOCK_DEVELOPMENT.md) covers shared setup,
environment settings, and all scenarios.

## Repository audit

The local working tree started clean. Local `feat/infrastructure` matched its
remote at `37a76dd`. At audit time GitHub listed **zero open pull requests**.
The published `main` contains the Windows dependency fix, root pytest
configuration, baseline CI, and engineering instructions. The draft contracts
and mock environment are present on `feat/infrastructure` and await integration
into `main`. [Open pull requests](https://github.com/leinhabersv-bit/RED-DEAD-LIFT/pulls) ·
[Foundation changes against main](https://github.com/leinhabersv-bit/RED-DEAD-LIFT/compare/main...feat/infrastructure)

| Branch and audited tip | Actual hosted CI | Scope |
| --- | --- | --- |
| `main` at `0f7de0e` | Five jobs passed | Frontend, integrity, and backend on Ubuntu, Windows, and macOS. [Run 48305411800](https://github.com/leinhabersv-bit/RED-DEAD-LIFT/actions/runs/48305411800) |
| `feat/infrastructure` at `37a76dd` | Eight jobs passed | Frontend, integrity, and backend plus contract and mock checks on Ubuntu, Windows, and macOS. [Run 48311745196](https://github.com/leinhabersv-bit/RED-DEAD-LIFT/actions/runs/48311745196) |
| `feat/personalization-safety` at `8352053` | No CI run returned for this SHA | Its published tip predates CI. |

Hosted results apply to the cited commits. Milestone 6 documentation has been
checked locally and has no hosted run yet.

## Readiness checklist

### Completed

- [x] Checked branch tips, relative commit counts, open PRs, and hosted jobs
  against GitHub and inspected the local working tree and `origin/main`.
- [x] Reviewed `backend/requirements.txt`, `contracts/requirements.txt`,
  `frontend/package.json`, and `frontend/package-lock.json`. Fresh Python 3.13
  and `npm ci` installs succeeded locally. Windows uses the platform marker to
  skip `uvloop`. The npm lockfile pins the frontend dependency tree. The
  Python manifests pin the listed versions, and pip resolves the remaining
  contract tooling dependencies during installation.
- [x] Verified generated bindings and 50 synthetic fixtures. Existing Python
  and frontend client tests passed. Confirmed startup and health of the
  loopback mock on Apple Silicon.
- [x] Checked placeholder-only templates at [the root](../.env.example) and
  [in the frontend](../frontend/.env.example) and verified that real local env
  paths are ignored. Repository integrity, documentation links, whitespace,
  workflow syntax, and redacted secret scans passed locally.
- [x] Published-branch hosted execution covers all three OS runners for the
  existing infrastructure tip.

### Pending

- [ ] Repository maintainer confirms collaborator invitations and each
  teammate confirms branch and PR access with their own GitHub account.
  Public repository reads were verified. The collaborator endpoint returned
  HTTP 401 without authentication, so individual access remains unverified.
- [ ] Each developer installs Python 3.13 and Node.js 24 as needed on their
  own Windows or macOS machine, installs dependencies, starts the fixture
  server, and records the commands and actual test outputs before feature work.
  Frontend developers also verify the Vite dev server and one selected scenario.
- [ ] P5 opens a reviewed foundation PR and confirms CI for its exact PR
  revision. After approval, verify that the contract and mock files are on
  `main` and that hosted CI succeeded for the merged SHA.
- [ ] Each owner completes the handoff checklist in their guide and records
  expected inputs, outputs, tests, known gaps, and dependencies.

### Blocked

- [ ] Starting P1, P3, and P4 from a shared `main` with contracts and mocks,
  and final P2 synchronization to that baseline, await the reviewed foundation
  merge. See the commands below.
- [ ] Contract 1.0 approval awaits the decisions listed below. Independent
  development can proceed against reviewed draft interfaces and synthetic
  fixtures once the baseline is available.
- [ ] Live provider checks await approved staging ownership, scoped
  credentials, and an authorized test plan. Supabase, Adaption AI, and
  ElevenLabs credential readiness was not assessed. Credentials are
  unnecessary for mock development or current CI.

The mock has no durable storage. Audio and report artifacts are absent.
Production feature routes, clinical decisions, and native smartwatch
connectivity are outside the current baseline.

## Branch readiness and commands

| Owner | Assigned branch | Published state against `main` |
| --- | --- | --- |
| P1 | `feat/movement-engine` | Missing. Create after the foundation is merged. |
| P2 | `feat/personalization-safety` | Six commits behind, zero ahead. Coordinate an owner-run fast-forward after the foundation merge. |
| P3 | `feat/assessment-ui` | Missing. Create after the foundation is merged. |
| P4 | `feat/coaching-dashboard` | Missing. Create after the foundation is merged. |
| P5 | `feat/infrastructure` | Two commits ahead, zero behind. Review the foundation through a PR. |

These Git commands work in PowerShell and macOS Terminal. Before any branch
operation, run `git status --short --branch` and resolve or preserve local
changes with the owner. Stop if an unexpected branch or worktree change
appears. Only the owner or an authorized maintainer should publish a branch.
Use explicit approval before committing, pushing, or merging.

### Create a missing branch

After the reviewed foundation PR is merged and CI passes on its main commit,
run these checks from the repository root:

```sh
git status --short --branch
git fetch origin
git show --no-patch --oneline origin/main
git cat-file -e origin/main:contracts/openapi.yaml
git cat-file -e origin/main:backend/mock_api/__main__.py
git ls-remote --heads origin feat/movement-engine feat/assessment-ui feat/coaching-dashboard
```

Confirm both `git cat-file` commands exit successfully. If Git lists a branch
that was missing at audit time, follow the existing-branch path instead. The
respective owner runs **one** of these commands. Each creates a local branch
from reviewed `origin/main` and leaves the remote untouched:

```sh
git switch --no-track --create feat/movement-engine origin/main
git switch --no-track --create feat/assessment-ui origin/main
git switch --no-track --create feat/coaching-dashboard origin/main
```

After publication is explicitly approved, the owner runs **only the matching**
command below. If a branch appears remotely first, stop and compare histories.

```sh
git push --set-upstream origin feat/movement-engine
git push --set-upstream origin feat/assessment-ui
git push --set-upstream origin feat/coaching-dashboard
```

### Synchronize an existing branch

After the reviewed baseline is on `main`, the P2 owner can fetch and inspect
from a clean worktree:

```sh
git fetch origin
git switch feat/personalization-safety
git status --short --branch
git log --left-right --oneline HEAD...origin/feat/personalization-safety
git log --left-right --oneline HEAD...origin/main
```

If the remote branch exists and there is no local copy, use
`git switch --track origin/feat/personalization-safety` in place of the
switch command. After explicit synchronization approval, fast-forward in this
order. Stop at the first error:

```sh
git merge --ff-only origin/feat/personalization-safety
git merge --ff-only origin/main
git status --short --branch
```

If either fast-forward is refused, keep both histories and coordinate a
reviewed merge with P5. Avoid resets, automatic rebases, and force pushes.
Report test results before an approved
`git push origin feat/personalization-safety`. P5 follows the same checks
with `feat/infrastructure` if `main` advances. P5 integrates the current
foundation through a PR into `main`.

## Decisions before contract 1.0

The OpenAPI document remains **`1.0.0-draft.1`**. Record owner approval and
fixture updates in a reviewed PR before changing the version or wiring
shared routes. [Contract guide](../contracts/API_CONTRACTS.md#decisions-before-100)

| Decision | Required review |
| --- | --- |
| Authentication and authorization | P2 and P5 agree JWT issuer and audience, user and session access, consent revocation, storage and share links, and scoped cursors. |
| Session lifecycle | P1–P5 agree creation and end states, retries and idempotency, expiry and resume behavior, and treatment of partial capture. |
| Movement coordinates | P1, P3, and P4 agree MediaPipe axes, origins, mirror and camera transforms, left and right mapping, and units. |
| Score semantics | P1, P2, P4, and P5 agree confidence and abstention, calibration and baseline comparability, score points versus relative percent, and safe presentation. |
| Provider interfaces | P2, P4, and P5 agree neutral inputs, provenance, language, timeouts, media expiry, and deterministic fallback. |
| Wearable conventions | P1, P2, P3, and P4 agree source, units, timestamps, nullability, synthetic markers, and camera-only parity. |
| Clinical safety | P2, P5, and a qualified reviewer approve required inputs, thresholds, referral and alert policy, and safety override behavior. Scores remain descriptive movement indices. |

## Guides and starter prompts

| Owner | Onboarding | Codex starter |
| --- | --- | --- |
| P1 | [Movement engine](onboarding/P1_MOVEMENT_ENGINE.md) | [P1 prompt](onboarding/codex/P1_MOVEMENT_ENGINE.md) |
| P2 | [Personalization and safety](onboarding/P2_PERSONALIZATION_SAFETY.md) | [P2 prompt](onboarding/codex/P2_PERSONALIZATION_SAFETY.md) |
| P3 | [Assessment frontend](onboarding/P3_ASSESSMENT_FRONTEND.md) | [P3 prompt](onboarding/codex/P3_ASSESSMENT_FRONTEND.md) |
| P4 | [Coaching dashboard](onboarding/P4_COACHING_DASHBOARD.md) | [P4 prompt](onboarding/codex/P4_COACHING_DASHBOARD.md) |
| P5 | [Infrastructure and integration](onboarding/P5_INFRASTRUCTURE.md) | [Repository instructions](../AGENTS.md) |
