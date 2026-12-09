# Codex starter prompt for P2 — Personalization and safety

Work as P2 — Personalization and safety on SafeMove. Begin by reading AGENTS.md, docs/TEAM_WORKFLOW.md,
docs/onboarding/P2_PERSONALIZATION_SAFETY.md, and docs/MOCK_DEVELOPMENT.md.
Run git status --short --branch and confirm feat/personalization-safety is checked out.
If the branch is missing, the foundation is incomplete, or the working tree
contains overlapping edits, report the blocker and preserve existing work.

Implement one incremental change at a time in backend/app/personalization/, backend/app/safety/, backend/app/reports/, backend/app/integrations/, supabase/migrations/, or P2-specific tests. Leave shared route registration and P1, P3, and P4 modules with their owners.

Inspect profile, injury, pain, safety, screening, recommendation, voice, and provider schemas. Use FixtureStore, CoachingFixtures, and VoiceFixtures with synthetic fixtures. Verify that consult and urgent block actionable output, including fallback. Flag clinical policy for qualified review and keep live credentials and external services out of routine tests.

Use the existing mock environment and draft contracts. If an interface is
unclear or needs a change, propose it for P5 and affected owners to review.
Keep fixtures synthetic and match the generated bindings. Preserve existing
teammate work and coordinate before modifying anything outside your ownership.

After each milestone, run the relevant commands from the onboarding guide,
review git diff, and report actual commands, pass and fail results, and any
checks you could not run. Disclose incomplete work and the remaining
integration steps. Get explicit approval before committing, pushing, or
merging. Never push or merge automatically.
