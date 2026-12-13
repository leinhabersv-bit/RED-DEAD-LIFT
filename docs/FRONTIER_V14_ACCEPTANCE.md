# Frontier V14 acceptance and demo checklist

V14 is a frontend-only integration candidate. It does not introduce a trusted analysis producer, persistent account session, clinical prediction, exercise prescription or new provider endpoint. The branch is excluded from automatic Vercel deployment; release requires explicit approval.

## Reproducible guest workflow

1. Open the homepage, navigate to the illustrated case and step through baseline, movement change and follow-up. Confirm the persistent synthetic disclosure, measured-consistency calculation, symptom hold, and missing-tracking scenario. No account or API call is needed.
2. Open real safety screening. Confirm that a hold or unknown information cannot authorize a camera movement. Review privacy/consent. With no symptoms and appropriate screening permission, select side-view unloaded squat.
3. Check camera calibration, complete a comfortable capture, and finish. An interrupted measurement request must retain the capture for retry. Verify the replay and linked observation timestamps. Unsupported findings stay unavailable.
4. Confirm the post-capture symptom check is required before guidance, local comparison or practice logging. A positive or uncertain symptom response must discard the capture and baseline, withhold guidance, and return to safety. Never provoke discomfort to test this; use synthetic cases for holds.
5. If symptom-free and permitted, opt in to retaining the minimal baseline snapshots, then repeat fresh screening and capture under the same setup. The same-side overlay shows only recorded shared phase anchors. Missing landmarks, incompatible orientation or geometry disagreement suppress the comparison. Delete the baseline and verify it is removed.
6. Download the aggregate printable HTML report, print to PDF if desired, and verify it matches measured values and does not contain raw landmarks, free-text health history or account IDs. The separate JSON export contains landmark frames and is sensitive; do not share it without consent.
7. Enable spoken guidance only explicitly. Try the captured-evidence readout; if a local voice is unavailable, text must remain available. Account/provider audio is not represented as a device readout.
8. Verify service readiness labels against the actual configuration. API health is not equivalent to successful database writes or provider execution.

## Physical device and validation checks (not yet certified)

- Test at 360, 390, 430, 768 and desktop widths, touch and keyboard navigation, reduced motion, landscape orientation and camera permission denial. Record browser/device versions.
- Run on a physical Android and iOS phone and laptop. Capture only comfortable unloaded movements, with informed consent. Measure time to camera readiness, capture acceptance rate, server response duration and retry behavior.
- For preliminary measurement evaluation, compare projected 2D knee angles against independently annotated frames from the same view; report sample counts, mean absolute error and repeatability separately. Do not claim clinical validation, injury prediction accuracy or return-to-sport clearance.
- Use isolated test identities and synthetic data for account/provider acceptance. Verify owner isolation, migrations, safety expiry/revocation, report persistence, coaching provenance and missing-evidence abstention after P1/P2/P5 integration.

## Dependencies

- P1: verified owner-bound analysis and finding IDs, validated motion and forecasting outputs, evidence/quality metadata.
- P2: server-issued safety/session lifecycle, completion receipts, approved corrective practice and plan generation.
- P5: isolated staging and production configuration, Supabase, Adaption AI, ElevenLabs and integration tests.
- P3/P4: consume only the agreed verified contracts after integration. Local snapshots and synthetic examples cannot authorize account writes.

Automated frontend tests exercise malformed repetition boundaries, missing tracking, exact frame matching, phase geometry, aggregate export and synthetic case safety. Unit tests are not substitutes for the physical-device and authenticated checks above.

## V14 trusted handoff integration surfaces

The evidence explorer uses independent server metric traces and preserves missing intervals. The adaptive practice UI uses the existing `POST /api/plan/generate` contract. The trusted assessment panel accepts a future server-produced `CompletedAssessment.trustedReference`, verifies the P2 completion receipt against the supplied IDs and real movement, and supports idempotent completion retry. Only a confirmed measured receipt with no current hold can feed the reference into coaching, voice, and plan requests. The prediction panel calls the shared draft `/api/movement/predict` only after a trusted measured receipt. That endpoint is not registered in the current backend; a missing endpoint produces an unavailable state. Public replay never assigns a trustedReference. This code is a consumer-side integration surface, not a substitute for the P1/P2 producer or an operational prediction model.

The CI frontend job now also launches the built website in headless Chrome against an isolated, read-only fixture server. The smoke test checks the actual homepage and case route, five screen widths, case interactions and absence of camera access or POST requests in the synthetic case. It is not a physical camera or authenticated integration test.
