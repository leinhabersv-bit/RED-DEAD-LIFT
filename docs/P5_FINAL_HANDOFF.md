# SafeMove P5 final handoff

## Revisions and pull requests

| Revision | What it contains |
| --- | --- |
| `d1883a79f374b38e48a528f329cd96441f6d6ec0` | P5 Phases 0–8 on [integrate/p5-frontier-20261215](https://github.com/leinhabersv-bit/RED-DEAD-LIFT/tree/integrate/p5-frontier-20261215). The working tree adds the local, uncommitted Phase 11 demo. |
| `957a348fcb652fa163925788287c99379db15870` | Combined candidate with P2 Blocks C and D and the report cache privacy fix. [Eight hosted CI jobs passed](https://github.com/leinhabersv-bit/RED-DEAD-LIFT/actions/runs/49471222869). |
| `528d8e07b2974d93f25fb16b5f768f10a265ea1d` | [PR #64](https://github.com/leinhabersv-bit/RED-DEAD-LIFT/pull/64) merged the identical source tree to main. [Hosted CI passed](https://github.com/leinhabersv-bit/RED-DEAD-LIFT/actions/runs/49472154872). |
| `c8a9216580f1a6dc83a0ec32c4b91612ac0cedd0` | Latest main at handoff. [PR #65](https://github.com/leinhabersv-bit/RED-DEAD-LIFT/pull/65) added guided replay, plain-language reports and Mandy delivery settings. [Hosted CI passed](https://github.com/leinhabersv-bit/RED-DEAD-LIFT/actions/runs/49473661486). This revision was outside the full local acceptance run. |

Open pull request at handoff is [#5, P3 onboarding and assessment UI](https://github.com/leinhabersv-bit/RED-DEAD-LIFT/pull/5). The pushed P5 integration branch had no hosted CI run. Push CI targets main and feat branches.

## Delivered work

- Existing Frontier UI, FastAPI, MediaPipe capture and replay retained. All five movements have offline fixture coverage within their implemented scope.
- Added direct access to the account UI, guest fallback and browser expiry handling. Local Stop clears unsaved capture and guidance. Browser tests exercised delayed text, pending and playing audio, stale practice and voice opt-out.
- Verified server-issued synthetic squat authority and private publisher boundaries. Migration 10 fixes silent alert loss by rolling back completion when an alert ID collides. It cannot restore previously missing alerts.
- P2 Blocks C and D are present in main as offline review and coaching services. Provider admission uses a separate review ledger with durable reservations, duplicate rejection, rate, concurrency and spending limits, and a kill switch. Live catalog and inference or synthesis acceptance remain pending.

## Verification evidence

| Check | Observed result |
| --- | --- |
| P5 backend | 906 passed on each of fresh and seeded-upgrade databases. Migration-prefix test passed separately. |
| Combined candidate backend | 1,100 passed on fresh PostgreSQL, one upgrade-prefix test deselected. |
| Database and Auth | All five SQL suites passed. Both revisions passed loopback GoTrue and PostgREST checks for two-account isolation, consent withdrawal, Stop, private PDFs and atomic rollback. |
| Frontend and contract baseline | 124 frontend tests, 159 contract tests, and 56 generated TypeScript fixtures passed. Lint, type checks and production build passed. |
| Phase 11 | Separate demo build, local HTTP 200 and Chrome fixture tests passed. The regular Frontier browser suite passed at six widths. |
| Dependencies and secrets | npm and pip-audit reported no known vulnerabilities. Gitleaks found no secrets on the P5 and combined candidate histories. |

Counts overlap across runs. Browser audio was simulated. A fully signed-in hosted browser journey, hosted JWKS rotation, and real-camera validation remain unverified.

## Deployment and blockers

- [Frontier public site](https://red-dead-lift-frontier.vercel.app/) remains on Vercel. GitHub reported a successful [Vercel check for latest main](https://vercel.com/leinhabersv-bits-projects/red-dead-lift-frontier/G4TwutEzSuuqD9x529cakoewMGk3). The production alias revision and rollback artifact require authenticated Vercel access. Render service access remains unverified.
- [Account status](https://red-dead-lift-frontier.vercel.app/api/account/status) returned HTTP 200 and configured false at handoff. The user identified production Supabase project `xizcknlifsxnlgzegrgt`. Last direct metadata and migration reads were denied by the connector. Reconcile the hosted migration ledger after access is available. Hosted migration and deployment approval remain separate.
- Public camera replay is descriptive. Browser-supplied landmarks cannot grant trusted evidence or practice authority. Production trusted publication, calibrated confidence and clinical validation remain unverified. P2 E/F readiness was not established in the verified candidate.
- Browser invalidation cannot retract delivered text or audio. Cross-tab and live revision notification still require integration. The local End Session button does not revoke the database session.
- Live provider use requires approved model, workspace, voice rights, retention, billing, credential scope and deployed controls. Independent production replica acceptance remains open.

## Demo

Use the local Phase 11 checkout. From its root, install dependencies once, build the demo, and start the preview.

~~~sh
npm --prefix frontend ci
npm --prefix frontend run demo:build
npm --prefix frontend run demo:serve
~~~

Open [the local preview](http://127.0.0.1:4174/) on the same computer. The server returned HTTP 200 during handoff and must stay running. The banner reads **Synthetic Demonstration — Not a Clinical Assessment.** Show measured squat fixture output, low-confidence abstention, the safety hold, provider-offline text, then Stop and restart. Use the research preview to cycle through the five protocols. No provider, hosted account, camera or real records are required.

No production deployment, hosted migration, live provider call, or additional git push was performed for this handoff.

See the [Phase 10 release runbook](P5_RELEASE_RUNBOOK.md) for configuration, migration and rollback instructions.
