# SafeMove API contracts

**Version 1.0.0-draft.1 is open for team review.** The API currently serves
`GET /`, `GET /health`, `GET /api/info`, `POST /api/replay/review`, and `POST /api/replay/measure`. All other operations below
are proposed wire contracts. [Changelog](CHANGELOG.md)

## Sources and generated bindings

[OpenAPI 3.1](openapi.yaml) is authoritative for operations, errors, auth,
and parameters. Its body and response schemas refer to the standalone
[Draft 2020-12 schema bundle](schemas/models.yaml), the source of truth for
wire data. [Pydantic models](../backend/app/schemas/contracts.py) and
[TypeScript bindings](../frontend/src/types/contracts.ts) are generated from
the bundle. Use `app.schemas.contracts` in the backend and import from
`frontend/src/types/contracts.ts` in the frontend. Object types are closed
and their fields are required. A nullable field is sent explicitly as
`null` when its value is unavailable. TypeScript checks structure and
literal values. Validate numeric limits, array sizes, and formats at the
runtime boundary using Pydantic or the JSON Schema.

The [synthetic fixtures](fixtures/) are grouped by domain. Each bank has
`data_mode: synthetic` and named cases with `schema` and `value`.
The `value` is the wire example. Fixture metadata does not travel with the
payload. The legacy routes have no `data_mode` field.

## Endpoint inventory

Planned operations require an authenticated bearer token and per-user
authorization. The token identifies the user. The server verifies ownership
of any session, safety decision, profile-linked record, baseline, report, or
conversation cited by the client. Caller-supplied IDs are references and do
not grant access. Report and audio URLs must be short-lived and owner-scoped.
An unknown or other user's resource returns `404` when revealing its existence
would expose private data. Use `403` for a known, disallowed operation.

| Method and path | Request body | Success |
| --- | --- | --- |
| `GET /` | — | 200 `RootResponse`, implemented and public |
| `GET /health` | — | 200 `HealthResponse`, implemented and public |
| `GET /api/info` | — | 200 `InfoResponse`, public. Includes integration states and provider_status with a nullable reason. Configuration alone does not establish live provider access. |
| `POST /api/replay/review` | `ReplayReviewRequest` | 200 `ReplayReview`, implemented and public |
| `POST /api/replay/measure` | `ReplayMeasureRequest` | 200 `ReplayMeasureResult`, implemented and public |
| `GET /api/profile` | — | 200 `UserProfile` |
| `PUT /api/profile` | `ProfileRequest` | 200 `UserProfile` |
| `GET /api/injury-history` | — | 200 `InjuryPage` |
| `POST /api/injury-history` | `InjuryRequest` | 201 `InjuryRecord` |
| `GET /api/pain` | — | 200 `PainPage` |
| `POST /api/pain` | `PainRequest` | 201 `PainRecord` |
| `POST /api/safety/check` | `SafetyCheckRequest` | 200 `SafetyDecision` |
| `POST /api/screening/generate` | `ScreeningRequest` | 200 `ScreeningResponse` |
| `POST /api/movement/analyze` | `AnalyzeRequest` | 200 `AnalysisResponse` |
| `POST /api/movement/predict` | `PredictRequest` | 200 `ForecastResponse` |
| `POST /api/recommendations` | `RecommendationRequest` | 200 `CoachingResponse` |
| `GET /api/progress` | — | 200 `ProgressPage` |
| `GET /api/alerts` | — | 200 `AlertsPage` |
| `GET /api/report/{id}` | — | 200 `AssessmentReport` |
| `POST /api/coach/explain` | `ExplainRequest` | 200 `ExplainResponse` |
| `POST /api/coach/recommend` | `RecommendationRequest` | 200 `CoachingResponse` |
| `POST /api/voice/speak` | `VoiceSpeakRequest` | 200 `VoiceResult` |
| `POST /api/voice/chat` | `VoiceChatRequest` | 200 `VoiceResult` |
| `GET /api/integrations/status` | — | 200 `IntegrationStatus` |

List operations for injury history, pain, progress, and alerts take an optional
opaque `cursor` and `limit` from 1 to 100, with a default of 20. Clients follow
`next_cursor` until it is `null`. Cursors must be scoped to the caller and
the list query.

Planned responses use `ApiError` with a stable `code`, a safe `message`,
a UUID `request_id`, an array of details with JSON Pointer paths, and a
nullable `retry_after_seconds`. OpenAPI lists each operation's responses.
`401` indicates missing or invalid authentication, `403` a forbidden
operation, `404` an unavailable scoped resource, `409` a state conflict,
`413` too large a movement payload, `422` invalid input, `429` throttling,
`500` unexpected failure, and `503` unavailability without a safe fallback.
A safety hold or a low-confidence abstention is a defined 200 result.

## Wire and safety conventions

- Use `snake_case` fields, lowercase canonical UUID strings, and UTC ISO
  8601 timestamps ending in `Z`, with up to six fractional digits. Preserve
  the existing title-case movement list on `GET /api/info`. Planned routes
  use `squat`, `lunge`, `running`, `jump`, and `deadlift`.
- Pain intensity is an integer from 0 to 10. Confidence and landmark visibility
  are from 0 to 1. Keep unavailable quantities `null` and use numeric zero
  only for a measured or explicitly defined zero. Health, movement, and
  coaching fixtures are synthetic and must be kept separate from live records.
- Movement and stability scores are draft descriptive indices from 0 to 100,
  where higher means better performance against the stated movement or
  stability reference. They carry neither a clinical injury probability nor
  evidence of recovery. For a comparison from 60 to 72, the change is 12 score
  points or 20 percent relative to 60. For a measured percentage, the change
  from 60% to 72% is 12 percentage points and a 20% relative increase.
  Use a null relative change if the baseline is zero or either score is
  unavailable. Confirm score comparability across model revisions before
  showing a trend.
- The safety statuses are `eligible`, `caution`, `consult`, and `urgent`.
  Eligible and caution results declare the permitted movements for a screening
  or coaching result and require complete critical information. Consult and
  urgent decisions have an empty permitted list and carry referral information.
  Urgent also carries an urgent alert. A hold blocks actionable screening,
  recommendations, explanations, and voice prompts, including provider
  fallbacks. The schemas enforce these variant boundaries. The service must
  still verify freshness, ownership, and movement restrictions against the
  authoritative decision. Medical thresholds and referral logic require
  professional review and are outside this draft.
- A planned screening response issues server-owned session IDs for the
  permitted movements. Measurements, predictions, coaching, progress, and
  reports link to those sessions. Provider output cannot loosen restrictions,
  and movement scores cannot override a safety decision.

### Movement, coordinates, and measurements

The `landmarks` array has exactly 33 entries in MediaPipe Pose index order.
Keep missing slots in place and set their `position`, `visibility`, or
`confidence` to null as applicable. Camera view, clockwise input rotation
in degrees, and horizontal mirroring relative to the original camera image
describe the input fed to inference. Consumers must use a common transform
before overlaying a ghost or comparing left and right sides.

| Coordinate system | Origin and units |
| --- | --- |
| `image_normalized_mediapipe` | Native input image space. The top-left is the X/Y origin, X increases right, Y increases down, and X/Y scale by input width/height respectively. Z is relative depth with the hip midpoint as origin, with smaller values closer to the camera and a scale roughly comparable to X. Coordinates outside the frame can occur. |
| `world_meters_mediapipe` | Native MediaPipe hip-centered world coordinates in metres. Axes follow the inference output rather than a registered room or calibrated camera frame. P1 and P3 must agree on any transform before cross-view comparison or rendering. |

The MediaPipe model estimates landmark positions from the images. Use
`observed` for directly recorded inputs or events, `estimated` for derived
measurements such as pose-derived joint angles, and `predicted` for forecasts
and counterfactual effects. Predictive angles and deterioration carry explicit
predicted provenance. Phase offsets are integer milliseconds from the start
of the session, and forecast offsets follow the last observed frame. Joint
angles use signed degrees. Exposure windows use time stamps, counts, and active
seconds. Low confidence can return `abstained`. An abstained analysis has no
score. [MediaPipe Pose output reference](https://ai.google.dev/edge/mediapipe/solutions/vision/pose_landmarker/python#handle_and_display_results)

### Wearables and providers

`wearable: null` supports camera-only analysis and recovery tracking without
a wearable. Optional snapshots distinguish manual, imported, and synthetic
sources, carry a measurement timestamp, and express step counts, activity and
sleep in seconds, heart rate in beats per minute, and a source-defined recovery
indicator. The draft does not provide native smartwatch connectivity.

Coaching, explanations, voice prompts, and chat use capability-based contracts
with language tags, provenance, provider status, errors, and explicit fallback
outcomes. Audio metadata supplies a media type, optional duration in seconds,
and an expiry. A deterministic fallback carries its policy version and a failure
reason and uses text without provider audio. No credentials, SDK calls, or
live provider behavior are required by the draft.

## Team handoff

| Owner | Consumes | Produces and validates independently |
| --- | --- | --- |
| P1 | `AssessmentSession`, frames, movement IDs, coordinates, and optional baseline references | `AnalysisResponse`, `ForecastResponse`, baselines, findings, exposure, and ghost skeleton data. Validate local model outputs with the Pydantic models and movement fixtures. |
| P2 | Profile, pain, injury, consent, analysis/forecast results, and optional wearable snapshots | Safety decisions, screening, coaching, progress/report, provider and voice response shapes. Exercise every safety status, blocked output, and provider fallback with Pydantic and synthetic fixtures. |
| P3 | Profile, screening, safety, alerts, session and landmark contracts | Onboarding, profile and safety input, and camera capture payloads. Use TypeScript types and profile/safety/movement fixtures, including camera-only operation. |
| P4 | Safety, analyses and forecasts, coaching, progress, report, voice, and provider availability contracts | Coaching, explanation and voice request payloads and UI states. Use typed mocks for holds, abstention, fallback, unavailable providers, and missing measurements. |
| P5 | Reviewed requirements and implementation feedback from P1–P4 | Maintains OpenAPI, canonical schemas, generated bindings, common fixtures, validation, and eventual shared routing. Audits changes to auth and cross-module compatibility. |

Propose a change in a PR with the affected operations, compatibility impact,
and representative fixtures. P5 and affected owners must approve wire changes.
Obtain professional review of clinical safety policy. Once approved, update
the canonical file first, regenerate both bindings, update affected fixtures
and the changelog, and run all checks. After 1.0.0, a breaking route, type,
required field, unit, error, or semantic change requires versioning and a
migration plan.

## Validate locally

From the repository root with the Python 3.13 environment from the [README](../README.md)
and Node.js 24, run the following commands. They do not need credentials.
The extra Python dependencies are pinned in [contracts/requirements.txt](requirements.txt)
and kept separate from application runtime requirements.

```sh
python -m pip install -r backend/requirements.txt -r contracts/requirements.txt
python -m pip check
npm --prefix frontend ci
python -m contracts.generate --check --typescript-fixtures
python -m pytest -q contracts/tests
```

Regenerate with `python -m contracts.generate` when the canonical bundle
changes. The checks validate OpenAPI and JSON Schema syntax, fixture payload
coverage for every operation, matching Pydantic acceptance, TypeScript fixture
compatibility, required fields and nullability, enums and numeric edges,
landmark size, safety holds, and the live route inventory. JSON data validation
occurs in the schema and Pydantic checks.

## Decisions before 1.0.0

- Confirm JWT issuer, audience, consent policy and revocation, access to shared
  reports and audio, retention, and cursor scoping with P2 and P5.
- Confirm session creation, batch/rate limits, idempotency, error details,
  live progress ordering, and whether recommendation and coach-recommend paths
  stay separate. Decide whether reports need an explicit generation operation.
- Agree on landmark orientation and mirroring transforms, signed angle
  conventions, confidence calibration, baseline windows, forecast horizon,
  score comparability, and measurement units with P1 and the frontend owners.
- Review safety freshness, mandatory screening inputs, restriction and referral
  policy, when to abstain, and fallback language with P2 and a qualified
  professional. Confirm provider provenance, supported languages, media
  lifetime, and wearable recovery semantics with the affected owners.
