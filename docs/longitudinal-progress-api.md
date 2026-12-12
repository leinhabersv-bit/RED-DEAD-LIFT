# Longitudinal progress and safety

SafeMove records movement performance, self-reported practice, and symptom history. Medical recovery and clearance require professional assessment.

## Endpoints

| Method and path | Request and result |
| --- | --- |
| `POST /api/assessment/complete` | Submit `session_id`, `safety_decision_id`, `analysis_id`, and `data_mode` from the trusted squat flow. Returns the stored assessment, its `report_id`, baseline comparisons, symptom trends, and safety alerts. |
| `POST /api/progress` | Log self-reported practice with `id` (UUID), `recorded_at` (timestamp with offset), and integer `completion_percent` from 0 to 100. `movement` and `notes` are optional. Omit `plan_id`. A non-null `plan_id` returns `404`. |
| `GET /api/progress` | Returns completed assessments, movement trends, practice activity, symptom trends, and alerts. Pass `movement` to select its default comparison or include both session IDs for an explicit pair. Missing or inaccessible assessments produce comparison limitations. |
| `GET /api/pain/trends` | Returns daily intensity series and trend classifications. Submit individual reports through `POST /api/pain`. |
| `GET /api/alerts` | Returns alert history, pending acknowledgement count, and highest pending severity. |
| `POST /api/alerts/{alert_id}/acknowledge` | Returns the alert with its first acknowledgement timestamp. An unknown or inaccessible alert returns `404`. |

Successful milestone requests return `200`. Use the same UUID and payload for retries. Reusing a UUID with changed content returns `409`. Completion stores observations already collected. Run the safety check before attempting new assessment activity and follow the restrictions it returns.

Use the issued `report_id` to download a completed assessment PDF. Progress includes it on each `assessments[].assessment` record. [DOC-CONNECT download and P4 behavior](reports-api.md)

## VERIFY-X and movement history

A movement observation has a `movement`, an optional `conditions` object, and optional `confidence`, `score`, `asymmetry_percent`, `repetition_consistency_percent`, and `joint_metrics`. Condition identifiers are `protocol`, `camera_view`, and `scoring_version`. Keep the same `protocol` identifier only when the movement variant, load, equipment, capture setup, and instructions are equivalent. Each joint metric has `name`, `side`, `unit`, and `value`.

The earliest observation with documented conditions, sufficient confidence, and a usable measurement becomes the default baseline for each movement. Trend points use `measured_at` from the trusted analysis and fall back to `completed_at` for older records. The assessment list is ordered by completion time. Use `comparable_score` for the comparison chart and preserve its `null` values as gaps. `score` carries the raw observation. A baseline by itself has `insufficient_data` and identifies the missing reassessment. `status: available` means the selected comparison, or at least one default comparison if no movement was selected, has a usable delta. Render symptom and practice data independently of that status.

VERIFY-X uses the lower session confidence and a configurable minimum that defaults to `0.70`. Trusted observations include the model version and data mode in their conditions. Compare only identical conditions. Movement, protocol, camera view, scoring or model version, data mode, and invalid chronology can produce `incompatible`. Missing sessions, conditions, confidence, or usable paired measurements produce `insufficient_data`. A valid subset produces `partial` and lists the limitations. The engine matches joint metrics by name, unit, and known side. Deltas are reassessment minus baseline. Score uses points, asymmetry and repetition consistency use percentage points, and joint differences retain their original units.

`practice_activity` summarizes self-reported logs. Its `completion_rate_percent` is the share of logged sessions with 100% completion. Its `mean_completion_percent` is the mean logged completion. Both are `null` without logs. `practice_adherence` has zero counts and `null` rates because temporary plans have no verified completion records. The activity summary only includes standalone logs.

## PAIN-TRACK prototype rules

Configure thresholds through `create_app(longitudinal_rules=LongitudinalRules(...))`. The `pain_prototype_v1` rules classify intensity on a 0–10 scale using the change between the first and last included reporting days.

| Setting | Default |
| --- | --- |
| `pain_lookback_days` | 30 days ending at request time |
| `minimum_pain_days` | 3 distinct UTC reporting days |
| `minimum_pain_span_days` | 2 UTC calendar days between first and last reports |
| `meaningful_intensity_change` | 2 intensity points |
| `persistent_intensity` | At least 1 intensity point |
| `persistent_span_days` | At least 7 UTC calendar days |

The engine groups reports by body region and side. The latest report within a UTC day wins, with higher intensity breaking a timestamp tie. Missing days remain gaps. With enough reports, an increase of at least the configured change yields `worsening`. The next check yields `persistent` when the trailing reports meet the persistence intensity, day count, and span, including a decrease with continuing pain. A qualifying decrease without persistent symptoms yields `improving`. Other comparable series are `stable`. `insufficient_data` covers sparse or short series.

The thresholds and escalation wording require qualified professional review before clinical use. The rule table, daily data points, and reason codes give reviewers the basis for each classification. [FDA guidance on reviewable decision-support logic](https://www.fda.gov/medical-devices/digital-health-center-excellence/step-6-software-function-intended-provide-clinical-decision-support)

## MED-GUARD and DUAL-VERIFY

Alerts include a source, reason codes, severity (`caution`, `consult`, or `urgent`), creation time, recommended next action, and optional evidence or session ID. SAFE-GATE supplies screening, injury, and direct symptom rules. Worsening and persistent symptom trends generate consult alerts and hold guidance. Direct pain and screening submissions log alerts when longitudinal writes are configured. Dashboard and alert reads reconcile recent symptom reports, current injuries, and symptom trends against the alert history. Current evidence remains visible if only the alert write fails.

Alert IDs deduplicate equivalent screening decisions within a UTC day, direct symptom report IDs, injury IDs with the same review reason, and trend findings for the same latest report and reason. Acknowledgement records that the owner saw an alert and preserves its action. Use `unacknowledged_count` and `highest_severity` for the pending inbox. Use `current_alert_ids` and `highest_current_severity` for current recorded symptom and injury evidence. Fetch a live SAFE-GATE decision before offering activity. DUAL-VERIFY reports reliable score gains alongside current symptom alert IDs, including after acknowledgement.

## Data and examples

Apply the migrations in `supabase/migrations/` in order. In Supabase mode configure `SUPABASE_URL` and `SUPABASE_PUBLISHABLE_KEY` (or `SUPABASE_ANON_KEY`) for authenticated access. Configure `SUPABASE_SECRET_KEY` on the backend for longitudinal writes, with `SUPABASE_SERVICE_ROLE_KEY` supported for legacy projects. Reads use the verified caller's token and row-level security. Backend writes use the server credential after authentication and scope changes to the verified owner. Keep the server credential private. [Supabase API key guidance](https://supabase.com/docs/guides/getting-started/api-keys)

Demo mode uses an in-memory repository for the server process. Practice logs in demo mode use the standalone path without a plan ID.

The [P4 dashboard examples](examples/longitudinal-dashboard.json) contain responses to `GET /api/progress?movement=squat`. In `healthy_progress`, display the score gain and self-reported activity. In `insufficient_data`, preserve the chart gap and show the comparison limitation. In `improved_scores_worsening_symptoms`, show the consult action even after the alert is acknowledged and keep the score gain in measurement history. The [synthetic test dataset](../backend/tests/fixtures/synthetic_longitudinal.json) covers all five symptom classifications.
