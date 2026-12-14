# Frontier frontend and FastAPI coverage

Reviewed 2026-12-14 with P1 b64aac8, Frontier 6107f7a and P2 8cb4a8e. The deployment entry point is `api.index:app`. Personalization routes are available when Supabase access is configured. The account status endpoint reports configuration only. It cannot confirm database migrations, grants or provider readiness.

## Route inventory

| Routes under /api | Website behavior | Boundary |
| --- | --- | --- |
| GET info, account/status | Home exercise catalog and account availability | A missing account configuration still allows the public camera assessment. |
| POST replay/squat | Unloaded side squat, five phase buttons per completed cycle and printable timestamps | Stateless P1 squat kernel, same six joints as public replay. Returns an explicit reason when phases are withheld. Never writes trusted evidence. |
| POST replay/measure, replay/review | Camera analysis and replay quality | Six lower-body joints go to the server. A failed measurement keeps the capture for retry. Video remains local. |
| GET, POST and PATCH profile | Account editor and onboarding | Saved profile values prefill the form. Saving updates the onboarding draft and clears previous camera consent. Profile edits preserve saved fitness goals. |
| GET and POST injury-history, PATCH injury-history/{id} | Account history and optional onboarding save | Existing injuries can be updated for recovery and professional clearance. A change invalidates the displayed account decision. |
| GET and POST pain | Symptom check-in, history, optional onboarding save | Detailed writes require an explicit choice. Check saved history after an uncertain write. A camera discomfort stop sends a safety check without inventing symptom values. |
| POST safety/check, screening/generate | Local stop first, signed-in screening and exercise selection | A second decision can narrow permission. Locked exercises show the reason sent by the server. |
| GET progress, GET alerts, GET pain/trends | Progress, symptoms, alerts, chart and comparison | Refresh compares standalone alert and trend reads with the progress snapshot. Verified holds propagate to coaching, audio and comparison. A user-selected comparison supplies movement and two session IDs. Missing measurements remain gaps. |
| POST progress, alerts/{id}/acknowledge | Self-reported practice and alert acknowledgement | Acknowledging an alert does not clear a safety hold. Practice is separate from measured performance. |
| GET report/{id}/pdf | Saved session reports | Uses the server report ID. GET report/{id} is deprecated and expects a session ID. A temporary capture cannot supply either one. |
| POST coach/session, coach/recommend | Account check and replay coaching | The recommendation response includes explanations. The UI uses practice_name, observation, focus and reason. A restricted decision, different movement, unknown source or mock response cannot supply practice cards. |
| POST voice/speak, voice/chat | Opt-in audio, text and chat | Follow-ups send conversation_id. Browser speech and provider audio have distinct availability. Live provider execution requires configured credentials. |
| POST coach/explain, recommendations | Separate explanation and practice controls | Signed-in only and subject to the current safety decision and verified evidence. |
| POST assessment/complete, plan/generate | **Missing trusted capture producer** | No end-to-end save or plan from current camera replay. See below. |

The FastAPI root and /health are operational endpoints. The website serves its own homepage at /. The planned movement/analyze, movement/predict and integrations/status paths in the shared draft client are absent from this FastAPI app. They cannot substitute for actual server measurements.

## P1 and P2 boundaries

- The live side squat uses the five time anchors from the P1 kernel. The bottom anchor marks entry into the bottom phase. The smallest knee angle can occur later. A tracked frame percentage measures visibility only.
- Running, lunge, unloaded hinge and jump expose projected angles or image-space metrics with low/high replay links. P1’s corresponding offline analyzers require synthetic side-view protocols. The camera does not issue stride, landing force or back-position scores.
- BIO-TWIN, BIO-MEMORY, ASYM-X, CHAIN-X, CROSS-MOTION, FATIGUE-SENSE, PRECOG, SAMIE, RISK-MAP, EXPLAIN-X, WHAT-IF and REPAIR remain offline. The private objects have no live observation source or authorized read contract. See [P1 intelligence handoff](P1_P2_P4_INTELLIGENCE_HANDOFF.md).
- P2 R4 adds SQL and Python for consent, issue, stop, cancellation, revocation and publication. Its authority explicitly requires synthetic mode and fixture provenance. The proposed router stays unmounted for real cameras. Applying migrations alone cannot change that. See [P2 handoff](P2_ASSESSMENT_AUTHORITY_HANDOFF.md).

## Outstanding integration dependencies

- The [trusted squat handoff](P2_TRUSTED_SQUAT_HANDOFF.md) needs a server-issued session and safety decision bound to the authenticated owner and consent, plus an immutable analysis written by a trusted capture service. Neither screening/generate nor replay/measure returns that combination. Never convert a browser replay ID, pose confidence or camera quality into a trusted assessment reference or score.
- Until that producer exists, signed-in replay must show insufficient evidence when reported. The account can still display existing saved reports. A missing plan or assessment-specific recommendation is expected without authorized evidence. Trusted evidence currently covers squat only.
- Production sign-in requires the frontend publishable settings, matching backend Supabase settings, ordered migrations and the relevant server-only writer permissions. Confirm them in a disposable account before collecting live records. No production account writes were used in this review.

## Verification

Run `npm ci`, `npm run lint`, `npm run test:api` and `npm run build` in frontend. From the root run `python -m pytest -q backend/tests contracts/tests` and `python -m contracts.generate --check --typescript-fixtures`. For local integration point VITE_API_PROXY_TARGET at the port serving api.index:app.

1. At phone and laptop widths, check the urgent stop and camera setup. Screen again, choose each movement and allow camera access. Interrupt the first measurement request. Retry and compare the downloaded record with the successful response.
2. Sign in with an isolated account. Save a profile, reopen the editor and verify the fields. Update an injury, recheck safety, record a symptom, verify saved history and acknowledge an alert. Confirm that status is refreshed.
3. With multiple recorded sessions, select two from the same movement and verify the comparison, limitations and any current alerts. Check that older reports remain accessible. Switch accounts and verify that previous records disappear.
4. Repeat on physical devices before treating browser emulation as hardware validation. The local review used Chromium, virtual camera input, an isolated test identity and FastAPI with in-memory data.
