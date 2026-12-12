# Red Dead Lift — Frontier frontend refresh

This patch continues from `RED-DEAD-LIFT-frontend-fixes.zip`. It keeps the existing React application, safety workflow, camera geometry, API contracts, backend, provider integrations and deployment configuration. The visual direction uses the project's original Western illustrations and bundled typefaces, with a shared crimson, charcoal and parchment design system. No official game assets or new external dependencies were added.

## Changes
- Reworked home hero, navigation, movement cards, guide modal, footer and favicon.
- Unified assessment overview, chapter navigation, onboarding, safety, camera/replay surfaces, coaching and progress styling. Added small-screen layouts, keyboard focus, reduced-motion support and consistent action states.
- Preserved full movement illustrations with appropriate aspect ratios instead of cropping exercise poses.
- Added route scroll reset and React error recovery screen; restored modal focus and made framing acknowledgement control the modal's assessment action.
- Added request cleanup on assessment unmount, account error handling, stale coaching response guards, voice error feedback and accurate unavailable progress messaging.

## Verification and limitations
- Node 22 with `--experimental-strip-types`: assessment and coaching suites 29/29 passed; combined with API client suite 34 passed, 1 blocked by unavailable Vite package.
- Parsed all 24 TypeScript/TSX source files and all 5 CSS files without syntax errors. Parsing is not a full TypeScript typecheck.
- Static Chromium home layout smoke checks at 1440, 390 and 320 px: no horizontal overflow or broken image resources. This is a rendered markup/CSS check, not a running React integration test.
- Compared 121 protected backend, API, contract, Supabase, ML and deployment files against both input ZIPs: byte-identical.
- `npm ci --offline` blocked: Vite 8.4.2 is not cached. Full build, lint, live authentication, camera permissions, provider calls and end-to-end assessment are not verified. Repository integrity script needs a Git checkout, which the input ZIP does not contain.

## Run in your existing development environment
Use the project's documented Node 24 environment. From `frontend/`, run `npm ci`, `npm run lint`, `npm run test:api`, `npm run build`, and `npm run dev` with your existing backend and environment configuration. The patch does not include credentials or change production service URLs. Review changes with the respective frontend owners before merging; no changes were committed, pushed or deployed.
