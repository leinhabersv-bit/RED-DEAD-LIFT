# P5 ElevenLabs offline review, 2026-12-15

The application factory keeps configured live speech behind deployment_controls_required.
The shared static-cue path uses ElevenLabsVoice and ReservedVoiceExecutor.
Do not pass dynamic text through the separate ElevenLabsSpeech adapter. No new
HTTP routes, provider credentials or application enable flags were added.

## Shared admission

[Provider admission SQL](../deployment/provider_admission.sql) replaces the
earlier Adaption-only review file. Keep it outside application migrations. Use
a separate ledger for each provider account and share it across that account’s
workers. The runner role is safemove_provider_runner. For voice the policy
provider is elevenlabs, target is the approved voice ID and model is the exact
approved model. A missing policy denies requests. The model and voice checks
do not prove account entitlement or voice rights.

Use a stable operation per authorized cue. The server must bind each operation
to the current owner, session, assessment, revision, locale and reviewed cue.
The current and voice_consent callbacks must separately confirm live authority
and explicit current voice consent for that operation. The test callbacks are
synthetic. A CoachingRevision is mandatory on the reserved path. Static cache
hits are disabled on that path so they cannot skip consent or ledger checks.
Only catalog text and model ID are in the POST body. No automatic POST retry.
See [shared limits and reconciliation](P5_ADAPTION_ADMISSION.md).

The static adapter checks the bounded audio/mpeg stream for complete MPEG-2
Layer III frames at 22.05 kHz and 32 kbps. This verifies framing only. It cannot
establish decodability, speech quality or meaning. Preserve visual restrictions,
suppress stale answers and retain eligible text when audio alone fails.
Withdrawal cannot retract already heard audio or undo a billed operation.

## Reproduction and release gates

Use the fresh p5_empty template described in the Adaption review. Include
backend/tests/test_shared_voice.py and backend/tests/test_elevenlabs_readiness.py
with the five provider suites. Run frontend/tests/frontier-browser-smoke.mjs
from frontend after building with Chrome available via CHROME_BIN.

Local results were 274 focused provider tests and 906 backend tests in the
upgraded database run. These counts overlap. The migration-seven-only test
passed separately. Five SQL suites and the fixture browser checks passed.
Workers used independent connections in one process. Playback was simulated.

Before release coordinate with P2 and P4 on consent and operation binding,
static catalog review, invalidation and deployment routing. Confirm provider
credential scope, voice usage rights, model, billing, retention and approved
cost bounds. Verify independent replica enforcement and live audio separately.
Obtain explicit approval for each live catalog probe and synthetic synthesis.
