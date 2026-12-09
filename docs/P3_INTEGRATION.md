# RED DEAD Lift — P3 onboarding and assessment

**Catch the flaw before the fall.**

## Run the assessment

- React development server — `cd frontend && npm ci && npm run dev`.
- Standalone preview — open the repository-root `Design_Preview.html` in Chrome or Edge. Begin Assessment takes the full onboarding route, including the local safety gate. Try Demo opens a generated squat in the lab without prompting for a camera.
- Camera setup check — serve the app or standalone preview over localhost or HTTPS, select **Check camera setup**, grant consent, and stand still. This route runs the same MediaPipe video-mode detector and calibration checks, retains no assessment record, sends no landmarks, and cannot enable movement testing. Exit or stop to release the camera.
- Regenerate the single-file preview after P3 changes — from `frontend/`, run `node tests/build-p3-preview.mjs`. It packages the React app, CSS, artwork, and fonts into the HTML. The synthetic walkthrough needs no external asset requests at runtime.

The original frontier scout, mountain pass, red-moon forest, and canyon settlement artwork was generated for RED DEAD Lift. The chapter banners and movement cards reuse the landscapes as optimized WebP backgrounds. The crimson chapter wipe is decorative and leaves controls and safety messaging interactive. The movement cards use separate WebP adaptations of the approved squat, lunge, running, jump landing, and hip hinge illustrations. Alfa Slab One, Barlow Condensed, and Source Sans 3 are bundled with their SIL Open Font License files. Source Sans 3 is used for body copy, forms, and instructions. The chapter headings, camera lab, and dossier share the same desktop and mobile layouts. Reduced-motion preferences disable the opening reveal and chapter transitions.

## Provision MediaPipe locally

The React app defaults to the package-matched MediaPipe 1.3.0 WASM loader and the Lite pose model. To use a local asset host, copy the installed package’s `vision_wasm_internal.js` and `vision_wasm_internal.wasm` from `frontend/node_modules/@mediapipe/tasks-vision/wasm/` and place the [official Lite model](https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_lite/float16/1/pose_landmarker_lite.task) on the same host. Set `VITE_POSE_WASM_URL` to the served WASM directory and `VITE_POSE_MODEL_URL` to the served model file, then restart Vite or rebuild. Use same-origin paths when possible. A separate asset host must allow the app’s origin through CORS and serve .wasm as `application/wasm`. Offline camera use also requires deployment of the local app and provisioned assets. CPU is the default inference delegate. Set `VITE_POSE_DELEGATE=GPU` to try GPU acceleration with CPU fallback. The portable HTML uses the default camera asset URLs.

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

For browser checks, install Playwright in a temporary tool directory and start the React preview. Run `node --test tests/p3-browser.test.mjs` from `frontend/`. Set `P3_PLAYWRIGHT_MODULE` to the installed Playwright module entry if it sits outside the project, `P3_CHROMIUM` for an existing Chromium binary, `P3_TEST_URL` for an alternate preview, and `P3_SCREENSHOTS` for desktop and mobile captures.

Set `P3_POSE_IMAGE` to the [MediaPipe pose test image](https://storage.googleapis.com/mediapipe-assets/pose.jpg) to exercise actual video-mode inference on a canvas-backed camera stream. Optionally set `P3_WASM_DIR` and `P3_POSE_TASK` to use local copies of the SDK WASM assets and model in that browser check. The fixture tests landmark visibility, tracking loss, freeze recovery, and track shutdown. Verification with a physical camera or consented movement recording and live P1/P2/P4/P5 services remains a separate test.

## Verification on this revision

Linux with Node 24, Python 3.13, and Chromium 156. Dependency installation, lint, TypeScript, the production build, generated contract bindings, repository integrity, and Gitleaks passed. The runs passed 14 P3 unit tests, 6 frontend API client tests, 153 backend and contract tests, 50 generated TypeScript fixtures, and 7 browser scenarios.

The browser uses the production app for the desktop and mobile paths. The isolated forecast test uses contract fixtures to check request identity, rejection of synthetic responses, prediction display, and export. The managed Chromium policy blocks direct file navigation, so the standalone walkthrough ran against the exact generated HTML on loopback with all other browser requests blocked. MediaPipe ran on the vendor pose image streamed through a browser canvas. The test verified detected joints, loss of landmarks, and camera shutdown on a frozen stream. No physical camera or consented movement recording was available for this run.

[Desktop screenshots](p3-screenshots/desktop.webp) · [Mobile screenshots](p3-screenshots/mobile.webp)
