# P3 — RED DEAD Lift Frontend Onboarding & Assessment

**Tagline:** *Catch the flaw before the fall.*

## Delivered Artifacts
- **Standalone Preview:** `Design_Preview.html` (self-contained 5-chapter experience with synthetic squat playback, optional MediaPipe live tracking over localhost/HTTPS, safety gating, landmark replay, and JSON export).
- **React P3 Modules:**
  - `frontend/src/features/onboarding/OnboardingFlow.tsx` — 3-step intake with persistent state on back-navigation, interactive anatomical body map, discomfort slider, and privacy consent.
  - `frontend/src/features/assessment/SafetyAndMovements.tsx` — Safety gate display (`eligible` / `caution` / `consult` / `urgent`), non-bypassable blocking, 5 movement cards (`squat`, `lunge`, `deadlift`, `running`, `jump`), and camera view selector.
  - `frontend/src/features/assessment/CameraLab.tsx` — 1.2s continuous calibration gate, joint visibility indicators, MediaPipe `PoseLandmarker` live overlay, synthetic squat demo, rep/phase/knee-angle telemetry, discomfort-stop override, and throttled P4 voice events.
  - `frontend/src/features/assessment/EvidenceReport.tsx` — Landmark-only replay, frame scrubbing, interactive joint-angle timeline, timestamp-linked findings, JSON export, and P4 handoff (`safemove:assessment-complete`).
  - `frontend/src/features/assessment/p3Api.ts`, `p3Logic.ts`, `p3Types.ts`, `pose.ts`, `p3.css`, `RedDeadLiftApp.tsx`.
  - `frontend/tests/p3-assessment.test.ts` — 6 unit tests covering validation, safety precedence, framing, 1.2s calibration, geometry, and replay buffering.

## Integration Boundaries
- **P1 (Movement Engine):** Consumes `AnalyzeRequest` / `AnalysisResponse` via `p3Api.ts` (`analyzeMovement`).
- **P2 (Personalization & Safety):** Consumes `SafetyDecision` & `ScreeningResponse` via `putProfile`, `checkSafety`, `generateScreening`, with conservative local synthetic fallback when offline.
- **P4 (Coaching & Voice):** Emits `safemove:voice-cue`, `safemove:voice-stop`, and `safemove:assessment-complete` CustomEvents.
- **P5 (Infrastructure):** Preserves `frontend/src/services/` and `frontend/src/types/contracts.ts`.

## Verification Summary
- `npm run lint` (`oxlint`): passed (0 errors).
- `npm exec -- tsc -b`: passed (0 errors).
- `npm run test:api`: 6/6 passed.
- `node --test tests/p3-assessment.test.ts`: 6/6 passed.
- `npm run build`: passed (`dist/` generated).
- `python .github/scripts/check_repository.py`: passed.
- **Pending in live environment:** Live webcam MediaPipe inference and interactive browser screenshot review (Chrome DevTools remote debugging `DevToolsActivePort` unavailable in sandbox).

## Safety and evidence hardening — follow-up

- React `RedDeadLiftApp` accepts an optional `getToken` callback from P5's authenticated shell. Until P5 supplies it and P2 returns a real, permitted screening session, React permits synthetic squat playback only. Mock/offline decisions do not authorize live exercise. Real requests and captured landmarks use `data_mode: real`; no raw video is uploaded. Local blocking decisions take precedence. Persistent injury/pain records and professional safety review remain P2 responsibilities.
- The standalone HTML is a local prototype: quick demo cannot open the camera, and volunteer live capture requires explicit local intake and consent. It is not an authoritative clinical screening or backend session and cannot hand off to P4.
- Editing intake invalidates prior decisions and evidence. Assessment IDs remain attached to completed records; capture quality is accepted/observed inference frames, not clinical accuracy. Tracking side is locked during React capture. Missing replay evidence is reported instead of silently showing another timestamp.
- Regression coverage added for consent, restrictions, capture quality and locked-side tracking. Hosted CI, full browser QA, live camera behavior, P5 authentication and P1/P2/P4 live integration still require verification. Earlier verification above refers to the initial implementation only.
