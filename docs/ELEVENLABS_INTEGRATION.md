# SafeMove ElevenLabs integration

## Verification status

On December 10, 2026, local inspection confirmed that the key is present in
the ignored, untracked `backend/.env`, with `ELEVENLABS_ENABLED=0`.
Configuration, catalog handling, and audio handling were exercised with
synthetic fixtures and an in-memory HTTP transport. Live HTTPS reachability,
HTTP status, account authentication and permissions, catalog contents, and
audio generation remain pending.

The official endpoint references describe both catalog GETs as metadata
operations. The endpoint references and billing guide do not explicitly
establish zero credits or charges for either exact request. Keep each probe
paused until ElevenLabs confirms its billing behavior for the workspace and
P5 clears that specific request. Synthesis requires separate approval.
[Model catalog](https://elevenlabs.io/docs/api-reference/models/list) ·
[Voice catalog](https://elevenlabs.io/docs/api-reference/voices/search) ·
[Billing](https://elevenlabs.io/docs/overview/administration/billing)

## Official capabilities and account checks

| Capability | Published behavior and SafeMove decision |
| --- | --- |
| Authentication | Use `xi-api-key` on the server. ElevenLabs documents key scope restrictions, credit quotas, and IP allowlisting. The configured scopes are user-reported. Confirm actual workspace access before use. [Authentication](https://elevenlabs.io/docs/api-reference/authentication) |
| Models | `GET /v1/models` documents the key header as optional. A successful response alone cannot establish key validity. Use `model_id`, `can_do_text_to_speech`, supported languages, and the published model text limit to review candidates. [Models API](https://elevenlabs.io/docs/api-reference/models/list) |
| Voices | `GET /v2/voices` lists available voices with filtering and pagination. One page or a configured-ID lookup checks visibility. Confirm synthesis entitlement, voice rights, and any voice-specific rates separately. [Voices API](https://elevenlabs.io/docs/api-reference/voices/search) · [Voice Library](https://elevenlabs.io/docs/eleven-creative/voices/voice-library) |
| Synthesis and streaming | `POST /v1/text-to-speech/{voice_id}` returns audio. The API also documents HTTP streaming at `POST /v1/text-to-speech/{voice_id}/stream` and WebSocket input at `/v1/text-to-speech/{voice_id}/stream-input`. SafeMove prepares buffered HTTP conversion. [Create speech](https://elevenlabs.io/docs/api-reference/text-to-speech/convert) · [Stream speech](https://elevenlabs.io/docs/api-reference/text-to-speech/stream) · [WebSocket](https://elevenlabs.io/docs/api-reference/text-to-speech/v-1-text-to-speech-voice-id-stream-input/) |
| Formats and languages | The documented output formats include MP3, PCM, WAV, and μ-law. Some formats are plan-dependent. Multilingual models have different supported languages and input limits. SafeMove's prepared format is `mp3_22050_32`. No voice or model ID is selected by default. [Output formats](https://elevenlabs.io/docs/api-reference/text-to-speech/convert) · [Models and languages](https://elevenlabs.io/docs/overview/models) |
| Limits and metering | HTTP 429 can represent an endpoint rate limit or concurrent request cap. Credits depend on the text length, model, voice, and plan. Review model pricing factors, voice multipliers, workspace limits, and any overage or prepaid behavior before approving spend. [Errors](https://elevenlabs.io/docs/eleven-api/resources/errors) · [Concurrency](https://elevenlabs.io/docs/overview/models#concurrency-and-priority) · [Billing](https://elevenlabs.io/docs/overview/administration/billing) |
| Voice and output rights | Check the selected voice's license, permitted use and redistribution, and any availability notice period. The billing guide describes commercial use on paid plans and noncommercial use with attribution on free plans. Apply the terms for the applicable region and voice. [Billing and licenses](https://elevenlabs.io/docs/overview/administration/billing) · [Voice Library](https://elevenlabs.io/docs/eleven-creative/voices/voice-library) · [Terms](https://elevenlabs.io/terms-of-use) |
| Retention | The vendor documents default retention for text input and generated audio. Eligible enterprise workspaces can request Zero Retention Mode with `enable_logging=false`. Verify the account and endpoint entitlement before using that mode. [Zero Retention Mode](https://elevenlabs.io/docs/eleven-api/resources/zero-retention-mode) |

## Secure local configuration

Keep `ELEVENLABS_ENABLED=0` in `backend/.env`. Store `ELEVENLABS_API_KEY`
in that file or an approved server secret store. Keep it out of browser
variables, Git, CI logs, shell history, and screenshots. Use **Models: Access**
for the model probe, **Voices: Read** for voice lookup, and **Text to Speech:
Access** only for subsequently approved synthesis. These are the scopes
reported for the current key. Leave unrelated scopes disabled. A dedicated
catalog key can exclude synthesis access. Set a conservative provider-side
credit quota before any approved generation.

`ELEVENLABS_MODEL_ID` and `ELEVENLABS_VOICE_ID` are optional for catalog
inspection. Set both for synthesis after P2 and P5 approve the exact IDs.
IDs allow ASCII letters, digits, `_`, and `-`, with an alphanumeric first
character and a maximum of 256 characters. Never copy credentials into an ID.
If set, `ELEVENLABS_BASE_URL` must be `https://api.elevenlabs.io`.
`ELEVENLABS_TIMEOUT_SECONDS` defaults to five seconds and accepts 1–30 seconds.
The catalog CLI and synthesis each make at most one attempt, regardless of
`ELEVENLABS_MAX_RETRIES`. Explicit mock mode disables the provider.

Run from the repository root. Reuse the existing virtual environment and env
file if present. The commands below only inspect configuration and do not
contact ElevenLabs. Offline `unknown` means the configuration passed local
validation. `disabled` is expected without the override or in mock mode.
`missing_credentials` means the key is absent or empty.

### macOS Terminal

```sh
test -x .venv/bin/python || python3.13 -m venv .venv
.venv/bin/python -m pip install -r backend/requirements.txt
test -e backend/.env || cp backend/.env.example backend/.env
git check-ignore -v backend/.env
git ls-files -- backend/.env
ELEVENLABS_ENABLED=1 .venv/bin/python -m backend.scripts.verify_ai_providers --provider elevenlabs
```

### Windows PowerShell

```powershell
if (-not (Test-Path .\.venv\Scripts\python.exe)) { py -3.13 -m venv .venv }
.\.venv\Scripts\python.exe -m pip install -r backend/requirements.txt
if (-not (Test-Path backend/.env)) { Copy-Item backend/.env.example backend/.env }
git check-ignore -v backend/.env
git ls-files -- backend/.env
cmd.exe /d /c 'set ELEVENLABS_ENABLED=1&& .\.venv\Scripts\python.exe -m backend.scripts.verify_ai_providers --provider elevenlabs'
```

Git should report the ignore rule and print no tracked path. An offline
configuration error reports the name or type of the setting without its value.

## Live probes after billing clearance

Run only the command for the individually cleared endpoint. Each invocation
uses a process-only enable override and sends one GET with no request body or
automatic replay. The voice probe checks one page and filters by the
configured ID when supplied. It does not follow pagination tokens. Neither
command generates audio or starts an agent session.

macOS Terminal

```sh
ELEVENLABS_ENABLED=1 .venv/bin/python -m backend.scripts.verify_ai_providers --provider elevenlabs --live --catalog models
ELEVENLABS_ENABLED=1 .venv/bin/python -m backend.scripts.verify_ai_providers --provider elevenlabs --live --catalog voices
```

Windows PowerShell

```powershell
cmd.exe /d /c 'set ELEVENLABS_ENABLED=1&& .\.venv\Scripts\python.exe -m backend.scripts.verify_ai_providers --provider elevenlabs --live --catalog models'
cmd.exe /d /c 'set ELEVENLABS_ENABLED=1&& .\.venv\Scripts\python.exe -m backend.scripts.verify_ai_providers --provider elevenlabs --live --catalog voices'
```

On HTTP 200 the verifier reports validated catalog metadata, counts, and the
configured ID's visibility. A model marked unsupported for TTS fails the
probe. An unknown TTS capability needs follow-up. If a configured voice is
absent and there are more pages, the result is `not_seen`, which leaves access
to that ID unresolved. Both `not_seen` and `not_listed` exit nonzero. HTTP 401
reports authentication rejection. HTTP 403 reports denied access and can
reflect scopes, workspace policy or IP restrictions. HTTP 429 and 5xx are
reported without retry. On a timeout or network error without an HTTP status,
reachability remains unverified. Share sanitized status and counts only.

## Audio, credit and safety boundaries

- `ElevenLabsVoice` takes a reviewed server-owned `ApprovedVoiceLine` catalog.
  It accepts an approved option ID and an opaque server-generated operation
  ID. It submits only static text and the configured model, using the configured
  voice in the route. Do not accept free text, provider-generated instructions,
  health information, user identifiers, recordings, or camera data.
- Synthesis requires an explicit `allow_synthesis` opt-in in addition to
  enabled credentials and the reviewed model and voice settings. It bounds
  speech to 280 printable characters and buffers at most 512 KiB. It accepts
  HTTP 200 `audio/mpeg`, rejects unexpected encodings, and checks the first
  complete frame for the selected MP3 format. Playback and full decoding of
  real provider output remain unverified.
- Share a `ProviderExecutor` per worker. Its default local budget permits one
  generation in flight per provider, 12 admissions per rolling 60 seconds,
  and up to 256 operation reservations for 15 minutes. Keep the same ID for
  the same logical synthesis. Timeout, failed response, and cancellation keep
  the reservation because the provider may already have consumed credits.
  Full capacity or concurrency returns no audio. Reservations are in memory.
  Before enabling multiple workers, add coordinated durable idempotency,
  workspace-wide rate limits, and a reviewed spending ceiling.
  See [provider resilience](PROVIDER_RELIABILITY.md) for budget configuration
  and circuit behavior.
- Optional caching is off by default. With explicit approval and per-line
  opt-in, the service holds up to eight successful static clips in memory for
  five minutes. Confirm that the selected voice and output rights allow reuse.
  Replace the instance when invalidating a voice, model, or approved text.
  Never cache personalized material. Publish telemetry for safe result codes,
  attempt counts and elapsed time. Keep HTTP wire tracing, provider bodies,
  text, and secrets out of runtime logs.
- The shared safety gate runs before synthesis or cache access and again after
  a provider request. Urgent or consult status, restricted movement,
  unavailable or mismatched assessment, and abstention suppress audio.
  Visual guidance and warnings stay immediate when audio is disabled,
  delayed, unavailable, or discarded.

## P2 and P4 handoff

- **P2** supplies current authorized safety and movement context and selects
  a reviewed static cue ID for that specific context. Cancel in-flight work
  when the current context changes and recheck authorization before serving
  audio. Pass a `CoachingRevision` covering the current context and cue approval.
  Reuse `optional_audio()` for the no-audio fallback. Use stable
  operation IDs to avoid rebilling. Coordinate license, model capabilities,
  plan limits and retention with P5 before enabling synthesis.
- **P4** keeps visual guidance independent of audio. Use mock fixtures while
  P2 and P5 agree on authorized media delivery. Play only audio for the
  current assessment and stop playback when safety changes. Keep play and
  stop controls accessible, and treat missing or malformed media as a visual
  fallback. Browser code does not receive provider credentials.
- **P5** confirms separate catalog billing, workspace/key permissions, rights,
  a spend cap, retention approval, and a reviewed voice/model pair before any
  controlled live test. Account entitlements, actual synthesis quality,
  authorized media delivery, and end-to-end integration remain open.
