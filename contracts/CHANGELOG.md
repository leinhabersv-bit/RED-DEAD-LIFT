# API contract changelog

## 1.0.0-draft.1

- Proposed OpenAPI 3.1 operations for profile, safety, assessment, movement,
  coaching, progress, reports, voice, and provider status. The existing
  `GET /`, `GET /health`, and `GET /api/info` payloads are preserved.
- Added Draft 2020-12 wire schemas, generated Pydantic and TypeScript bindings,
  and synthetic fixtures with validation across the three CI platforms.
- Added closed safety-hold variants for screening and coaching, explicit
  abstention for analysis and forecasts, and nullable wearable input for
  camera-only operation.

This draft is for team review. Record approved revisions here before
publishing 1.0.0.
