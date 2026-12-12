# SafeMove P2 qualified review packet

**12 December 2026 · Synthetic prototype · Decisions pending.** Review the implemented policy and exact displayed and spoken strings for the intended population and locales. Record approval, requested revision or rejection against the final candidate SHA. [Release handover](P2_READINESS_HANDOVER.md)

## SAFE-GATE rules under review

The order is **urgent → consult → caution → eligible**. Urgent and consult restrict every movement and withhold screening, practice and movement cues. The check uses current intake and recent history. The default recent-pain window is 24 hours.

| Decision | Trigger in the candidate | Result |
| --- | --- | --- |
| Urgent | Any affirmative current or recent stored flag for chest pain, difficulty breathing, fainting or loss of consciousness, new numbness or weakness, or inability to bear weight. | Urgent supersedes missing intake, reported clearance, and any score. Inability to bear weight alone selects the urgent-care message. Any other affirmative flag selects the emergency-services message. |
| Consult · Missing or conflicting information | Missing profile, age below 18, injury history unconfirmed, unanswered current/recent flags, missing or conflicting current symptoms, incomplete symptom details, or clearance unknown, unassessed or inconsistent. | Pause. For the implementation's information-only set, prompt completion first. Other consult cases use professional review copy. |
| Consult · Injury, symptoms or restrictions | Clearance denied, injury with reported professional restrictions, unresolved injury unless recovering with reported unrestricted clearance, any current/recent worsening or intensity ≥4/10, a persistent/worsening stored trend, or restrictions that exclude every movement. | Pause and display qualified-professional review copy. A score increase has no effect on the hold. |
| Caution | Reported active pain with complete details below the consult threshold, a recovering injury with reported unrestricted clearance, or explicit restricted movements in current reported clearance. | Explicit and region-derived exclusions accumulate. Show the restrictions and stop copy. Only permitted screening candidates can remain. The trusted external provider path withholds enhancement under caution. |
| Eligible | Required inputs complete and no rule raises a restriction or hold. | Return prototype screening candidates. Guidance still depends on a permitted movement, fresh authority and sufficient evidence. |

The 30-day symptom trend uses the latest report per UTC day, grouped by region and side. The default thresholds are at least three reporting days spanning at least two days. A latest-minus-first increase of ≥2/10 flags worsening. Otherwise, at least three positive days at ≥1/10 spanning at least seven days since the last below-threshold report flags persistence. Qualify the window, thresholds, effect of reporting gaps, and information-only response set during review. [Gate implementation](../backend/app/personalization/safe_gate.py) · [Trend implementation](../backend/app/longitudinal/analysis.py)

### Exclusions and stop conditions

- Region-level restrictions for wrist, hand, elbow or forearm exclude running and jumping. Foot, ankle and knee also exclude lunge and squat. The default for other affected regions restricts all five movements. Explicit professional restrictions are added. Review the mapping and each library contraindication independently.
- Guidance abstains for missing, unsupported or low-confidence evidence. The squat measurement/guidance cutoff is 0.80. Guidance also checks finding confidence, repeated findings' repetition requirements, required movements and active contraindicated regions. Like-for-like comparisons default to 0.70 for both measurements plus matching conditions. [Trusted result](../backend/app/personalization/assessment_evidence.py) · [Guidance matching](../backend/app/personalization/recommendations.py)
- Pause on discomfort, new/worsening symptoms, or loss of balance/control. A stopped, revoked, expired or superseded squat authorization blocks reuse. Require a new check after a stop or safety change, and preserve urgent/consult restrictions in the UI. Verify live capture interruption, in-flight response handling and cancellation with P3/P4 before enabling target traffic.
- Practice stop copy is **“Stop if symptoms appear or worsen. Stop if you lose balance or control.”** Spanish is **“Detente si aparecen o empeoran los síntomas. Detente si pierdes el equilibrio o el control.”** Review how each action is shown before, during and after activity. Review unsupported requests for diagnosis and medical clearance, and copy about measurement uncertainty and return to sport.

### Exact urgency and safety copy

| Situation | English | Español |
| --- | --- | --- |
| Emergency-services copy | Stop activity and contact your local emergency services now. | Detén la actividad y contacta ahora con los servicios de emergencia de tu zona. |
| Unable to bear weight alone | Stop activity and seek urgent medical care now. | Detén la actividad y busca atención médica urgente ahora. |
| Consult | Pause screening. Discuss your symptoms or restrictions with a qualified healthcare professional. | Detén la evaluación. Consulta tus síntomas o restricciones con un profesional de la salud cualificado. |
| Information-only consult | Complete the missing information before repeating the safety check. Seek professional guidance if unsure. | Completa la información que falta antes de repetir la comprobación de seguridad. Si tienes dudas, consulta a un profesional. |
| Caution | Follow any professional restrictions. Stop screening if symptoms appear or worsen. | Respeta las restricciones indicadas por profesionales. Detén la evaluación si aparecen o empeoran los síntomas. |
| Recheck | Pause activity and run a new safety check. | Detén la actividad y realiza una nueva comprobación de seguridad. |
| Eligible text | The prototype safety check is complete. Medical clearance requires a professional assessment. | La comprobación de seguridad del prototipo ha terminado. La autorización médica requiere una evaluación profesional. |

Confirm the right distinction between the two urgency levels, locality and audience wording, and visual availability if audio fails. [Exact localized copy and movement names](../backend/app/integrations/coaching_content.py)

## Practice library presented for approval

The runtime approves matches against the checked-in `synthetic-v1` allowlist. Qualified approval for real-user delivery is pending. The linked library contains the full exact English names, objectives, instructions, amounts, rest, progression conditions and practice restrictions. Review all entries. Squat alone has the trusted local fixture flow. [Authoritative candidate library](../backend/app/personalization/practice_library.json)

| Assessment | Allowlisted practice ID | Amount and scope | Contraindicated active regions |
| --- | --- | --- | --- |
| Squat | `supported_shallow_squat` | 4 shallow, unloaded repetitions with stable counter support | Lower back, hip, groin, thigh, knee, lower leg, ankle, foot, wrist, hand, forearm, elbow, shoulder |
| Lunge | `supported_split_stance_bend` | 4 total, 2 per side, both feet planted and stable support | Same as squat |
| Running | `easy_walking_rhythm` | 20 seconds at an easy walk on a level clear surface | Lower back, hip, groin, thigh, knee, lower leg, ankle, foot |
| Jump | `landing_position_rehearsal` | 4 grounded rehearsals, comfortable bend. Requires squat to be permitted. | Same as running |
| Deadlift | `unloaded_hip_hinge` | 4 unloaded reps in comfortable range | Same as running plus upper back |

All five entries explicitly allow six supported finding codes. Review `bilateral_asymmetry`, `movement_instability`, `limited_range_of_motion`, `movement_control_deviation`, `repetition_inconsistency`, and `movement_deterioration`. Reject an out-of-library provider suggestion and retain the server-rendered instruction. Approve dosage, support setup, balance, progression and exclusions for each match.

## Bilingual voice and coaching review

Review the full paired observation/focus/cue catalog in the linked source, the Spanish practice translation table, and the exact urgency table above. The server composes speech from these strings and may prefix the visual safety message. A missing practice translation, unavailable synthesis or active hold can yield text-only output. Conversation input recognizes bounded observation, recommendation, cue and safety intents. [English catalog](../backend/app/personalization/recommendations.py) · [Spanish catalog and localized builders](../backend/app/integrations/coaching_content.py) · [Voice route](../backend/app/integrations/router.py)

| Synthetic squat example | English | Español |
| --- | --- | --- |
| Observation | Part of the recorded motion differed from the expected movement pattern. | Una parte de la grabación mostró un movimiento distinto del patrón esperado. |
| Focus | Focus on a smooth change of direction or pace. | Cambia de dirección o de ritmo de forma suave. |
| Cue | Move slowly enough to stay in control. | Muévete despacio para mantener el control. |
| Practice restriction | Keep the squat shallow and unloaded. | Haz una sentadilla poco profunda y sin carga. |
| Instruction 1 | Stand near a stable counter and use it lightly for support. | Ponte cerca de una encimera estable y apóyate suavemente. |
| Instruction 2 | Bend your hips and knees a little, then stand tall again. | Flexiona un poco las caderas y las rodillas y vuelve a erguirte. |

P4 and the qualified bilingual reviewer should check EN/ES parity, pronunciation and intelligibility on phone and laptop, plus instant visual safety, stop, symptom change, sign-out, language switch and navigation races. Use the [P4 playback checklist](P4_VOICE_PLAYBACK.md). Keep the text path available through review.

## Synthetic DOC-CONNECT report

Open the [three-page review PDF](../output/pdf/p2-synthetic-review-report.pdf). Page 1 shows assessment-time screening and later consult alerts. Page 2 shows estimated movement values, confidence and comparable change alongside self-reports with distinct timestamps. Page 3 shows the worsening symptom trend. Check that a **+29-point** squat score is understood alongside a separate symptom hold, and that estimated observations, clinician evaluation, self-reports and follow-up are clearly distinguished. Check language about uncertainty, truncation and incomplete evidence, and record phone readability separately. [Report behavior and limits](reports-api.md)

## Review entries

| Decision required | Owner | Status |
| --- | --- | --- |
| Warning signs, urgency and locality, age and intake thresholds, trend rules, exclusions and stop | Qualified clinical reviewer | Pending |
| Practice library and evidence/amount/progression by movement and intended population | Qualified clinical reviewer with P1/P2 | Pending |
| EN/ES visual and spoken wording and playback | Qualified bilingual reviewer with P4 | Pending |
| Report interpretation, symptom follow-up and uncertainty wording | Qualified clinical reviewer with P2/P4 | Pending |
| Consent, data handling and report/media access | Privacy/data owner with P5 | Pending |
| Exact release scope and evidence | P5 and release owner | Pending |

For each entry record reviewer name/role, date, candidate SHA, approved policy/library and locales, scoped decision, requested edits and evidence link.
