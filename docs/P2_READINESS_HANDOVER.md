# SafeMove P2 readiness and integration handover

**12 December 2026 · Local synthetic demo ready. Public and real-user release pending.**

## Revision and approval record

| Item | Verified evidence | Release decision |
| --- | --- | --- |
| Integrated comparison baseline | GitHub `main` at `d5bbe66ab6a70a3960e7d5218f05bee35f9f1057`. P3/P4 integration shipped in [PR #31](https://github.com/leinhabersv-bit/RED-DEAD-LIFT/pull/31). The current baseline ends with camera UI [PR #33](https://github.com/leinhabersv-bit/RED-DEAD-LIFT/pull/33). | P5 selection of a release head containing the current P2 delta is pending. |
| P2 delivery source | `feat/personalization-safety` at `284a919498c8f9cda6e2a19fd707b6a23fd1dd4b` plus existing uncommitted P2 changes. Tests below exercised that working tree, including untracked code and SQL. | Integrated P2 head SHA and its CI are pending. The two commits above identify the comparison and feature baselines. |
| Shared API contract | `1.0.0-draft.1` at the integrated baseline. The [P2 audit](P2_API_CONTRACT_AUDIT.md) maps the proposed wire changes. | Approved version and compatibility map pending P5 and P1–P4 review. Settle session/decision issuance, consent and provenance, protected client binding, pagination, errors, report and audio delivery, and Vercel route coverage. [Pinned contract](https://github.com/leinhabersv-bit/RED-DEAD-LIFT/blob/d5bbe66ab6a70a3960e7d5218f05bee35f9f1057/contracts/API_CONTRACTS.md) |
| Migrations | The three shared baseline migrations and two additive local migrations are listed below. | P5-approved sequence for the integrated candidate and hosted applied ledger are pending. |
| Safety and practice policy | Prototype SAFE-GATE and code-allowlisted `synthetic-v1` practice content. | Qualified clinical review, EN/ES language review, and real-user use approval are pending. [Review packet](P2_QUALIFIED_REVIEW.md) |

### Ordered database lineage

| Order | File | Evidence |
| --- | --- | --- |
| 1 | `20261209133303_safemove_user_intelligence.sql` | Published shared baseline. Profile, injury, symptom history and owner policies. |
| 2 | `20261209133308_safemove_assessments.sql` | Published shared baseline. Owner-bound assessment and longitudinal relationships. |
| 3 | `20261209141125_safemove_longitudinal.sql` | Published shared baseline. Completion fingerprint and atomic RPC, practice and alert changes. |
| 4 | `20261211125005_trusted_squat_evidence.sql` | Local additive candidate. Private squat authority and scoped evidence RPCs. |
| 5 | `20261211143000_doc_connect_reports.sql` | Local additive candidate. Stable report ID and owner-scoped lookup support. |

P5 and P2 must verify the actual ledger and existing schema/grants against the checked-in bytes on the designated isolated target. Reconcile any gaps, version collisions or previously applied sketches before execution. The [database lineage](P2_DATABASE_LINEAGE.md) also describes separate intake/consent and session proposals awaiting a decision. The three proposed `202612111300*` entries are absent from the tested file sequence.

## Current feature evidence

- **Intake and screening.** Profile, sport, injuries, pain history, SAFE-GATE and screening candidates run locally. The P2 squat delta checks owner/mode/session/decision/analysis bindings, expiry, stop state and safety revisions before guidance and completion. A fixture seeds that authority. Live P1 result production, server-issued lifecycle integration and consent withdrawal propagation remain open. [Trusted squat handoff](P2_TRUSTED_SQUAT_HANDOFF.md)
- **Guidance and longitudinal records.** The server constrains generation to library matches and abstains for missing or low-confidence evidence. Completion is atomic and retry-safe in the exercised paths. Like-for-like comparison, symptom trend and independent alerts run locally. Generated plans remain transient. Review generic practice logs, pagination, request limits, duplicate intake writes and like-for-like units in P5 integration. [Longitudinal API](longitudinal-progress-api.md)
- **Reports.** The local delta issues a stable report ID and supports a bearer-authenticated PDF at `GET /api/report/{report_id}/pdf`. The legacy assessment/session reference still resolves at `GET /api/report/{id}` for cutover. Hosted delivery and the shared JSON/short-lived URL proposal remain open. [Report limits and client behavior](reports-api.md)
- **Providers.** The local delta uses P5's provider configuration and resilience controls. Adaption mock and deterministic content, plus English and Spanish text with visual safety, remain available offline. Worker-local controls and process-local conversations need staging acceptance. Live entitlement, credentials, release approval and usage remain open. [Adaption acceptance](P2_ADAPTION_ACCEPTANCE.md) · [P4 playback acceptance](P4_VOICE_PLAYBACK.md)
- **Shared registration.** P5 owns the entry point, CORS, shared bindings, exact route rewrites and dependency markers. The local screening, recommendation and integration factories receive the same `longitudinal_rules` as progress and reports. Preserve that wiring when reconciling handlers so eligibility and trends use the same configuration.

## Test commands and observed results

Run Python commands with the repository-root Python 3.13 environment. Use isolated, synthetic fixtures.

| Scope | Command or job | Observed result |
| --- | --- | --- |
| Local backend, from `backend/` | `..\.venv\Scripts\python.exe -m pytest -q -p no:cacheprovider` | **219 passed** in 27.99 s on Python 3.13.15. One Starlette warning about HTTPX with TestClient. |
| Local dependency check, from root | `uv --no-cache pip check --python .venv/Scripts/python.exe` | **54 packages compatible**. This uv-managed environment lacks the `pip` module. |
| Local import/OpenAPI, from `backend/` | `..\.venv\Scripts\python.exe -c 'from app.main import app; print(len(app.openapi()["paths"]))'` | Imported and generated **23 unique paths**. |
| Local SQL, from root | `node C:/Users/Kedhar/.codex/visualizations/2026/12/11/01a26522-7660-7450-ac46-a747a576aaf8/verify-squat-sql.cjs` | **5 migrations and 4 SQL assertion suites passed** in disposable PGlite, with simulated Auth claims and Supabase roles. Suites were `authorization.sql`, `doc_connect_reports.sql`, `longitudinal.sql`, `trusted_squat.sql`. |
| Local Adaption preparation, from root | `.venv/Scripts/python.exe -m backend.scripts.smoke_adaption_inference` | Prepared one synthetic pair, **0 provider attempts**. |
| Local ElevenLabs fallback, from root | `.\.venv\Scripts\python.exe -m backend.scripts.smoke_elevenlabs` | Exact English and Spanish text and visual safety verified, **0 provider attempts**. The standalone smoke used granted execution for Windows asyncio's local socket. |
| Local demo subset, from `backend/` | `..\.venv\Scripts\python.exe -m pytest -q -p no:cacheprovider tests/test_trusted_squat.py tests/test_external_ai.py tests/test_reports.py` | **95 passed** in 16.76 s, with the same TestClient warning. |
| Local report, from `backend/` | `..\.venv\Scripts\python.exe -m scripts.generate_sample_report --output ../output/pdf/p2-synthetic-review-report.pdf` | **3 A4 pages** generated and rendered with Poppler. All three page images inspected. Poppler reported display-font lookup warnings for Symbol and ArialUnicode. Phone reader review remains open. |
| Local Git, from root | `git diff --check` and `git diff --cached --check` | No whitespace errors. Existing LF-to-CRLF notices. Staging index was empty. Candidate secret scan still due in CI. |
| Integrated baseline, GitHub push CI | [CI run 48638015459](https://github.com/leinhabersv-bit/RED-DEAD-LIFT/actions/runs/48638015459) | **8 jobs passed**. Integrity, frontend, backend on Linux/Windows/macOS and contracts on Linux/Windows/macOS. Evidence applies to `d5bbe66ab6a70a3960e7d5218f05bee35f9f1057`. |

After P5 prepares the combined revision, run the [shared release suite](https://github.com/leinhabersv-bit/RED-DEAD-LIFT/blob/d5bbe66ab6a70a3960e7d5218f05bee35f9f1057/docs/RELEASE_CHECKLIST.md) from that exact head. It includes `python -m pytest -q contracts/tests`, `python -m contracts.generate --check --typescript-fixtures`, full backend pytest, repository integrity and redacted secret scans. From `frontend/` use Node 24 and run `npm ci`, `npm run lint`, `npm exec -- tsc -b`, `npm run test:api`, and `npm run build`. On the approved disposable Supabase stack use `psql -X -v ON_ERROR_STOP=1 -f supabase/tests/<suite>.sql` for each of the four suites after applying the reconciled lineage.

## Redacted hosted evidence and staging acceptance

| Evidence | Observation |
| --- | --- |
| Hosted build metadata | GitHub combined status for the integrated baseline returned `Vercel: success`. Deployment identifiers and preview URLs omitted. This is build metadata for the existing Frontier integration. |
| Isolated P2 staging | No P5-approved target, candidate deployment SHA, staging migration ledger or authenticated acceptance artifact was available for review. Staging verification remains open. |
| Privacy and security | Local tests used synthetic owners and simulated roles. Hosted Auth, Data API, Storage, private cache behavior and sanitized logging still need target-specific evidence. |

Record one line per staging check with UTC time, exact deployment SHA, approved environment alias, test (A/B/signed-out), expected and observed HTTP/status or UI behavior, pass/fail, reviewer and evidence reference. Exclude tokens, account identifiers, secrets, report/media URLs, recording, symptom payloads, provider payloads and URL/query identifiers. Keep raw artifacts in the approved restricted evidence location.

| Gate | Expected result on the candidate |
| --- | --- |
| Build, HTTPS, CORS and routing | Browser loads exact artifact and canonical API. Only approved origins and callbacks work. Every protected route reaches its approved handler. Demo flags remain off. |
| Auth, role and storage isolation | Dedicated synthetic A/B and signed-out access. A sees owned records. B gets safe denials on A's IDs. Anonymous, expired, wrong-issuer and revoked credentials fail closed. Verify access at HTTP, SQL/Data API and Storage boundaries, including report/audio and caches. |
| Full squat path and failure tests | P1-owned evidence drives fresh session guidance, completion, practice, reassessment, independent alerts and private report. Exercise urgent/consult, stopped/expired/revoked/stale state, low confidence, camera denied, DB/Auth outage and provider fallbacks. Verify no stale audio or cross-account state after stop or sign-out on laptop and phone. |
| Privacy and operations | Verify opt-in and withdrawal, deletion/export, no real/synthetic mixing, restricted media, bounded data and logs, backup/restore and feature-disable drill. Run providers only under their separate approvals. Record monitoring and on-call owner. |

## Owner checklist and outstanding sign-offs

Record the approver, decision, date, SHA, environment and evidence link for each item before closing it.

- [ ] **P1 · Movement Intelligence.** Sign off owner-scoped trusted squat producer, representation, mode, model/protocol and camera/view provenance, units, timestamp ordering, abstention and comparable reassessment. Review Adaption answer set with P2 if proposed.
- [ ] **P2 · Personalization and Safety.** Sign off the matched policy/runtime and SQL tests, consent-linked revision invalidation, mode isolation, report bounds and denial behavior, and approved provider inputs. Confirm transient plan scope with P4/P5.
- [ ] **P3 · Assessment Frontend.** Accept actual server-issued references and demonstrate onboarding, capture permission, stop before/during/after capture, fresh recheck, sign-out cleanup and device acceptance in staging.
- [ ] **P4 · Coaching Frontend.** Accept text-first guidance, EN/ES rendering, playback cancellation, abstention, alert behavior and private report download. Review the synthetic PDF on a phone and laptop, and record live playback only if separately authorized.
- [ ] **P5 · Integration and infrastructure.** Confirm the integration branch/base and exact candidate SHA, freeze shared contract and migration lineage, verify protected staging and CI, approve access/permissions and telemetry configuration, and rehearse rollback with designated operators.
- [ ] **Qualified clinical reviewer.** Approve or request changes to SAFE-GATE, thresholds, exclusions, urgency and locale guidance, exercise instructions/dosage/stop conditions, and PDF and voice copy for the intended population. [Review packet](P2_QUALIFIED_REVIEW.md)
- [ ] **Privacy/data owner.** Approve purposes, consent and withdrawal, processing and access, retention and backups, deletion/export and private media. Verify with P2/P5 and identify authorized recipients and incident contacts.
- [ ] **Provider account owners and P5.** Approve separate Adaption catalog and inference permissions, and separate ElevenLabs TTS activation. Record scope, entitlement, spending and retention only for the enabled feature.
- [ ] **Release owner.** Sign the exact artifact pair and data scope after all applicable clinical, privacy and staging gates. Record rollout window, rollback revision and on-call coverage. Public/real-user release remains pending.

## Consent, retention, access and providers

| Area | Observed candidate behavior | Approval or verification due |
| --- | --- | --- |
| Consent and provenance | Trusted squat has a fixture-issued synthetic mode, owner scope, revision and expiry. Existing proposal describes versioned consent and legacy unknown provenance. | Approve consent copy/purposes/version, server-side opt-in and withdrawal before session issuance/reuse, separate camera/provider permissions, audit evidence and treatment of legacy unknowns. |
| Retention | Conversation state has a 20-minute worker-local lifetime. The PDF is regenerated in memory using bounded history. The symptom report lookback is 30 days by default. | Set actual retention and purge periods for health data, derived analyses, reports, optional media, logs and backups. UI/report windows are display/query settings. Specify deletion SLA, backups, provider upstream logs and staging cleanup. |
| Deletion and export | Code and supplied evidence establish no end-to-end deletion/export process. | Approve owner verification, export contents and secure delivery, withdrawal propagation, deletion of records, analyses and private objects, provider handling and backup restore/replay. Prove A/B isolation and deletion results. |
| Private media | Candidate PDF uses bearer auth, owner lookup, generic foreign/missing 404, attachment, `nosniff` and `private, no-store`. Audio is text-first with an owner-scoped context; when enabled, bytes travel in the private response. Frontier architecture documents browser-local raw video. | Verify private Storage policy before introducing an upload path. Approve any capture fields leaving the browser, bucket/owner scoping, link TTL and revocation, cache and blob cleanup, deletion and access logs. Keep private content out of shared telemetry. |
| Adaption | Application runtime withholds live inference pending deployment-wide controls. Eligible requests are restricted to allowlisted synthetic pairs for smoke preparation. | P5/account owner approve one catalog request separately from one billable inference. Record exact model, account/credential scope, input, retention including upstream, egress, hard budget, and shared dedupe/admission before any app activation. |
| ElevenLabs | Optional speech uses fixed server-rendered text in two locales. Text is available independently. | P5/account owner approve exact voice, voice rights, model, key scope, languages, data retention/zero-retention entitlement, egress and budget. P4 must validate playback and stop on the target. |

## Operator demo — synthetic squat and text fallback

1. Announce **Synthetic squat · local fixture**. Use the P2 working tree, repository virtual environment and a disposable test context. The fixture test reseeds the displayed expiry relative to run time. It needs no camera, staging credentials, or vendor traffic.
2. From `backend/` run the guided demo checks below. Open [the fixture](examples/p2-squat-handoff.json) and follow the `trusted` case. The test creates an adult fixture profile, seeds server-side evidence for a side-view bodyweight squat and sends owner-verified references to guidance and completion. Show score **82.5** and the allowed `supported_shallow_squat` library match.
3. Repeat with `low_confidence`, `stale_safety` or stopped, and `foreign_or_forged`. Point out abstention, paused guidance and the private 404. Use the fallback check for an out-of-library suggestion, which returns deterministic server text.
4. Run the ElevenLabs offline command from the repository root. Show both locales' visual and text responses with speech disabled. For coaching narration, use the exact EN/ES example cue in the [review packet](P2_QUALIFIED_REVIEW.md). Demonstrate red flags and discomfort with fixture states only.
5. Open the [synthetic PDF](../output/pdf/p2-synthetic-review-report.pdf). Show assessment-time eligibility, a **+29-point** comparable score and the separate later symptom consult alert. The PDF uses its own synthetic longitudinal history. The local file is the demo fallback when signed-in PDF delivery is unavailable.

~~~powershell
# From backend/
..\.venv\Scripts\python.exe -m pytest -q -p no:cacheprovider tests/test_trusted_squat.py tests/test_external_ai.py tests/test_reports.py
# From the repository root
.\.venv\Scripts\python.exe -m backend.scripts.smoke_elevenlabs
~~~

## Feature disable and rollback

1. **Contain.** P5 restricts protected traffic for unsafe/stale guidance, cross-user access, exposed credentials, Auth/DB failure, private media leakage or spend anomalies. Keep deterministic visual holds available where verified. P3/P4 stop capture and pending/playing audio, invalidate browser context and hide affected entry points. For a provider incident, set the affected `ADAPTION_ENABLED=0` or `ELEVENLABS_ENABLED=0` in the target configuration and roll the process. Revoke/rotate affected credentials and remove provider egress when warranted.
2. **Disable affected routing.** For a core safety or privacy issue, close the protected API at the canonical entry point and remove affected UI entry points as a pair. The FastAPI factory supports `enable_personalization=False` under P5-owned wiring. P5 should confirm route exposure and denials on the actual artifact. Retain the offline demo path separately.
3. **Restore.** Before deployment, record previous verified compatible web/API artifact IDs, migration ledger, settings and owners. Restore the verified pair if its schema compatibility is proven. Use approved forward repair for additive database changes. A data restore needs a rehearsed recovery, concurrent-write reconciliation and replay of applicable deletions.
4. **Reopen after verification.** Recheck deployed SHAs, liveness, scoped A/B/signed-out denials, safe visual fallback, stale/stop handling, sanitized metrics and migration compatibility. Leave optional providers disabled until cleared individually. Record operator, time, affected revision and sanitized evidence. [P5 release and rollback gates](https://github.com/leinhabersv-bit/RED-DEAD-LIFT/blob/d5bbe66ab6a70a3960e7d5218f05bee35f9f1057/docs/RELEASE_CHECKLIST.md)

## P5 pull request draft

**Title** · Integrate P2 trusted squat safety, deterministic coaching and private reports

**Branch strategy** · The team workflow assigns `feat/personalization-safety` to P2 and requires a reviewed PR for integration. Use the assigned branch as the source of the delta. P5's candidate-specific head and base are pending confirmation. Proposed route is a clean integration branch from the P5-confirmed baseline, with only reviewed P2 changes ported after comparison against merged P3/P4 work. P5 owns client contracts, shared registration and deployment wiring. [Team workflow](https://github.com/leinhabersv-bit/RED-DEAD-LIFT/blob/d5bbe66ab6a70a3960e7d5218f05bee35f9f1057/docs/TEAM_WORKFLOW.md)

> **Summary**
>
> - Integrate owner-scoped trusted squat evidence, current SAFE-GATE checks and atomic completion. Preserve explicit abstention and independent symptom alerts.
> - Carry deterministic English/Spanish text and async provider safety checks. Default to provider-off staging.
> - Add stable private PDF references, preserve the legacy route for coordinated cutover, and apply the two additive migrations only after P5 verifies the ledger.
>
> **Evidence**
>
> - Integrated comparison base `d5bbe66ab6a70a3960e7d5218f05bee35f9f1057` has eight green GitHub CI jobs. Local P2 source `284a919498c8f9cda6e2a19fd707b6a23fd1dd4b` plus working-tree delta passed 219 backend tests, five local migration applies and four local SQL suites.
> - The synthetic squat fixture and text fallback support the demo. Combined PR head SHA, CI and redacted isolated staging results are pending.
>
> **Review and rollout**
>
> - P1 reviews provenance and abstention. P2 reviews the safety and SQL delta. P3/P4 review reference binding, stop behavior and private download. P5 reviews generated contract, shared entry point, staged migrations and rollback.
> - Confirm the PR head/base, contract version and migrations before requesting merge. Public/real-user release remains pending approved clinical, privacy, staging and release sign-offs. Separate provider permissions apply to any live activation.
