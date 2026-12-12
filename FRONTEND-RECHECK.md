# Frontier frontend recheck — round 3

This patch builds on Frontier Overhaul. The backend, API routes/contracts, database migrations, provider adapters and deployment settings are unchanged. No dependencies were added. Original Western illustrations and typography are retained.

## Changes
- Camera: synchronize review eligibility and final retained counts on stop; reset stale calibration, joint states, and preview readings; add a permission timeout; discard evidence if capture authorization disappears; disable pausing during recording to avoid concatenating interrupted movement; label a new capture as discarding existing eligible evidence.
- Interface: Western canyon idle artwork, explicit camera states, pause notice, readable mobile telemetry, 44px camera controls, focus contrast, and small-screen replay layout. Idle knee angle is unavailable rather than zero. The home page describes unloaded hinge setup and supported measurements.
- Navigation: reset route error boundaries when navigating, remount assessment on movement query changes, prevent stale review when starting another capture, choose an actually permitted default movement, and avoid overwriting edited onboarding answers from a late profile response.
- Safety: discomfort stop discards capture, revokes consent, returns to safety screening, and asks the existing safety endpoint for a hold with unknown symptom details. It deliberately does not create a pain record with an invented intensity, onset, duration, or red-flag answers. Unknown clearance now blocks local screening. There is no new pain record until actual symptom details can be collected through a separate compatible workflow.
- Evidence: reject malformed server measurement arrays, timestamps and out-of-range/non-numeric values; ignore non-finite motion values and disable empty replay controls.

## Checks and limitations
- 31/31 focused assessment/coaching tests passed (including two new regression tests).
- Full frontend test invocation: 38 passed, five dependency-blocked failures (Vite/Supabase packages missing).
- TypeScript transpilation/syntax: 29 source/test files; zero syntax errors. CSS parsing: five files. Not a full type check or production build.
- Static Chromium layout: rendered actual camera JSX with stubbed hook state for idle/active at 1440, 390, 320 px. No document overflow, controls within viewport and at least 44px tall. This does not execute React events, live video or MediaPipe. Minor copy/layout refinements followed the static check.
- No live deployment, real camera, authenticated Supabase, provider, or end-to-end verification. The original planned persistence architecture remains unchanged. ZIP snapshot has no git metadata; no commit, push, or deployment performed.
