# RED DEAD Lift — P3 onboarding and assessment

**Catch the flaw before the fall.**

## Run the assessment

- React development server. Run `cd frontend && npm ci && npm run dev` and open `/assessment`.
- Camera setup check — serve the app or standalone preview over localhost or HTTPS, select **Check camera setup**, grant consent, and stand still. This route runs the same MediaPipe video-mode detector and calibration checks, retains no assessment record, sends no landmarks, and cannot enable movement testing. Exit or stop to release the camera.

The original frontier scout, mountain pass, red-moon forest, and canyon settlement artwork was generated for RED DEAD Lift. The chapter banners and movement cards reuse the landscapes as optimized WebP backgrounds. The crimson chapter wipe is decorative and leaves controls and safety messaging interactive. The movement cards use separate WebP adaptations of the approved squat, lunge, running, jump landing, and hip hinge illustrations. Alfa Slab One, Barlow Condensed, and Source Sans 3 are bundled with their SIL Open Font License files. Source Sans 3 is used for body copy, forms, and instructions. The chapter headings, camera lab, and dossier share the same desktop and mobile layouts. Reduced-motion preferences disable the opening reveal and chapter transitions.

## Provision MediaPipe locally


## Integration

- **P5 authentication** — pass the authenticated shell’s `getToken` provider to `RedDeadLiftApp`. The current standalone app entry uses no token. Live exercise needs an authenticated, real-mode decision and a matching P2 session for the selected movement. If the API is unavailable, P3 can offer the synthetic squat after local screening. The camera setup check has its own explicit local consent and provides no exercise authorization.
- **P2 screening** — P3 calls `putProfile`, `checkSafety`, and `generateScreening` through the shared client. P3 blocks locally for disclosed symptoms, injury history or active restrictions before any testing. It retains intake in React state and aborts pending screening when an edit invalidates it. Only P2 owns persistent health records and clinical safety rules.
- **P1 movement** — P3 sends an `AnalyzeRequest` once for the bounded, accepted live capture. The landmark coordinates use the original image frame, normalized MediaPipe x/y/z, browser frame time in UTC, and the selected camera view. Joint visibility is MediaPipe’s estimate. P1’s frame indices address the submitted frame array. P3 displays measured results, abstentions, available baseline data, and contract-provided counterfactual suggestions with their confidence. The current contract has no live findings stream. P3 shows local feedback during capture. After a measured real result, the dossier can request a one-second forecast through the planned `predictMovement` operation. The request references the existing session and analysis IDs without resending landmarks. When P1 returns a matching real response, the dossier shows predicted angles and confidence by offset from the last observed frame, plus any deterioration explanation. Abstentions and unavailable responses are shown explicitly. Navigating away aborts the request.
- **P4 handoff** — `safemove:voice-cue` carries `cueId`, `text`, and `priority`. `safemove:voice-stop` signals cancellation. A measured real result enables `safemove:assessment-complete` with `assessment_id`, `session_id`, and `movement`. The receiver remains P4’s responsibility.

## Capture and evidence limits

The calibration guide estimates lighting, alignment, and body size from the image plane. Metrics require 1.2 seconds of usable frames before tracking locks. The selected side stays fixed after lock and the local squat phase state resets on tracking loss or pause. After calibration, **Start Capture** opens a separate assessment window of up to 19 seconds. The overlay smooths visible landmarks for display. Evidence and API requests retain the original accepted coordinates. The local knee estimate uses aspect-corrected 2D landmarks with time-aware angle smoothing. The repetition estimate requires a standing start and duration checks through descent, bottom, and ascent. Front-view squat, lunge, and unloaded hip hinge preserve landmarks without local repetition or knee estimates. Running and jump landing remain protocol previews.

Desktop replay stays visible while the reader scrolls the evidence, and both layouts support single-frame steps in addition to timestamp links and scrubbing. JSON export includes the forecast response when available. The dossier requires at least twelve retained frames spanning one second and at least 65% accepted observations. It links evidence to retained frame timestamps and reports when a finding’s frame is unavailable. Raw video is never recorded or uploaded. Landmark exports may contain personal movement information, so users choose when to save the JSON record. The capture-quality percentage describes usable observations. Screening and projected angles cannot establish a diagnosis or return-to-sport clearance.

## P3 verification commands

From `frontend/` run `npm run lint`, `npm exec -- tsc -b`, `npm run test:api`, `node --test tests/p3-assessment.test.ts`, and `npm run build`. Run `python -m contracts.generate --check --typescript-fixtures`, `python -m pytest -q backend/tests contracts/tests`, and `python .github/scripts/check_repository.py` from the repository root.
