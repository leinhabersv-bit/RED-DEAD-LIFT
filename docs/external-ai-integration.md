# SafeMove external AI integration

P2 exposes coaching explanations, optional speech, and restricted English and Spanish coaching chat. The default configuration uses the labelled Adaption mock and text-only voice fallback. Adaption documentation was checked on December 12, 2026. The [P2 Adaption acceptance audit](P2_ADAPTION_ACCEPTANCE.md) contains the current deployment gate and the two live verification procedures.

## Verified provider documentation

| Provider | Documented SDKs and HTTP contract |
| --- | --- |
| Adaption | The adapter uses bearer-authenticated `POST /api/v1/chat/completions` with strict `json_schema` and one attempt. The provider documents `GET /api/v1/models` as the catalog for Responses. [Chat Completions](https://docs.adaptionlabs.ai/api/resources/chat/subresources/completions/methods/create) · [Model catalog](https://docs.adaptionlabs.ai/api/python/resources/models/methods/list) |
| ElevenLabs | The official quickstart lists SDK examples for Python, TypeScript, Go, Java, C#, Ruby, PHP, and Rust. The runtime adapter uses HTTP `POST https://api.elevenlabs.io/v1/text-to-speech/{voice_id}?output_format=mp3_44100_128` with `xi-api-key`, `text`, and `model_id`. The response contains MP3 audio. The default multilingual model detects the language from the supplied text. [Create speech](https://elevenlabs.io/docs/api-reference/text-to-speech/convert) · [SDK quickstart](https://elevenlabs.io/docs/overview/intro/) · [Error reference](https://elevenlabs.io/docs/eleven-api/resources/errors) |

## P1 model handoff

P1 reviews model suitability and trusted movement evidence. P2 consumes the existing [movement analysis fields](movement-guidance-api.md) and owns the SAFE-GATE and practice-library checks. P1/P2 review of the model and answer set is pending.

P1 and P2 should review the exact direct hosted model for Chat Completions and strict JSON output and sign off on the synthetic English and Spanish answers.

The inference request uses `task`, `language`, `movement`, and `options`. Each option has a `finding_code` and `practice_id` that SAFE-GATE and the library already approved. Return exactly one selection per input pair, in the desired explanation order, with `emphasis` set to `observation` or `focus`.

```json
{"selections":[{"finding_code":"bilateral_asymmetry","practice_id":"supported_shallow_squat","emphasis":"observation"}]}
```

Evaluate exact schema and pair adherence, rejection of extra advice or unsafe practice IDs, observation and focus ordering, usefulness in both locales, and latency under the configured deadline. Supply a comparison with the deterministic baseline. P2 renders the final text from approved finding and practice wording. SPORT-DNA context and confidence stay in the local structured result.

## API contract for P4 and P5

All four POST routes reuse the existing authenticated user context in Supabase mode. Send the signed-in user's Supabase access token as a bearer token to SafeMove. Local demo mode uses the shared synthetic user and is appropriate for local smoke tests. Request bodies and private responses should stay out of gateway and application logs.

| Route | Request | Response |
| --- | --- | --- |
| `POST /api/coach/explain` | Existing guidance request with `analysis`, `safety_intake`, and optional `language` | `summary`, `explanations` keyed by finding and practice, `source`, and provider status |
| `POST /api/coach/recommend` | Same as explain | Same as explain, plus authoritative `recommendations` matched by SAFE-GATE and the practice library |
| `POST /api/voice/speak` | `category`, optional `language` and `finding_code` for a specific cue or instruction, and either guidance fields or `conversation_id` | `status: audio` with `audio_base64` and `media_type: audio/mpeg`, or `status: text_fallback` with a machine-readable `reason`. Both include `text`. |
| `POST /api/voice/chat` | `question`, optional `language`, and exactly one of `context` for the first turn or `conversation_id` for later turns | `conversation_id`, `text`, and `status` of `answered`, `restricted`, or `refused` |
| `GET /api/info` | No provider credentials | Configuration or latest outcome under `provider_status`. States include `mock`, `unconfigured`, `configured`, `available`, and `degraded`. Status is local to the backend process. |

Every successful POST includes the authoritative `safety` and `decision` objects and a localized `visual_safety_message`. Render restrictions from SAFE-GATE or the local chat response immediately. Fetch speech separately. A speech timeout, upstream error, or rate limit returns HTTP 200 with text and no audio. `retry_after_seconds` carries the provider hint when available. Normal authentication, validation, and repository errors retain their API status codes. [P4 playback and live verification](P4_VOICE_PLAYBACK.md)

Speech categories are `movement_instruction`, `coaching_cue`, `assessment_summary`, and `safety_message`. The server generates provider input from the approved copy and current guidance. It checks safety again after synthesis and drops stale audio if the evaluation changed. A restricted movement or unsupported finding receives local fallback text. The safety message category can speak the escalation on demand when practice is blocked. Pass `conversation_id` to speak using a conversation's restrictions. Direct assessment speech uses the assessment `session_id`, `safety_decision_id`, `analysis_id` and `data_mode` from the trusted handoff. The old top-level conversation `session_id` receives HTTP 422.

Supported locales are `en` and `es`. Chat routes complete supported questions to local observations, cues, practice rationales, and safety messages. Example prompts include “What did the assessment show?”, “Why this practice?”, “Give me a coaching cue”, “What are my restrictions?”, “¿Qué mostró la evaluación?” and “¿Por qué esta práctica?”. Unknown questions and requests for medical diagnosis or clearance are refused. Spoken Spanish instructions are available for the bundled `synthetic-v1` library. Revised practices need matching reviewed Spanish copy or receive a localized text fallback. Structured upstream guidance fields retain their existing English wording.

Chat keeps the starting guidance context and previous evaluation and rechecks the owner's stored history and trusted evidence at each turn. Earlier restrictions and withheld practices remain in effect through later turns. The store holds up to 1,000 active conversations per backend process for 20 minutes from creation. A different worker, restart, expiry, capacity eviction, or wrong owner returns HTTP 404 with the same recovery message. A fresh turn needs a fresh owner-scoped safety context. Conversation continuity across workers or restarts is a deployment decision for P5.

## P5 deployment and live verification

1. Copy the root `.env.example` to an ignored `.env` for local use, or set the values in the backend secret store. For synthetic mode set `SAFEMOVE_ENV=development` and `SAFEMOVE_ENABLE_MOCK=1` alongside `ADAPTION_MODE=mock`. Start from `backend` with `python -m uvicorn app.main:app --host 127.0.0.1 --env-file ../.env` for local use. Configure Supabase authentication for shared environments.
2. Keep application Adaption traffic disabled for this phase. Run the catalog and synthetic inference procedures in separate explicitly approved processes from the [P2 audit](P2_ADAPTION_ACCEPTANCE.md).
3. Set `ELEVENLABS_ENABLED=1` only for an approved environment outside mock mode. Configure `ELEVENLABS_API_KEY` with text-to-speech access and set the exact approved `ELEVENLABS_VOICE_ID` and `ELEVENLABS_MODEL_ID`. The request deadline defaults to five seconds. P5's worker-local controls bound concurrency and volume, suppress duplicate synthesis of the same owner/context/category/locale/copy for 15 minutes, and open a circuit after provider failures. Each billable operation makes at most one POST. Set `ELEVENLABS_ZERO_RETENTION=true` only when the account has access to the provider's enterprise option. [ElevenLabs authentication](https://elevenlabs.io/docs/api-reference/authentication) · [ElevenLabs model list](https://elevenlabs.io/docs/api-reference/models/list)
4. Gate provider egress on the applicable approval. Adaption receives locale, task, movement type, and the allowlisted finding and practice codes. ElevenLabs receives server-rendered text and synthesis configuration. Confirm account retention and logging separately.
5. Use the two-message synthetic smoke procedure after the voice, model, and access are approved. All four categories can be verified offline in both locales. [P4 playback and live verification](P4_VOICE_PLAYBACK.md)

```json
{
  "injury_history_confirmed": true,
  "has_current_symptoms": false,
  "professional_clearance": {"status": "not_required"},
  "red_flags": {
    "chest_pain": false,
    "difficulty_breathing": false,
    "fainting_or_loss_of_consciousness": false,
    "new_numbness_or_weakness": false,
    "unable_to_bear_weight": false
  }
}
```

## Test evidence

Run `python -m pytest -q` from `backend`. The [P2 audit](P2_ADAPTION_ACCEPTANCE.md) records the latest synthetic Adaption results and live status. ElevenLabs live verification requires a staging key, voice, and supported model.
