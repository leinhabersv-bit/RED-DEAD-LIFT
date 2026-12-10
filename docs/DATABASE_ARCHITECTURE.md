# SafeMove database architecture

**Milestone 7C · P5 review proposal for P2 · Draft API `1.0.0-draft.1`**

This design is grounded in the [contract schemas](../contracts/schemas/models.yaml),
[API inventory](../contracts/API_CONTRACTS.md), and
[authentication handoff](AUTHENTICATION.md). It adds no schema files or application
behavior. The [migration plan](DATABASE_MIGRATION_PLAN.md) contains proposed SQL.
The [security matrix](DATABASE_SECURITY_MATRIX.md) defines the access boundary.

## Repository baseline and ownership

The working tree started clean on `feat/infrastructure` at `fbec065`.
That branch and the published P2 branch at `8352053` each have only a
placeholder under `supabase/migrations/`. The GitHub comparison showed
P2 was 11 commits behind infrastructure and had zero unique commits. No
published migration or personalization work overlapped this proposal. P2 must
confirm unpublished work before assigning migration timestamps.
[Read-only branch comparison](https://github.com/leinhabersv-bit/RED-DEAD-LIFT/compare/feat/infrastructure...feat/personalization-safety)

P2 owns implementation of migrations, persistence and authorization tests, and
personalization and safety policy. P5 owns this shared design, API coordination,
and the integration gate. P1 reviews movement persistence and provenance. P3 and
P4 review capture, progress, alert, and report semantics.

## Entity relationships

```mermaid
erDiagram
    AUTH_USERS ||--o| PROFILES : identity
    PROFILES ||--o{ PROFILE_SPORTS : trains
    PROFILES ||--o{ CONSENT_EVENTS : records
    PROFILES ||--o{ INJURIES : owns
    PROFILES ||--o{ PAIN_ASSESSMENTS : owns
    PROFILES ||--o{ WEARABLE_SUMMARIES : owns
    PROFILES ||--o{ SAFETY_DECISIONS : owns
    SAFETY_DECISIONS ||--o{ ASSESSMENT_SESSIONS : admits
    ASSESSMENT_SESSIONS o|--o{ SAFETY_DECISIONS : may_scope
    SAFETY_DECISIONS ||--o| SAFETY_ALERTS : emits
    ASSESSMENT_SESSIONS ||--o{ MOVEMENT_ANALYSES : records
    SAFETY_DECISIONS ||--o{ MOVEMENT_ANALYSES : historical_context
    PAIN_ASSESSMENTS o|--o{ MOVEMENT_ANALYSES : optional_input
    WEARABLE_SUMMARIES o|--o{ MOVEMENT_ANALYSES : optional_input
    MOVEMENT_BASELINES o|--o{ MOVEMENT_ANALYSES : comparison_reference
    MOVEMENT_ANALYSES ||--o{ MOVEMENT_FINDINGS : explains
    MOVEMENT_ANALYSES ||--o{ MOVEMENT_FORECASTS : predicts
    MOVEMENT_ANALYSES ||--o{ MOVEMENT_EXPOSURES : summarizes
    MOVEMENT_BASELINES ||--o{ BASELINE_SOURCES : cites
    ASSESSMENT_SESSIONS ||--o{ BASELINE_SOURCES : contributes
    ASSESSMENT_SESSIONS ||--o{ COACHING_SETS : contextualizes
    SAFETY_DECISIONS ||--o{ COACHING_SETS : governs
    COACHING_SETS ||--o{ RECOMMENDATIONS : contains
    MOVEMENT_ANALYSES ||--o{ REASSESSMENTS : prior_analysis
    MOVEMENT_ANALYSES ||--o{ REASSESSMENTS : current_analysis
    MOVEMENT_ANALYSES ||--o{ REPORTS : supports
    SAFETY_DECISIONS ||--o{ REPORTS : describes
```

All personal rows ultimately belong to one profile. The diagram omits repeated
root ownership edges. `auth.users` is Supabase-managed and remains the identity
source. In application flows, derive ownership from the verified access JWT
through `auth.uid()` or the backend verified principal. No request field grants
ownership. Child foreign keys carry `user_id` alongside the target ID. Include
movement or session in a foreign key where scope depends on them. PostgreSQL
enforces these relationships even when a privileged operation bypasses RLS.
[PostgreSQL constraints](https://www.postgresql.org/docs/current/ddl-constraints.html)

## Table dictionary and wire mapping

The 19 proposed tables live in an initially unexposed `safemove` schema. In
the table, a question mark means nullable. Every row has a required UUID
`user_id` rooted in `profiles.user_id` except the profile itself, which
references `auth.users.id`. This is a persistence field for owned records
unless the wire schema explicitly exposes it. Treat all other fields as
required unless indicated. The proposed SQL specifies all keys and checks.

| Table | Stored fields and contract mapping |
| --- | --- |
| `profiles` | `user_id` PK maps to `UserProfile.user_id`, `updated_at` to its timestamp. `classification`, `experience_months?`, `sessions_per_week?` map to `TrainingProfile`. `language`, `preferred_movements`, `wearable_availability?` map to `AssessmentPreferences`. `data_mode` maps to `ProfileRequest`. Internal `retention_days?` and `deletion_requested_at?` are privacy controls awaiting approval. |
| `profile_sports` | `sport` maps to `TrainingProfile.sports[]`. `position` preserves list order. Composite PK by owner and sport and unique by owner and position. The proposed 120-character cap protects the indexed key and needs contract review. |
| `consent_events` | Internal `id` PK and ordered `event_no`. `status`, `policy_version`, `recorded_at` map to `Consent`. Profile responses project the latest committed event by event number. Append withdrawal as an event. |
| `injuries` | `id`, `recorded_at` map to `InjuryRecord`. `region`, `side`, `detail?` map to `BodyLocation`. `injury_type`, `recovery_status`, `occurred_at?`, `data_mode` map to `InjuryRequest`. |
| `pain_assessments` | `id`, `recorded_at` map to `PainRecord`. `region`, `side`, `detail?` map to `BodyLocation`. `intensity`, `duration_hours?`, `trend`, `persistent?`, `measured_at`, `data_mode` map to `PainRequest`. |
| `wearable_summaries` | Internal `id` PK. `source_kind` and `source_name?` map to `WearableSnapshot.source`. `measured_at`, `data_mode`, `steps?`, `activity_seconds?`, `heart_rate_bpm?`, `resting_heart_rate_bpm?`, `sleep_seconds?`, `recovery_indicator?` map directly. Optional same-owner link from an analysis. |
| `safety_decisions` | `id`, `session_id?`, `status`, `assessed_at`, `permitted_movements`, `restricted_movements`, `restrictions`, `reasons`, `referral?`, `critical_information_complete`, `data_mode` map to `SafetyDecision`. `alert` projects from `safety_alerts`. The inputs `requested_movements`, inline pain, and `injury_ids` are validated for ownership and processed without copying request payloads into the row. |
| `assessment_sessions` | `id`, `movement`, `status`, `created_at`, `data_mode` map directly to `AssessmentSession`. Internal `entry_safety_id` links the admitting decision. Internal `started_at?` and `ended_at?` track lifecycle. |
| `movement_analyses` | `id` maps to `analysis_id`. `session_id`, `movement`, `analyzed_at`, `data_mode`, `outcome`, `confidence?`, `repetitions?`, `phases`, `angles` map directly. `score_*?` and `stability_*?` store the value, confidence, and origin of each `ScoreMeasurement`. `baseline_id?`, `wearable_id?`, and `pain_id?` link same-owner evidence. Internal `safety_id` anchors the historical safety decision for progress. `reason?` and `retry_hint?` cover the abstention branch. Findings and exposure project from child rows. Cross-movement and ghost output are transient in this draft. Suggestions remain transient unless P1 and P2 approve a retention need. |
| `movement_findings` | `id`, `category`, `observation`, `explanation`, `frame_indices`, `confidence?`, `origin` map to `MovementFinding`. Internal `analysis_id` identifies the source. Persist observed or estimated findings here. Prediction evidence lives with its forecast. |
| `movement_forecasts` | `id` maps to `prediction_id`, `analysis_id` maps to `PredictRequest.analysis_id`. `session_id` and `movement` come from that parent. `generated_at`, `outcome`, `horizon_ms`, `points`, `deterioration?`, `confidence?`, `reason?`, `data_mode` map to the forecast union. Validated points and deterioration are bounded forecast value objects. |
| `movement_baselines` | `id`, `movement`, `measured_at`, and `angles` map directly. `score_*?` maps to `MovementBaseline.score`. The source session list projects through `baseline_sources`. Internal `data_mode` keeps fixture provenance. |
| `baseline_sources` | `baseline_id`, `session_id` link `MovementBaseline.source_session_ids`. `movement` scopes both endpoints to the same movement. Internal `position` gives a stable round trip of the wire list. |
| `movement_exposures` | `movement`, `window_start`, `window_end`, `repetition_count?`, `active_seconds?`, `origin` map to `MovementExposure`. Internal `analysis_id` binds it to same-owner analysis evidence. Composite PK uses analysis, movement, and window. |
| `coaching_sets` | Internal `id` is also `TrainingPlan.id` when a plan exists. `session_id` and `safety_id` map to `RecommendationRequest` references. `goal?`, `sport?`, `reassessment_at?` map to plan fields. `provenance` and `data_mode` map to `CoachingAvailable`. `goal` presence distinguishes a plan from a recommendation-only result. Hold and fallback responses stay transient. |
| `recommendations` | `id`, `movement?`, `title`, `explanation`, `sport?`, `steps`, `restrictions` map to `Recommendation`. Internal `set_id`, `list_position?`, and `plan_position?` allow one item in the recommendation list, plan activities, or both. |
| `reassessments` | Internal `id`, `prior_analysis_id`, `current_analysis_id` tie the comparison to exact source revisions. `movement`, `measured_at` map directly. Prior and current session IDs and scores project from the two analyses. Derive `score_point_change` and `percent_change` in the serializer under the agreed scoring rules. |
| `safety_alerts` | `id`, `created_at`, `severity`, `message`, `action`, `data_mode` map to `SafetyAlert`. Internal unique `decision_id` links the alert to `SafetyDecision.alert`. Its optional `session_id` comes from that decision. |
| `reports` | `id`, `session_id`, `movement`, `generated_at`, `summary`, `provenance`, `limitations`, `data_mode` map to `AssessmentReport`. Internal `analysis_id` and `safety_id` anchor the findings and safety snapshot. Internal `pdf_object_key?` and `pdf_media_type?` support `ReportPdf`. URLs and their expiration are minted per approved request. |

`ProgressPage` and `RecoveryEntry` are owner-scoped projections. Progress
orders by `(analyzed_at, id)` and joins the stored historical safety decision
and an applicable reassessment. The proposed optional recovery projection uses
the analysis ID as `RecoveryEntry.id`, its timestamp as `observed_at`, its
explicit pain and wearable references, and restrictions from its historical
safety decision. Confirm this identity and selection rule with P2. A current
action always requires a fresh safety check. `AdaptiveScreening.steps`, voice, integration status,
provider fallbacks, and request errors remain transient. Durable screening IDs
and steps are deferred until replay and traceability requirements are agreed.
| Draft routes | Proposed persistence and projection |
| --- | --- |
| `/api/profile`, `/api/injury-history`, `/api/pain` | Profile also uses ordered sports and consent history. Injury and pain operations use their respective owner-scoped histories. |
| `/api/safety/check`, `/api/screening/generate`, `/api/alerts` | Persist decisions and alerts together. Screening uses the admitting decision and emits committed sessions and transient instructions. |
| `/api/movement/analyze`, `/api/movement/predict` | Analysis reads optional baseline and wearable values and writes findings and exposure. Forecasts reference the exact analysis. |
| `/api/recommendations`, `/api/coach/recommend`, `/api/coach/explain` | Use current trusted safety and scoped analysis. Store only authorized coaching sets and items. Explanation, hold, and fallback results stay transient. |
| `/api/progress`, `/api/report/{id}` | Progress projects measurements and reassessments. Reports read scoped metadata, immutable evidence, and optionally broker a private PDF. |
| `/api/voice/speak`, `/api/voice/chat`, `/api/integrations/status`, public root/health/info | Use transient outputs and configuration. Keep provider secrets, voice transcripts, and audio out of these tables. |

## Lifecycle, transactions, and retention

- **Profile and consent.** Upsert profile and ordered sports and append the
  consent event under a profile-row lock, in one transaction. Consent withdrawal
  gates future capture and scoring even if existing results remain subject to
  a separate retention decision.
- **Assessment.** Proposed states are `created → in_progress → completed` or
  `created/in_progress → cancelled`. Completed and cancelled states are
  terminal. Only trusted writers transition state. Timestamp checks constrain
  row states and a locked transition must check predecessor state. Screening
  can issue multiple sessions from one pre-session decision. An in-session
  decision may cite only that session. Verify same-owner eligibility and
  the approved movement set before creating sessions.
- **Safety and output.** Append a decision and its alert atomically. An urgent
  decision requires an urgent alert. A hold permits no movements. Lock the
  session and recheck the applicable decision and permission before finalizing
  any actionable recommendation or report. A session-bound decision must
  match the current session. A pre-session decision may govern it only through
  the session's explicit entry reference. The SQL illustrates row invariants.
  P2's trusted transaction routines must enforce cross-row rules.
- **Analysis and progress.** Write an analysis, findings, and exposure in one
  short transaction. Reference the exact analysis revision for a forecast,
  baseline source evidence, or reassessment. Perform inference before opening
  the write transaction and recheck consent and safety when saving. Preserve
  origin explicitly. A score is a descriptive 0–100 index. A missing or
  incomparable score yields null comparisons. Experimental predictions imply
  neither injury probability nor recovery.
- **Assets and deletion.** Never persist raw camera/video, landmark frames,
  signed URLs, provider payload dumps, or excess health text. Any report object
  uses private Storage and exact metadata linkage. Close delivery when deletion
  is requested, delete bytes using the Storage API, verify deletion, then
  delete the database root and remove the Auth account if authorized. Do not
  rely on SQL cascading into object storage. A retryable, audited coordinator
  handles partial failures. Owner-root deletes cascade to personal rows.
  history references block deletion of evidence still linked to an output.
  Backups follow their own approved expiration and restore-delete process.
- **Retention.** Start with approved category-specific durations and separate
  development resets, derived movement data, and health records. Neither a
  default duration nor a consent-based clinical retention rule is finalized.
  Keep externally released assets and consent evidence policy under review.
  Emit UTC ISO 8601 timestamps from `timestamptz`. Ordering uses a stable ID
  tie-breaker. Indexed owner-leading cursors support paging.
- **Evolution.** Introduce additive columns or tables first, validate and
  backfill with scoped batches, then cut readers over. Defer removal until
  compatibility and erasure have been assessed. Version DTO changes through
  the existing contract review. Run deletion and restore tests before
  tightening retention or removing stored fields.

## Decisions requiring approval

P2 and P5 must approve schema exposure and worker roles, estimate/result
idempotency keys, privacy retention and deletion policy, recovery/report
anchoring, official bounds for stored long-form fields and JSON arrays, and the
transaction rules for urgent alerts and stale safety decisions. P1 reviews
coordinate transforms, score comparability, baseline provenance, and whether
cross-movement or ghost evidence ever needs storage. P3/P4 review timestamp and
score display, stable recovery IDs, and report delivery. P2 and a qualified
professional review clinical safety rules and referral language. These are
draft decisions, and internal fields require wire review only if exposed.
