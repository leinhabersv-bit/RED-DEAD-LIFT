# SafeMove Recommend, COACH-X, and PLAN-X

All three endpoints accept the same JSON request and evaluate it against the current user's profile, injury history, recent pain records, and safety intake. They use the same authentication and demo modes as the [profile API](user-intelligence-api.md). Each call recomputes its result. The endpoints generate responses without saving assessments, recommendations, coaching sessions, or plans.

| Endpoint | Output in addition to `safety` and `decision` |
| --- | --- |
| `POST /api/recommendations` | `recommendations` lists supported finding codes, observations, practice focuses, effective confidence, reasons, and practice IDs and names. |
| `POST /api/coach/session` | `messages` lists observations, focuses, simple practice cues, stop conditions, effective confidence, and limitations. |
| `POST /api/plan/generate` | `plan` contains the assessed movement and practice activities, or is `null` when no activity is available. Each activity gives its name, objective, instructions, repetitions or duration in seconds, rest guidance, progression conditions, safety restrictions, and the findings that support it. |

## Proposed P1 adapter

The P1 handoff lists `phase`, `reps`, `confidence`, `status`, `metrics`, `findings`, and nullable `forecast` in the movement-analysis response. A finalized nested finding schema and status vocabulary were unavailable in the repository. The adapter below implements the listed fields with proposed types and adds `movement` from the original assessment request. The values in the [synthetic movement fixtures](../backend/tests/fixtures/synthetic_movement_analysis.json) were constructed for testing and integration. They contain no real assessments. Before connecting a live P1 endpoint, confirm its field types, statuses, finding codes, and confidence semantics with P1 and P5.

```json
{
  "analysis": {
    "movement": "squat",
    "phase": "ascent",
    "reps": 4,
    "confidence": 0.94,
    "status": "ok",
    "metrics": {},
    "findings": [
      {"code": "bilateral_asymmetry", "confidence": 0.92},
      {"code": "limited_range_of_motion", "confidence": 0.86}
    ],
    "forecast": null
  },
  "safety_intake": {
    "injury_history_confirmed": true,
    "has_current_symptoms": false,
    "red_flags": {
      "chest_pain": false,
      "difficulty_breathing": false,
      "fainting_or_loss_of_consciousness": false,
      "new_numbness_or_weakness": false,
      "unable_to_bear_weight": false
    },
    "professional_clearance": {"status": "not_required"}
  }
}
```

The example assumes a saved adult profile and uses synthetic intake. Send the current [SAFE-GATE intake](database-and-screening.md#api) with each call.

| Analysis field | Accepted value and use |
| --- | --- |
| `movement` | `squat`, `lunge`, `running`, `jump`, or `deadlift`. `deadlift` uses the unloaded hip-hinge practice. |
| `status` | A lowercase machine code. Only `ok` permits movement guidance. |
| `confidence` | A finite number from 0 to 1. Required for the analysis and each finding used for guidance. |
| `findings` | Up to 50 entries, each with a lowercase machine `code` and optional `confidence`. Unknown codes are filtered and reported. |
| `reps` | Nonnegative whole number. Repetition inconsistency and movement deterioration require at least two repetitions. |
| `phase`, `metrics`, `forecast` | Optional text, JSON object, and JSON object, respectively. P2 accepts these fields for compatibility. Guidance uses the observed findings only. |

Both the assessment and finding must meet the inclusive `0.80` confidence threshold. Output confidence is the lower score. Duplicate findings use the lowest supplied confidence and are excluded if any duplicate is missing its confidence. The threshold is a provisional prototype rule. Output findings are ordered by code, and activities that serve multiple findings appear once in a plan.

| Finding code | Coaching focus |
| --- | --- |
| `bilateral_asymmetry` | Notice left and right movement timing. |
| `movement_instability` | Establish a steady position before moving again. |
| `limited_range_of_motion` | Stay within a comfortable, controlled range. |
| `movement_control_deviation` | Rehearse smooth movement transitions. |
| `repetition_inconsistency` | Use a repeatable pace across repetitions. |
| `movement_deterioration` | Maintain control across repetitions and pause when it declines. |

## Decisions and errors

- HTTP 200 includes the server-calculated `safety` decision and a `decision` with `status`, `reason_code`, `message`, `movement`, `assessment_confidence`, `sport_context`, `practice_library_version`, and `excluded_findings`. SPORT-DNA attaches sport context when the profile has a mapping for the assessed movement.
- `available` means at least one finding has a usable practice. Inspect `excluded_findings` for other codes filtered from the same assessment.
- `blocked` applies to `consult`, `urgent`, or an individually restricted assessed movement. Follow `safety.escalation_message` and inspect `safety.movement_restriction_reasons` for any movement-specific restrictions. Recommendations and coaching messages are empty and `plan` is `null`.
- `insufficient_evidence` covers absent or unusable analysis, low confidence, and assessments with no supported findings. `no_matching_practice` means a supported finding has no configured activity or all its activities are contraindicated. Both return empty guidance and `plan: null`.
- `caution` can permit an activity only when both the assessed movement and every movement it requires pass SAFE-GATE. The library can further exclude activities based on symptom and recovering-injury regions. A plan under `caution` includes professional restrictions and asks for another safety check before considering progression.
- Malformed input returns HTTP 422. A data outage returns HTTP 503 unless the submitted intake already contains an urgent warning sign. Authenticated mode uses the existing HTTP 401 and 403 behavior. The [OpenAPI schema](http://127.0.0.1:8000/docs) documents request and response types.

## Practice library and verification

The versioned [practice library](../backend/app/personalization/practice_library.json) defines movement and finding matches, required movements, contraindicated body regions, instructions, practice amount, rest, and progression. Its order determines priority when multiple entries match a finding. An integration can inject another validated library with `create_app(practice_library=PracticeLibrary.load(path))`. Bump the library version when changing entries so clients can identify the configuration behind a result.

The supplied library is for synthetic prototype testing. It uses unloaded technique practice and requires qualified review before real-world use. The practice amounts are prototype examples, and the guidance describes camera observations without inferring their cause or making treatment claims.

Run the backend suite from `backend/` with `python -m pytest -q` using the project's virtual environment.
