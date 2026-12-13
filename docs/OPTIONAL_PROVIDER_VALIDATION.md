# Optional provider validation

December 13, 2026. Reviewed the [P2 acceptance audit](P2_ADAPTION_ACCEPTANCE.md) and the Adaption integration, ElevenLabs integration, and provider failure runbook from `feat/infrastructure` at `672a0c9`. The checks below cover the local P2 checkout.

## Provider configuration

| Provider | Verified public contract | Account evidence still required |
| --- | --- | --- |
| Adaption | Bearer-authenticated `GET /api/v1/models` and `POST /api/v1/chat/completions` at `https://api.prod.adaptionlabs.ai`. Chat Completions documents structured output. The hosted model price table covers Responses. `store=false` controls storage of the retrievable completion. The Python SDK retries some failures by default. [Catalog](https://docs.adaptionlabs.ai/api/python/resources/models/methods/list) · [Chat Completions](https://docs.adaptionlabs.ai/api/resources/chat/subresources/completions/methods/create) · [Pricing](https://docs.adaptionlabs.ai/inference-stacks/models) · [SDK retries](https://docs.adaptionlabs.ai/api/python/#retries) | Approved organization and key scopes, exact direct model and Chat Completions entitlement, strict-schema support, provider and upstream retention and use rights, account pricing, hard spend cap, and rate, concurrency, and credit quota. P1/P2 review of the model and answer set is pending. |
| ElevenLabs | `GET /v1/models`, `GET /v2/voices`, and `POST /v1/text-to-speech/{voice_id}` at `https://api.elevenlabs.io`. The app requests `mp3_44100_128`. Zero Retention Mode with `enable_logging=false` requires the applicable enterprise entitlement. Keys support scope, credit limits, and IP restrictions. Plan and model affect concurrency. [Models](https://elevenlabs.io/docs/api-reference/models/list) · [Voices](https://elevenlabs.io/docs/api-reference/voices/search) · [Speech](https://elevenlabs.io/docs/api-reference/text-to-speech/convert) · [Retention](https://elevenlabs.io/docs/eleven-api/resources/zero-retention-mode) · [Workspace keys](https://elevenlabs.io/docs/overview/administration/workspaces/api-keys) · [Concurrency](https://elevenlabs.io/docs/overview/models#concurrency-and-priority) | Approved workspace and key scopes, exact model and voice, synthesis entitlement, locale, voice and output rights, retention, voice and model charges, credit and overage settings, hard spend cap, and rate, concurrency, and credit quota. |

Both application providers are closed to live traffic. A fully configured provider still returns `deployment_controls_required`. The demo uses the labelled local Adaption mock and deterministic SAFE-GATE text, including the visual alert, with ElevenLabs text fallback. Run the browser demo with spoken coaching off.

## Offline evidence

- The credential-free backend suite passed 223 tests. The draft English and Spanish Adaption comparisons check the deterministic baseline and mock HTTP adapter against `synthetic-squat-draft-v1`. Seven blocked or limited cases made zero Adaption attempts. Eight invalid selection cases returned the deterministic output.
- Mock HTTP coverage includes missing configuration, timeout, 429, 5xx, invalid schema and MP3, cancellation, and log redaction. For both providers, three simulated 503s open the circuit. A new synthetic operation succeeds after cooldown while the old operation remains reserved. A 429 synthesis response preserves text and returns the retry hint without replaying the POST.
- Changing owner-scoped safety during synthesis or inference discards the stale MP3 or selection. The routes return current safety text and suppress outdated guidance. Urgent visual restrictions are available independently of speech.

## Catalog evidence

Held per user direction. Zero authenticated GETs. Catalog authorization is limited to the individually approved endpoints with a named workspace or organization, a scoped key, an exact runner, and billing clearance. ElevenLabs `/v1/models` can respond without a key, so a 200 there cannot establish key validity. A returned model or voice ID establishes visibility only. [ElevenLabs models](https://elevenlabs.io/docs/api-reference/models/list) · [Adaption catalog](https://docs.adaptionlabs.ai/api/python/resources/models/methods/list)

## Inference and audio evidence

Zero paid POSTs. Live model suitability, real MP3 decoding and listening, and billing reconciliation remain unverified. Separate account-owner approval covers one fixed Adaption pair with at most 768 completion tokens plus its fixed input, or one fixed ElevenLabs safety message in the approved locale. The isolated runners reserve the approval before egress. Preserve receipts through timeout, cancellation, and ambiguous outcomes and reconcile usage before a new approval. [Adaption smoke](P2_ADAPTION_ACCEPTANCE.md#approval-b--one-synthetic-inference-post) · [ElevenLabs smoke](P4_VOICE_PLAYBACK.md#restricted-elevenlabs-smoke)

## Application deployment gate

The local executor suppresses POST replays, reserves operation IDs for 15 minutes, enforces worker-local limits, and records fixed failure codes, attempts, and latency. The HTTP transport pins each provider origin and disables redirects and environment proxies. These are application-level checks. A deployed gateway, worker pool, and provider account still need the following verified controls before release.

1. Reserve a stable operation key and worst-case charge atomically against the account or workspace before egress. Use one shared source of truth across replicas and any other account consumers. Keep ambiguous operations reserved across restart and rollout until reconciled. Exclude POST retries at the client, gateway, and job layers. Fail closed when admission is unavailable.
2. Enforce account-wide rate, concurrency, and hard spend limits together, with provider-side ceilings when available. Verify competing operations across two replicas, interrupted requests, restart, and exhausted limits.
3. Restrict the credential and exact method, HTTPS origin, and path to the admitted runner or service. Deny other destinations. Verify a deployment-wide kill switch stops new egress across replicas and keeps fallback available. Review gateway, runner, and app logs for safe status and counters only. Keep keys, operation IDs, user data, prompts, provider bodies, and audio out of logs.

## P2 and P4 chat recovery acceptance

Proposed demo policy pending P2/P4 agreement. Prefer one worker for continuity. Conversations expire 20 minutes after creation and can disappear on restart, worker changes, or capacity eviction. The same private 404 covers unknown and foreign IDs. A new conversation requires current owner-scoped safety context and an explicit user turn. Keep the latest visual restriction visible while safety refreshes and keep movement audio disabled during recovery.

Use the signed-in P4 coaching build with a synthetic assessment, providers disabled, and browser request interception. This makes the recovery test repeatable without waiting 20 minutes.

1. Start chat and capture the conversation ID. Hold a synthetic speech response. For the next chat follow-up, return HTTP 404 with `Cache-Control: no-store` and `{"detail":"Conversation unavailable. Start a new conversation with a fresh safety intake."}`. Repeat with the 404 on a conversation-scoped speech request. The recovery prompt should appear immediately, audio should stop, and the old answer should no longer be actionable.
2. Release the held speech response, then update safety to an urgent hold. Assert playback never starts from the old response. Assert the latest visual warning appears independently of audio. Repeat with an already playing local fixture and verify it stops.
3. Observe the request log. It should show no automatic POST replay and no reuse of the expired ID. Refresh the signed-in user's safety context, explicitly ask again, and verify the first turn sends `context` and receives a different `conversation_id`. Repeat in another worker or after restart with the synthetic repository shared between workers.

The backend suite exercises expiry, replacement, cross-worker and wrong-owner privacy, and stale-audio suppression. The P4 frontend source on `672a0c9` clears the ID on a chat 404 and prompts the user to ask again. It retains the transcript, and its speech request uses assessment context rather than the conversation ID. Browser acceptance and the fresh-safety recovery flow are pending on the integrated P4 build.
