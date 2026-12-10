# SafeMove external AI integration

P2 Milestone 5 exposes coaching explanations, optional speech, and restricted English and Spanish coaching chat. The default configuration uses the labelled Adaption mock and text-only voice fallback. Provider documentation was checked on December 9, 2026.

## Verified provider documentation

| Provider | Documented SDKs and HTTP contract |
| --- | --- |
| Adaption | The official SDK is Python `adaption`, with synchronous and asynchronous clients. The runtime adapter uses HTTP `POST https://api.prod.adaptionlabs.ai/api/v1/chat/completions` with `Authorization: Bearer <ADAPTION_API_KEY>`. The chat endpoint documents structured `json_schema` output. `GET /api/v1/models` lists hosted models, and `POST /api/v1/responses` is another inference endpoint. AutoScientist uses `POST /api/v1/autoscientist` for training and `GET /api/v1/autoscientist/{experiment_id}/download` for the checkpoint. [SDK](https://github.com/adaptionlabs/adaption-python) · [API endpoints](https://docs.adaptionlabs.ai/api/) · [Chat reference](https://docs.adaptionlabs.ai/api/resources/chat/subresources/completions/methods/create) · [API keys](https://docs.adaptionlabs.ai/introduction/create-api-keys) · [AutoScientist](https://docs.adaptionlabs.ai/autoscientist-quickstart/) |
| ElevenLabs | The official quickstart lists SDK examples for Python, TypeScript, Go, Java, C#, Ruby, PHP, and Rust. The runtime adapter uses HTTP `POST https://api.elevenlabs.io/v1/text-to-speech/{voice_id}?output_format=mp3_44100_128` with `xi-api-key`, `text`, and `model_id`. The response contains MP3 audio. The default multilingual model detects the language from the supplied text. [Create speech](https://elevenlabs.io/docs/api-reference/text-to-speech/convert) · [SDK quickstart](https://elevenlabs.io/docs/overview/intro/) · [Error reference](https://elevenlabs.io/docs/eleven-api/resources/errors) |

## P1 model handoff

P1 owns training and evaluation. P2 consumes the existing [movement analysis fields](movement-guidance-api.md) and owns the SAFE-GATE and practice-library checks. The checked-out project, P1 movement-engine branch search, and Adaption issue search yielded no hosted coaching model or evaluation artifact. P1 confirmation is pending.

P1 should supply the hosted model ID confirmed for Chat Completions and strict JSON output, the versioned checkpoint and compatible serving configuration, the evaluation report, and synthetic English and Spanish examples. A training run ID or checkpoint archive needs a confirmed serving route before P5 can use it. The runtime currently targets the documented Adaption hosted endpoint.

The training and serving contract uses `task`, `language`, `movement`, and `options`. Each option has a `finding_code` and `practice_id` that SAFE-GATE and the library already approved. Return exactly one selection per input pair, in the desired explanation order, with `emphasis` set to `observation` or `focus`. The example selects the only approved lunge option.

```json
{"selections":[{"finding_code":"movement_instability","practice_id":"supported_split_stance_bend","emphasis":"observation"}]}
```

Evaluate exact schema and pair adherence, rejection of extra advice or unsafe practice IDs, observation and focus ordering, usefulness in both locales, and latency under the configured deadline. Supply a comparison with the deterministic baseline. P2 renders the final text from approved finding and practice wording. SPORT-DNA context and confidence stay in the local structured result.

## API contract for P4 and P5

All four POST routes reuse the existing authenticated user context in Supabase mode. Send the signed-in user's Supabase access token as a bearer token to SafeMove. Local demo mode uses the shared synthetic user and is appropriate for local smoke tests. Request bodies and private responses should stay out of gateway and application logs.

| Route | Request | Response |
| --- | --- | --- |
| `POST /api/coach/explain` | Existing guidance request with `analysis`, `safety_intake`, and optional `language` | `summary`, `explanations` keyed by finding and practice, `source`, and provider status |
| `POST /api/coach/recommend` | Same as explain | Same as explain, plus authoritative `recommendations` matched by SAFE-GATE and the practice library |
| `POST /api/voice/speak` | `category`, optional `language` and `finding_code` for a specific cue or instruction, and either guidance fields or the chat `session_id` | `status: audio` with `audio_base64` and `media_type: audio/mpeg`, or `status: text_fallback` with a machine-readable `reason`. Both include `text`. |
| `POST /api/voice/chat` | `question`, optional `language`, and exactly one of `context` for the first turn or `session_id` for later turns | `session_id`, `text`, and `status` of `answered`, `restricted`, or `refused` |
| `GET /api/info` | No provider credentials | Configuration or latest outcome under `provider_status`. States include `mock`, `unconfigured`, `configured`, `available`, and `degraded`. Status is local to the backend process. |

Every successful POST includes the authoritative `safety` and `decision` objects and a localized `visual_safety_message`. Render the visual safety message from the SAFE-GATE, coaching, or chat response immediately. Fetch speech separately and play the decoded MP3 only when available. A speech timeout, upstream error, or rate limit returns HTTP 200 with text and no audio. When available, `retry_after_seconds` tells the client when another audio request may be attempted. Normal authentication, validation, and repository errors retain their API status codes.

Speech categories are `movement_instruction`, `coaching_cue`, `assessment_summary`, and `safety_message`. The server rechecks the supplied context before speaking. A restricted movement or unsupported finding receives local fallback text. The safety message category can speak the escalation on demand even when practice is blocked. For playback after chat, render the chat turn's safety message immediately, then pass its `session_id` to speech so the audio request inherits the conversation's restrictions.

Supported locales are `en` and `es`. Chat routes complete supported questions to local observations, cues, practice rationales, and safety messages. Example prompts include “What did the assessment show?”, “Why this practice?”, “Give me a coaching cue”, “What are my restrictions?”, “¿Qué mostró la evaluación?” and “¿Por qué esta práctica?”. Unknown questions and requests for medical diagnosis or clearance are refused. Spoken Spanish instructions are available for the bundled `synthetic-v1` library. Revised practices need matching reviewed Spanish copy or receive a localized text fallback. Structured upstream guidance fields retain their existing English wording.

Chat retains the initial intake and a minimal analysis and rechecks the user's latest stored history at every turn. Earlier restrictions and withheld practices remain in effect through later turns. The store is owner-bound and keeps up to 1,000 active sessions per backend process for 20 minutes. For the prototype deploy chat on a single backend worker. A different worker, restart, expiry, or capacity eviction returns 404 and requires a fresh context and safety intake. Multi-worker deployment needs shared session storage or session affinity.

## P5 deployment and live verification

1. Copy the root `.env.example` to an ignored `.env` for local use, or set the values in the backend secret store. For synthetic mode set `SAFEMOVE_ENV=development` and `SAFEMOVE_ENABLE_MOCK=1` alongside `ADAPTION_MODE=mock`. Start from `backend` with `python -m uvicorn --factory app.main:create_app --host 127.0.0.1 --env-file ../.env` for local use. Configure Supabase authentication for shared environments.
2. Leave `ADAPTION_MODE=mock` until P1 hands off the evaluated hosted model. For staging, set `ADAPTION_MODE=live`, `ADAPTION_API_KEY`, and `ADAPTION_MODEL_ID`, then restart. Use the exact model ID confirmed for the account. The default 4-second budget includes one retry of a transient error when time permits. Invalid outputs, permanent errors, or an exhausted budget use deterministic text.
3. Set `ELEVENLABS_API_KEY` with text-to-speech access, `ELEVENLABS_VOICE_ID` for a voice accessible by that account, and `ELEVENLABS_MODEL_ID` for an enabled TTS model supporting English and Spanish. The default is `eleven_multilingual_v2`. The default audio budget is 5 seconds. A 429 returns text immediately upon receipt. Set `ELEVENLABS_ZERO_RETENTION=true` only for an account authorized to use the enterprise zero-retention parameter. Confirm account retention requirements for both services before enabling staging traffic. [ElevenLabs authentication](https://elevenlabs.io/docs/api-reference/authentication) · [ElevenLabs model list](https://elevenlabs.io/docs/api-reference/models/list)
4. Allow server egress to `api.prod.adaptionlabs.ai` and `api.elevenlabs.io`. Adaption receives only the locale, task, movement type, and approved finding and practice codes. ElevenLabs receives only approved, server-rendered text and synthesis configuration. The Adaption request sets `store=false`. Confirm provider retention and logging at the account level separately.
5. Verify staging with an authorized synthetic account. Create the synthetic profile from `backend/tests/fixtures/user_intelligence.json` using `POST /api/profile`. Use the lunge or squat object from `backend/tests/fixtures/synthetic_movement_analysis.json` as `analysis`, and the intake below. Call `/api/coach/explain` and `/api/coach/recommend` in English and Spanish and verify `source=adaption_ai`, valid selections, and `provider.state=available`. Compare medical safety status and practice IDs against `/api/recommendations` for the same input. Call `/api/voice/speak` for all four categories and verify that decoded audio plays and matches the displayed text. Repeat visual checks with an urgent red flag and with audio disabled or rate-limited. Record the tested model, voice, locale, and status without keeping provider secrets or health data in evidence.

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

Run `python -m pytest -q` from `backend`. The full backend run passed all 148 tests, including 33 external integration cases using synthetic assessments, the labelled mock, and HTTP mock transports for both providers. Starlette reported a `TestClient` deprecation warning for its HTTPX integration. Live verification remains pending. Adaption requires P1's evaluated hosted model and a staging key. ElevenLabs requires a staging key, voice, and supported model.
