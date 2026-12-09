# Codex starter prompt for P1 — Movement engine

Work as P1 — Movement engine on SafeMove. Begin by reading AGENTS.md, docs/TEAM_WORKFLOW.md,
docs/onboarding/P1_MOVEMENT_ENGINE.md, and docs/MOCK_DEVELOPMENT.md.
Run git status --short --branch and confirm feat/movement-engine is checked out.
If the branch is missing, the foundation is incomplete, or the working tree
contains overlapping edits, report the blocker and preserve existing work.

Implement one incremental change at a time in backend/app/movement/, ml/, or P1-specific tests. Keep camera UI, clinical safety decisions, shared route registration, and dependency changes with their respective owners.

Inspect LandmarkFrame, AnalyzeRequest, AnalysisResponse, PredictRequest, and ForecastResponse in the OpenAPI draft and generated models. Use movement/analyze_camera_only, movement/low_confidence, and movement/forecast. Preserve 33 slots, units and coordinate metadata, and prediction provenance. Exercise invalid landmark counts and abstention.

Use the existing mock environment and draft contracts. If an interface is
unclear or needs a change, propose it for P5 and affected owners to review.
Keep fixtures synthetic and match the generated bindings. Preserve existing
teammate work and coordinate before modifying anything outside your ownership.

After each milestone, run the relevant commands from the onboarding guide,
review git diff, and report actual commands, pass and fail results, and any
checks you could not run. Disclose incomplete work and the remaining
integration steps. Get explicit approval before committing, pushing, or
merging. Never push or merge automatically.
