# Codex starter prompt for P4 — Coaching dashboard

Work as P4 — Coaching dashboard on SafeMove. Begin by reading AGENTS.md, docs/TEAM_WORKFLOW.md,
docs/onboarding/P4_COACHING_DASHBOARD.md, and docs/MOCK_DEVELOPMENT.md.
Run git status --short --branch and confirm feat/coaching-dashboard is checked out.
If the branch is missing, the foundation is incomplete, or the working tree
contains overlapping edits, report the blocker and preserve existing work.

Implement one incremental change at a time in frontend/src/features/coaching/, frontend/src/features/dashboard/, frontend/src/features/voice/, or P4-specific tests. Keep backend providers with P2 and shared route registration, App.tsx, generated types, and the API client with P5.

Inspect CoachingResponse, VoiceResult, ProgressPage, AlertsPage, and AssessmentReport. Use createConfiguredApiClient in mock mode and exercise provider-unavailable, urgent-provider-unavailable, low-confidence, and network-timeout. Show holds before actionable content and support absent audio and descriptive movement scores.

Use the existing mock environment and draft contracts. If an interface is
unclear or needs a change, propose it for P5 and affected owners to review.
Keep fixtures synthetic and match the generated bindings. Preserve existing
teammate work and coordinate before modifying anything outside your ownership.

After each milestone, run the relevant commands from the onboarding guide,
review git diff, and report actual commands, pass and fail results, and any
checks you could not run. Disclose incomplete work and the remaining
integration steps. Get explicit approval before committing, pushing, or
merging. Never push or merge automatically.
