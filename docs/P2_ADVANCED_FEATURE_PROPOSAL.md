# SafeMove P2 advanced feature proposal

**Decision status · 12 December 2026.** The team selection and integrated core pass are unrecorded in the sources reviewed. The options below are proposals for selection. P5 records one selected item, its owner, the exact combined revision and passing core evidence before implementation starts. The proposed fixture counts and thresholds below are engineering targets for that decision.

## Scope comparison

The P2 work order and roadmap assign profiles, sport mapping, injury and symptom history, SAFE-GATE, adaptive screening, recommendations, practice plans, reassessment, progress, alerts and PDF reports to P2. They include scoped Adaption inference, ElevenLabs and conversational coaching, with live use conditional on access. The roadmap puts wearable ingestion, workload/recovery context and daily recommendations in optional phases 19–21 and treats expanded multilingual coaching as stretch. [P2 work order](../../SafeMove_P2_Backend_Safety.docx) · [P2 roadmap](https://docs.google.com/document/d/1UVI_5kKtsNsed5Enc1rMvLea7Qlx7neiBCNAgPElvEw/edit) · [Original P2 implementation prompts](https://docs.google.com/document/d/1ywbmPN-xlIyhXM46mvaFxFLXBR5iYvapvQi6UUUwNuQ/edit)

The master blueprint uses **P2** as a product priority tier as well. It describes FUSION-X, CONTEXT-AI, INTERVENE-AI, ADAPT-X and REPAIR across the assessment and coaching loop. Its advanced tier also lists native HealthKit/Health Connect, other wearable APIs, temporal forecasting, graph neural networks, advanced counterfactuals, a professional dashboard, additional sport-specific movements and professional validation. Forecasting, biomechanical modeling and benchmarks need P1 ownership. P3 owns assessment overlays, P4 owns coaching/dashboard/playback presentation, and P5 owns shared contracts, deploy and access. Those broader research and product items require their own team scope decision. Adaption dataset specialization comes from the P2 handbook and stretch brief. The scoped inference adapter gives that work a starting point. [Master blueprint, §§31–37, 44–48, 62 and 75](https://docs.google.com/document/d/1HyCR4IEtwfeWRpVcsTsd9K3dAOv0jBecAlRUoOzhD6Q/edit) · [P2 handbook](../../SafeMove_P2_Personalization_Safety_Handbook%20%281%29.docx) · [P2 stretch brief](../../SafeMove_P2_Remaining_Work_and_Codex_Prompts.md#12-blueprint-only-expansions)

## Services to reuse

| Stage | Current P2 checkout |
| --- | --- |
| **Screening** | `AdaptiveScreening` combines SPORT-DNA with SAFE-GATE over the owner’s profile, current and recent symptoms, injury history, restrictions and symptom trends. A consult or urgent hold clears the screening selections. [Screening](../backend/app/personalization/screening.py) · [SAFE-GATE](../backend/app/personalization/safe_gate.py) |
| **Guidance** | `MovementGuidance.evaluate` loads server-held, owner-bound squat evidence, checks its session, decision and analysis binding, and reevaluates safety. It abstains on insufficient evidence and filters finding/practice pairs for confidence, repetitions, allowed movements and contraindications. The currently exercised trusted producer is synthetic. [Evidence](../backend/app/personalization/assessment_evidence.py) · [Guidance](../backend/app/personalization/recommendations.py) |
| **Practice** | `MovementGuidance.plan` renders a transient plan from `synthetic-v1`, with instructions, dose, stop and progression conditions. `POST /api/progress` records general practice activity. There is no working plan link or verified adherence in this flow. [Practice library](../backend/app/personalization/practice_library.json) · [Longitudinal API](longitudinal-progress-api.md) |
| **Reassessment** | `LongitudinalProgress.complete` rechecks safety and persists trusted results through the retry-safe repository path. `compare` checks capture order, measurement conditions and confidence. DUAL-VERIFY can report gains alongside current symptom alerts, even after acknowledgement. [Progress service](../backend/app/longitudinal/service.py) · [Comparison](../backend/app/longitudinal/analysis.py) |

Carry these constraints into every option. Use synthetic fixtures and owner-bound evidence. Preserve the current SAFE-GATE, confidence and practice allowlist checks. Stop or invalidate pending actions after new symptoms, a changed safety revision, session expiry or Stop. Keep reported symptoms independent of movement scores. Keep clinical diagnosis, recovery guarantees and return-to-sport clearance outside the feature. Keep private input, health records and raw media out of fixtures, provider payloads and logs.

## Candidate proposals

### FUSION-X and DEVICE-ADAPT · Optional context for one source

- **Owner and prerequisites.** P2 with P5 for schema/access and P4 for display. Begin with a synthetic adapter for one metric, with unit, timestamp/window, source, quality and synthetic provenance. A native connector is a distinct selection and also needs a mobile owner, one approved platform and consent, revocation, retention and deletion contracts. Draft examples mention wearable availability and a nullable input. The audited checkout has no ingestion-to-guidance implementation. [API audit](P2_API_CONTRACT_AUDIT.md)
- **Reuse.** Keep camera-only screening through `AdaptiveScreening`. Present a separate context note beside guidance and practice. Correlate it to reassessment only by valid time window, leaving score, comparison and alerts to `LongitudinalProgress`.
- **Baseline, acceptance and tests.** Compare a camera-only run with the same squat plus one valid, missing, denied, stale, malformed and duplicate record. Expect one correctly labeled note for valid data, zero for absent or rejected data, one record after a duplicate retry, and identical safety, practice IDs and reassessment scores in all cases. Add validation, owner isolation, withdrawal and browser fallback tests. For a native selection, run grant, deny, sync, duplicate retry and revoke on one approved device with synthetic records. Require zero accepted late records after revocation and a working camera-only flow after denial or disconnect.

### CONTEXT-AI · Activity-specific explanations

- **Owner and prerequisites.** P2 with P1 for findings semantics. Start with the existing SPORT-DNA mapping and one explicitly declared activity context with team-reviewed explanatory copy.
- **Reuse.** Screening already ranks sport candidates. Extend the existing guidance `SportContext` for the same eligible squat, render the explanation beside library practice, and use existing comparison compatibility when declared tasks or measurement conditions differ.
- **Baseline, acceptance and tests.** Use the same trusted squat for two mapped profiles, an unmapped profile and a restricted profile. Check the two expected explanations, generic handling of missing/unknown context, zero added practice IDs, zero new eligibility and no score delta for incompatible measurements. Use table-driven screening/guidance tests and a progress compatibility case.

### INTERVENE-AI · One deterministic intervention policy

- **Owner and prerequisites.** P2 with P4 for presentation. Use reviewed priority rules for a text cue, no cue or a safety pause, with trusted repeated findings and a fresh safety decision.
- **Reuse.** Screening supplies restrictions. Guidance already gates findings and repetitions. Existing coaching and plan rendering supply the permitted cue. Progress supplies deterioration and symptom evidence. P4 can present the server decision through the existing text-first playback path.
- **Baseline, acceptance and tests.** Use a single finding, a repeated finding, abstention, deterioration, new symptoms, consult and urgent fixtures. Require the exact expected action for all seven, at most one cue per evaluation, and zero movement cues or provider attempts during holds. Test rule precedence and symptom or Stop races while a cue is pending. Advanced overlays would need a separate P1/P3 scope decision.

### ADAPT-X · One reviewed squat practice transition

- **Owner and prerequisites.** P2 with a qualified reviewer and P1. Require two reviewed, versioned variants for one library practice, explicit transition criteria, and comparable owner-bound reassessments and symptom history. Generic practice logs cannot substantiate completion of a prescribed variant.
- **Reuse.** Recheck through `AdaptiveScreening` and `MovementGuidance.evaluate`. Use `compare` and current symptom alerts to choose at most one reviewed transition. Render it through the transient plan response with existing stop conditions.
- **Baseline, acceptance and tests.** Use the current static plan as control. Test comparable improvement, flat progress, deterioration, low confidence, incompatible setup and improved score with worsening symptoms. Expect exactly the reviewed variant in the qualifying case and zero upgrades in the other five. Cover thresholds, contraindications and a safety revision changing between evaluation and response.

### REPAIR · One explicit practice-to-reassessment loop

- **Owner and prerequisites.** P2 with P5 for persistence and P4 for the next-action UI. Require one versioned assignment and an owner-bound receipt linking the eligible practice, baseline and next trusted squat assessment.
- **Reuse.** Issue the practice from current screening and guidance, link a single receipt to existing progress records, and use `LongitudinalProgress` and DUAL-VERIFY to derive reassess, review or hold. Preserve generic activity logging for existing callers. A receipt records activity, while a comparable score records observed change.
- **Baseline, acceptance and tests.** Replay the existing synthetic baseline → generic activity → reassessment flow, then exercise the proposed owned linkage. Require exactly one receipt after concurrent retries, zero foreign or stale links, and a hold when symptoms worsen even if score improves. Test repository atomicity, owner isolation, API retries and the synthetic browser journey.

### LOAD-X, RECOVERY-SENSE, CARDIO-FUSION and DAILY-GUARD · One workload context note

- **Owner and prerequisites.** P2 with P4. Select one workload note first, using synthetic duration and self-reported exertion with units, scale and capture time. Sleep, HR/HRV and timed reminders each require distinct inputs and review.
- **Reuse.** Keep candidate selection and guidance under current screening and practice checks. Show the optional calculation beside practice history and retain independent symptom alerts and like-for-like reassessment. Avoid fatigue diagnoses, injury prediction and automatic changes to exercise dose.
- **Baseline, acceptance and tests.** On synthetic sessions, 30 minutes × 4 yields 120 arbitrary workload units. Missing, stale and invalid samples yield no note. Score, eligibility and plan dose match the camera-only control across all cases, and a symptom hold remains visible. Test units, bounds, date windows, duplicate sessions and the absent-context path.

### ADAPT-DATA · Adaption specialization

- **Owner and prerequisites.** P2 with P1 for evaluation and P5/provider account owner for access. Require a team-approved, versioned **non-personal dataset** of synthetic or otherwise approved non-personal cases, documented provenance and usage rights, a reviewed rubric, and a locked held-out set split by source scenario so paraphrases stay together. Approve provider account, exact model, dataset upload/training and inference scopes as applicable, retention including upstream processing, credentials, egress and budget before provider access. Catalog and billable smoke approvals are separate. [Adaption acceptance audit](P2_ADAPTION_ACCEPTANCE.md)
- **Reuse.** Screen with SAFE-GATE and use `MovementGuidance.evaluate` to produce allowlisted finding/practice pairs. Reuse provider response validation and server-rendered fallback. Specialization can choose an allowed emphasis for a cue. Practice IDs, dosage, safety and reassessment remain under the existing services.
- **Baseline, acceptance and tests.** Use the checked-in draft answer set to exercise the adapter. Evaluate deterministic output and the candidate blind on the same locked set of at least 60 eligible and 20 blocked/abstention cases, with EN/ES coverage and P1/P2 review. Require at least a 10 percentage-point gain in reviewed emphasis accuracy, zero unsafe selections or blocked-case egress, and exact fallback on every invalid reply or timeout. Add mock-transport tests for payload minimization, schema validation, stale-result discard and no replay. Any application activation also requires shared atomic admission, hard spend limits, a kill switch and replica/restart tests. [Draft answer set](../backend/tests/fixtures/adaption_answer_set.json) · [External AI tests](../backend/tests/test_external_ai.py)

### LINGUA-X · One added coaching locale

- **Owner and prerequisites.** P2 with P3/P4 and a fluent qualified reviewer. Require one named locale, approved translated safety, stop, urgency, restriction and fallback copy, reviewed practice cues and supported chat intents. Require human playback review on a phone and laptop before enabling the locale. Any live TTS run also requires approval for the voice, model, rights and access.
- **Reuse.** Preserve screening reason codes, guidance decisions and reassessment metrics. Localize the visible screening/hold copy, supported chat, practice instructions and reassessment summaries using approved templates. Reuse `coaching_content.py`, the text-first speech route and P4 cancellation checks. EN/ES is the synthetic prototype control.
- **Baseline, acceptance and tests.** Run the same fixtures through EN, ES and the proposed locale. Require approved copy for 100% of registered safety/stop strings, identical reason/action/practice IDs, zero actionable audio during holds and zero stale clips after Stop, new symptoms, locale change, route exit or sign-out. Test locale catalog completeness, unsupported intents and provider failures. A fluent reviewer listens to every safety/stop clip and records the wording, intelligibility, numbers, pronunciation and cancellation result. [Coaching content](../backend/app/integrations/coaching_content.py) · [P4 playback protocol](P4_VOICE_PLAYBACK.md)

## Core gate and handoff

The local backend suite passed 219 tests with one Starlette TestClient deprecation warning.

On the same P5-approved integrated revision, pass shared CI and the isolated browser journey from intake and screening through trusted squat guidance, practice, reassessment, alerts and private report. Exercise consult/urgent holds, low confidence, stale or revoked evidence, cross-user denial, camera denial and provider-off fallback. Record SHA, environment, evidence link and P5 acceptance. Real-user and live-provider checks follow the applicable sign-offs in the readiness handover. [Readiness and core test matrix](P2_READINESS_HANDOVER.md)
