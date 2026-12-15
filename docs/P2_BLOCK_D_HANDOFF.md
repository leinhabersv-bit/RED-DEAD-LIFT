# P2 Block D offline handoff

Block D starts on `codex/p2-block-d` at published Block C.2 revision
`8e74a4a4f886a8a05545bf5a501f0219dbe268a7`. All eight hosted jobs passed
on that baseline. Block D adds a private Python service and local acceptance
tests. No application routes or shared contracts are registered by this change.

## Before and after

The existing conversation routes, reviewed intent and coaching copy, and P5
voice adapter remain in place. The new private acceptance service binds each
conversation to the authenticated owner, assessment, session, capture attempt,
consent and safety revisions, and the persisted evidence snapshot through the
existing Block C resolver. It resolves current authority before processing and
again before returning text or audio. Changed or unavailable authority discards
the entire pending result and invalidates the conversation. A Stop or voice
opt-in withdrawal also invalidates the worker-local record immediately.

Conversation IDs are issued by the worker. Each bounded record keeps a set of
request IDs and admits one turn at a time. Repetition, concurrent admission,
expiry and exhausted capacity do not run a second provider operation. A worker
restart or routing to another worker requires a fresh authorized conversation.
The record is neither durable nor shared across workers.

| Capability | Offline behavior |
| --- | --- |
| CONVERSE-X | Reviewed intent matching for observations, practice, cue, and safety, plus deterministic progress and limitation responses. Progress explains when no authorized comparison is available. Unsupported diagnosis, medication, intensity and recovery questions are refused. |
| VOICE-X | Explicit opt-in enables an optional localized static stop cue only for an eligible trusted-squat practice context. The P5 adapter validates bounded mock MP3, uses a stable operation ID for a turn, and falls back to current text on provider failures. Descriptive, abstained and held contexts cannot submit practice speech. |
| LINGUA-X | English and Spanish preserve intent, practice and public cue IDs. Native squat measurement text renders the same stored degree value and anatomical side in both languages. Unsupported locales are explicitly refused. Additional Indian languages require template and safety review. |

The delivery boundary handles the persisted synthetic squat path only. The
balanced five-movement and frozen P1 corpora remain offline evidence inputs.
Lunge, treadmill running, jump and unloaded deadlift currently lack the
repository authority and provenance required here. A personal-reference
comparison requires a separately approved source. Existing P2 SAFE-GATE and
screening history supply restrictions, including persistent and worsening pain.
A hold invalidates coaching delivery. The client should keep current visual
MED-GUARD or SAFE-GATE messages available through the existing safety surface.

The mock audio service accepts only an injected HTTPX mock transport and uses
synthetic settings. The only payload is a catalog-owned localized static line
and the fixture model ID. Free-form questions, assessment measurements, medical
history, user identifiers, and caller-provided synthesis input stay local.
Provider errors use the existing sanitized executor, with zero configured
retries and one logical admission per turn. A canceled request remains reserved
and a repeated turn ID is rejected. The mock fixture exercises format checks,
although it supplies no evidence of natural audio quality or live access.

## P3, P4 and P5 handoff

- **P3** supplies server-issued assessment context, distinguishes trusted from
  descriptive or abstained evidence, and clears obsolete capture context.
- **P4** should bind a UI request to an opaque authority revision, assessment
  session, conversation ID and request ID. Compare those values when a response
  arrives and immediately before playback. On Stop, consent or opt-in withdrawal,
  symptoms, expiry, navigation, or session termination, cancel pending requests,
  stop playing audio, and clear stale guidance. Preserve accessible visual
  safety messages independently. On worker restart or unknown conversation,
  start again only after a fresh authority check. Duplicate or busy responses
  should not trigger automatic synthesis.
- **P5** should review endpoint registration, the proposed private no-store
  envelope and identifiers, worker routing and durable reservations, and whether
  locale-aware cue catalog selection needs a new shared adapter interface.
  Existing static transport stays the only proposed synthesis interface.
  If dynamic speech is approved later, propose a server-only call taking
  `context_id`, `revision`, `locale`, an approved template ID, bounded typed
  arguments and `operation_id`. Require current owner/ref checks and a per-field
  disclosure review before rendering; forbid raw user or model text. No such
  interface is implemented here.

The final server read cannot atomically revoke bytes after serialization or
delivery. Frontend invalidation remains required. An in-flight network request
could already have been admitted before it is discarded or canceled. Full
Supabase Auth and PostgREST acceptance remains separate from PostgreSQL role
and RPC tests.

## Checks before any live acceptance

Confirm a scoped server-side credential, approved voice and model IDs, voice
usage rights, provider and upstream retention, workspace billing and pricing,
durable reservations, shared request/rate/concurrency/spend limits, restricted
HTTPS egress, and a deployment-wide kill switch. Obtain separate written
approval for the catalog check and for one synthetic synthesis check. Do not
enable live calls as part of this milestone.

## Reproduce

```sh
python -m pytest -q backend/tests/test_offline_coaching.py
python -m pytest -q backend
python -m pytest -q contracts
python -m contracts.generate --check --typescript-fixtures
python -m pip check
python .github/scripts/check_repository.py
git diff --check
```

For the disposable PostgreSQL lane, follow the Block A/C local bootstrap, run
all four SQL suites, then include `test_offline_coaching.py` with the adjacent
P2 acceptance tests and the loopback-only `R2_LOCAL_PORT` / `R4_LOCAL_PORT`
settings. No provider credentials are needed.

## Observed results

- Block D added 39 cases: 37 passed without a database and two ran in each
  disposable database lane. Those lanes verified database Stop and assessment
  consent withdrawal while synthesis was pending.
- Focused Block A–D and provider regressions: 371 passed, 35 skipped. Full
  backend: 918 passed, 40 skipped. Contracts: 159 passed. Binding drift passed
  and 56 TypeScript fixtures type-checked.
- Fresh and upgrade PostgreSQL each applied nine migrations and passed all
  four SQL suites. Each recorded 262 passes and one prefix-only skip.
- Dependency, repository, whitespace, and scoped credential checks passed.
  Gitleaks was unavailable. The balanced P2 corpus and frozen P1 hash checks
  passed. Hosted CI results apply to the Block C.2 baseline only.

Proposed commit message: `feat(p2): complete offline conversational and voice coaching acceptance`.
