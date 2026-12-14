import { validSquatPhases } from './squatPhases.ts';
import type {
  ReplayMeasureRequest,
  ReplayMeasureResult, SquatReplay,
  ReplayReview,
  ReplaySample,
  Movement,
  SafetyDecision,
  ScreeningResponse,
} from '../../types/contracts.ts';
import { evaluateLocalSafety, validateOnboarding } from './p3Logic.ts';
import type { AssessmentBundle, LocalFrame, LocalView, OnboardingDraft } from './p3Types.ts';

export type TokenProvider = () => string | null | undefined;

export function toBackendProfilePayload(draft: OnboardingDraft) {
  if (draft.age === undefined || !Number.isInteger(draft.age) || draft.age < 1 || draft.age > 120) {
    throw new Error("Enter your age before saving your account profile.");
  }
  const experience =
    draft.experienceMonths <= 0
      ? 'none'
      : draft.experienceMonths < 6
        ? 'beginner'
        : draft.experienceMonths < 24
          ? 'intermediate'
          : 'advanced';
  const activity =
    draft.sessionsPerWeek <= 1
      ? 'light'
      : draft.sessionsPerWeek <= 3
        ? 'moderate'
        : 'high';
  return {
    age: draft.age,
    classification: draft.classification,
    activity_level: draft.activityLevel ?? activity,
    training_experience: draft.trainingExperience ?? experience,
    training_days_per_week: Math.max(0, Math.min(7, draft.sessionsPerWeek)),
    primary_sport: draft.sport.trim() || null,
    fitness_goals: (draft.fitnessGoals ?? []).filter(Boolean).slice(0, 10),
  };
}

const REGION_MAP: Record<string, string> = {
  neck: 'neck',
  shoulder: 'shoulder',
  shoulders: 'shoulder',
  arms: 'upper_arm',
  back: 'lower_back',
  'lower back': 'lower_back',
  'chest and core': 'other',
  'chest & abdomen': 'other',
  hip: 'hip',
  hips: 'hip',
  thighs: 'thigh',
  knee: 'knee',
  knees: 'knee',
  ankle: 'ankle',
  'ankles & feet': 'ankle',
};

export function mapBodyRegion(label: string): string {
  const region = label.trim().toLowerCase().replace(/^(left|right) /, '');
  const canonical = region.replace(/ /g, '_');
  return REGION_MAP[region] ?? (['head','neck','shoulder','upper_arm','elbow','forearm','wrist','hand','chest','abdomen','upper_back','lower_back','hip','groin','thigh','knee','lower_leg','ankle','foot','other'].includes(canonical) ? canonical : 'other');
}

export function mapBodySide(label: string): 'left' | 'right' | 'midline' | 'unknown' {
  const value = label.trim().toLowerCase();
  if (value.startsWith('left ')) return 'left';
  if (value.startsWith('right ')) return 'right';
  if (['neck', 'lower back', 'chest and core', 'chest & abdomen'].includes(value)) return 'midline';
  return 'unknown';
}

export function toBackendSafetyIntake(draft: OnboardingDraft) {
  const progression = draft.worsening ? 'worsening' : 'unknown';
  const flags = draft.redFlags ?? {
    chest_pain: false,
    difficulty_breathing: false,
    fainting_or_loss_of_consciousness: false,
    new_numbness_or_weakness: false,
    unable_to_bear_weight: false,
  };
  const clearance =
    draft.clearanceStatus ??
    (draft.restrictions.trim() ? 'unknown' : 'not_required');
  return {
    injury_history_confirmed: draft.consent && !(draft.injuryHistory.trim() && draft.saveDetailedHistory !== true),
    has_current_symptoms:
      draft.painLevel > 0 || draft.painRegions.length > 0 || draft.worsening,
    current_symptoms:
      draft.painRegions.length > 0
        ? draft.painRegions.map((region) => ({
            region: mapBodyRegion(region),
            intensity: draft.painLevel,
            progression,
          }))
        : [],
    professional_clearance: {
      status: clearance,
    },
    red_flags: {
      chest_pain: flags.chest_pain ? true : draft.redFlagsReviewed === false ? null : false,
      difficulty_breathing: flags.difficulty_breathing ? true : draft.redFlagsReviewed === false ? null : false,
      fainting_or_loss_of_consciousness: flags.fainting_or_loss_of_consciousness ? true : draft.redFlagsReviewed === false ? null : false,
      new_numbness_or_weakness: flags.new_numbness_or_weakness ? true : draft.redFlagsReviewed === false ? null : false,
      unable_to_bear_weight: flags.unable_to_bear_weight ? true : draft.redFlagsReviewed === false ? null : false,
    },
  };
}

const ALL_MOVEMENTS: Movement[] = ['squat','lunge','running','jump','deadlift'];
const safetyRank = { eligible: 0, caution: 1, consult: 2, urgent: 3 } as const;

// Display-only adapter; these keys are not trusted authorization identifiers.
export function adaptServerSafety(value: unknown): SafetyDecision | null {
  if (!value || typeof value !== 'object') return null;
  const raw = value as Record<string, unknown>;
  if (typeof raw.status !== 'string' || !Object.hasOwn(safetyRank, raw.status)) return null;
  const status = raw.status as SafetyDecision['status'];
  const blocked = status === 'consult' || status === 'urgent';
  const explicitRestricted = Array.isArray(raw.restricted_movements) ? raw.restricted_movements : [];
  const allowed = Array.isArray(raw.allowed_movements) ? raw.allowed_movements : [];
  const permitted = blocked ? [] : ALL_MOVEMENTS.filter(m => allowed.includes(m) && !explicitRestricted.includes(m));
  const restricted = ALL_MOVEMENTS.filter(m => !permitted.includes(m));
  const reasonMap = raw.movement_restriction_reasons && typeof raw.movement_restriction_reasons === 'object' ? raw.movement_restriction_reasons as Record<string, unknown> : {};
  const explanation = typeof raw.explanation === 'string' && raw.explanation.trim() ? raw.explanation : blocked ? 'Physical screening is stopped pending professional review.' : 'Review the server screening decision.';
  const escalation = typeof raw.escalation_message === 'string' && raw.escalation_message.trim() ? raw.escalation_message : status === 'urgent' ? 'Stop physical testing and seek immediate medical evaluation.' : status === 'consult' ? 'Consult a qualified clinician before continuing.' : null;
  const now = new Date().toISOString();
  if (!blocked && (!Array.isArray(raw.allowed_movements) ||
      (raw.restricted_movements !== undefined && !Array.isArray(raw.restricted_movements)))) return null;
  const common = {
    id: 'api-' + status, assessed_at: now, session_id: null,
    permitted_movements: permitted, restricted_movements: restricted,
    restrictions: restricted.flatMap(m => Array.isArray(reasonMap[m]) ? (reasonMap[m] as unknown[]).filter((reason): reason is string => typeof reason === 'string').map(reason => ({ movement: m, kind: 'avoid' as const, reason: reason.replace(/_/g,' ') })) : []),
    reasons: [explanation], critical_information_complete: true as const, data_mode: 'real' as const,
  };
  if (status === 'urgent') {
    const message = escalation ?? 'Stop physical testing and seek immediate medical evaluation.';
    return { ...common, status, referral: { urgency: 'immediate', message },
      alert: { id: 'api-urgent-alert', created_at: now, severity: 'urgent', message: explanation, action: message, session_id: null, data_mode: 'real' } };
  }
  if (status === 'consult') return { ...common, status, referral: { urgency: 'routine', message: escalation ?? 'Consult a qualified clinician before continuing.' }, alert: null };
  if (status === 'caution') return { ...common, status, referral: escalation ? { urgency: 'routine', message: escalation } : null, alert: null };
  return { ...common, status: 'eligible', referral: escalation ? { urgency: 'routine', message: escalation } : null, alert: null };
}

export function reconcileServerSafety(first: SafetyDecision, latest: SafetyDecision): SafetyDecision {
  const stronger = safetyRank[latest.status] >= safetyRank[first.status] ? latest : first;
  const permitted = first.permitted_movements.filter(m => latest.permitted_movements.includes(m));
  return { ...stronger, permitted_movements: permitted, restricted_movements: ALL_MOVEMENTS.filter(m => !permitted.includes(m)),
    reasons: [...new Set([...first.reasons, ...latest.reasons])],
    restrictions: [...first.restrictions, ...latest.restrictions] };
}

async function tryPersonalizationSafety(
  draft: OnboardingDraft,
  token: string,
  signal?: AbortSignal,
  allowScreening = true,
): Promise<AssessmentBundle | null> {
  const headers = {
    Authorization: `Bearer ${token}`,
    'Content-Type': 'application/json',
  };
  const timeout = signal ? AbortSignal.any([signal, AbortSignal.timeout(15000)]) : AbortSignal.timeout(15000);
  if (draft.saveDetailedHistory === true && draft.injuryHistory.trim() && (!draft.injuryDate || !/^\d{4}-\d{2}-\d{2}$/.test(draft.injuryDate) || draft.injuryDate > new Date().toISOString().slice(0, 10))) {
    throw new Error('Enter the actual injury date before saving your account assessment.');
  }
  const profileBody = JSON.stringify(toBackendProfilePayload(draft));
  let profileResp = await fetch('/api/profile', { method: 'POST', headers, body: profileBody, signal: timeout });
  if (profileResp.status === 409) {
    const patch = toBackendProfilePayload(draft);
    const { fitness_goals: _goals, ...training } = patch;
    void _goals;
    profileResp = await fetch('/api/profile', { method: 'PATCH', headers, body: JSON.stringify(draft.fitnessGoals === undefined ? training : patch), signal: timeout });
  }
  if (!profileResp.ok) {
    return null;
  }

  const recordRequests: Array<Promise<Response>> = [];
  if (draft.saveDetailedHistory === true && draft.injuryHistory.trim()) {
    const injury = {
          region: mapBodyRegion(draft.injuryRegion || 'other'),
          injury_type: draft.injuryHistory.trim().slice(0, 120),
          side: draft.injurySide || 'unknown',
          injury_date: draft.injuryDate,
          recovery_status: draft.injuryRecovery || 'unknown',
          professional_clearance_status:
            draft.clearanceStatus && draft.clearanceStatus !== 'not_required'
              ? draft.clearanceStatus
              : 'not_assessed',
    };
    // Do not create a duplicate injury or overwrite a previously recorded clinical status.
    recordRequests.push((async () => {
      const existing = await fetch('/api/injury-history', { headers, signal: timeout });
      if (!existing.ok) return existing;
      const records: unknown = await existing.json();
      if (!Array.isArray(records)) return new Response(null, { status: 502 });
      const matches = records.filter(record => record && record.region === injury.region && record.side === injury.side && record.injury_type === injury.injury_type && record.injury_date === injury.injury_date);
      if (matches.some(record => record.recovery_status === injury.recovery_status && record.professional_clearance_status === injury.professional_clearance_status)) return new Response(null, { status: 204 });
      if (matches.length) return new Response(null, { status: 409 });
      return fetch('/api/injury-history', { method: 'POST', headers, body: JSON.stringify(injury), signal: timeout });
    })());
  }
  if (draft.saveDetailedHistory === true && typeof draft.painDurationMinutes === 'number' && Number.isSafeInteger(draft.painDurationMinutes) && draft.painDurationMinutes >= 0 && draft.painRegions.length > 0) {
    for (const region of new Set(draft.painRegions)) recordRequests.push(
      fetch('/api/pain', {
        method: 'POST',
        headers,
        body: JSON.stringify({
          region: mapBodyRegion(region),
          side: draft.painDetails?.[region]?.side ?? mapBodySide(region),
          location_details: region.slice(0, 120),
          intensity: draft.painLevel,
          pain_type: draft.painDetails?.[region]?.type ?? 'unknown',
          duration_minutes: draft.painDurationMinutes,
          onset: draft.painDetails?.[region]?.onset ?? 'unknown',
          progression: draft.worsening ? 'worsening' : draft.painDetails?.[region]?.trend ?? 'unknown',
          activity_related_symptoms: {
            timing: draft.painDetails?.[region]?.timing ?? 'unknown',
            activity: draft.sport.trim().slice(0, 120) || null,
            symptoms: null,
          },
          red_flags: toBackendSafetyIntake(draft).red_flags,
        }),
        signal: timeout,
      }),
    );
  }
  // A failed history write must not prevent the safety check for a held user.
  const recordResults = await Promise.allSettled(recordRequests);
  const recordsComplete = recordResults.every(result => result.status === 'fulfilled' && result.value.ok);
  if (!recordsComplete && allowScreening) throw new Error("History update unconfirmed. Review saved injury and symptom records before resubmitting.");

  const safetyResp = await fetch('/api/safety/check', {
    method: 'POST',
    headers,
    body: JSON.stringify(toBackendSafetyIntake(draft)),
    signal: timeout,
  });
  if (!safetyResp.ok) return null;

  const raw: unknown = await safetyResp.json();
  let decision = adaptServerSafety(raw);
  if (!decision) return null;
  const now = decision.assessed_at;
  let screening: ScreeningResponse | null = null;
  const movementNotes: Partial<Record<Movement, string>> = {};
  if (allowScreening && decision.permitted_movements.length > 0 && (decision.status === 'eligible' || decision.status === 'caution')) {
    const screenResp = await fetch('/api/screening/generate', {
      method: 'POST',
      headers,
      body: JSON.stringify(toBackendSafetyIntake(draft)),
      signal: timeout,
    });
    if (screenResp.ok) {
      const screenRaw = (await screenResp.json()) as {
        safety: unknown;
        movements?: Array<{
          movement: Movement;
          variant?: string | null;
          selected: boolean;
          explanation: string;
        }>;
      };
      const latest = adaptServerSafety(screenRaw?.safety);
      if (!latest) return null;
      decision = reconcileServerSafety(decision, latest);
      if (decision.status === 'urgent' || decision.status === 'consult' || !decision.critical_information_complete || decision.permitted_movements.length === 0) {
        return { safety: decision, screening: null, sourceMode: 'api' };
      }
      if (Array.isArray(screenRaw.movements)) {
        const allowed = decision.permitted_movements;
        for (const item of screenRaw.movements) {
          if (item && item.selected === false && ALL_MOVEMENTS.includes(item.movement) &&
              typeof item.explanation === 'string' && item.explanation.trim()) {
            movementNotes[item.movement] = item.explanation;
          }
        }
        const selected = screenRaw.movements.filter((m, index, entries) => m && m.selected === true && allowed.includes(m.movement) && entries.findIndex(entry => entry?.selected === true && entry.movement === m.movement) === index);
        if (!selected.length) {
          return { safety: { ...decision, permitted_movements: [], restricted_movements: ALL_MOVEMENTS, reasons: [...decision.reasons, 'No exercises matched the current screening. Review your answers and primary activity.'] }, screening: null, sourceMode: 'api' };
        }
        decision.permitted_movements = selected.map(m => m.movement);
        decision.restricted_movements = ALL_MOVEMENTS.filter(m => !allowed.includes(m) || !selected.some(entry => entry.movement === m));
        const screeningId = `scr-${Date.now()}`;
        screening = {
          status: 'ready',
          id: screeningId,
          safety: decision,
          sessions: selected.map((m, idx) => ({
            id: `${screeningId}-${m.movement}-${idx}`,
            movement: m.movement,
            created_at: now,
            status: 'created',
            data_mode: 'real',
          })),
          steps: selected.map((m) => ({
            movement: m.movement,
            rationale: typeof m.explanation === 'string' ? m.explanation : 'Selected by your screening.',
            instructions: [
              m.variant === 'unloaded'
                ? 'Perform unloaded within a comfortable range.'
                : 'Maintain controlled tempo and full-body framing.',
            ],
            target_repetitions: m.movement === 'squat' ? 3 : null,
          })),
          data_mode: 'real',
        };
      }
    }
    if (!screening) return null;
  }

  return { safety: decision, screening, movementNotes, sourceMode: 'api', ...(recordsComplete ? {} : { reportingNote: 'One or more detailed history records were not confirmed.' }) };
}

export async function submitOnboardingAndSafety(
  draft: OnboardingDraft,
  getToken?: TokenProvider,
  signal?: AbortSignal,
): Promise<AssessmentBundle> {
  const local = evaluateLocalSafety(draft);
  const localBundle: AssessmentBundle = { safety: local, screening: null, sourceMode: 'local' };
  const token = getToken?.();
  const held = local.status === 'urgent' || local.status === 'consult';
  if (local.status === 'urgent' && !draft.consent) return { ...localBundle, reportingNote: 'Safety stop applied locally. Account reporting was not submitted.' };
  const invalid = validateOnboarding(draft);
  if (invalid) throw new Error(invalid);
  if (!token) return localBundle;
  if (held) {
    if (draft.urgentSymptoms && !draft.redFlags) return { ...localBundle, reportingNote: 'Safety stop applied locally. Specific urgent symptoms were not recorded; no symptom answers were invented.' };
    // Reporting a hold must never grant authorization or weaken the immediate local stop.
    if (draft.saveDetailedHistory !== false && draft.injuryHistory.trim() && !draft.injuryDate) return { ...localBundle, reportingNote: 'Safety stop applied. Add the actual injury date to submit the account record.' };
    try {
      const reported = await tryPersonalizationSafety(draft, token, signal, false);
      if (getToken?.() !== token || signal?.aborted) return localBundle;
      const note = reported ? 'Account safety check received. The local safety stop remains in force.' + (reported.reportingNote ? ' ' + reported.reportingNote : '') : 'Account reporting was incomplete. The local safety stop remains in force.';
      const safety = reported?.safety.status === 'urgent' ? reported.safety : localBundle.safety;
      return { ...localBundle, safety, reportingNote: note + (draft.saveDetailedHistory !== true ? ' No new detailed history record was requested.' : draft.painRegions.length && draft.painDurationMinutes === undefined ? ' Detailed pain history was not saved because duration is unknown.' : '') };
    } catch {
      return { ...localBundle, reportingNote: 'Account reporting could not be confirmed. The local safety stop remains in force.' };
    }
  }

  const bundle = await tryPersonalizationSafety(draft, token, signal);
  if (getToken?.() !== token || signal?.aborted) throw new Error('Account changed. Start a new safety check.');
  if (bundle) return bundle;
  throw new Error('Server screening is unavailable. Please retry.');
}

export async function measureCapturedBatch(
  movement: Movement, view: LocalView, frames: LocalFrame[], signal: AbortSignal,
): Promise<ReplayMeasureResult | SquatReplay> {
  const joint = (frame: LocalFrame, index: number) => {
    const point = frame.landmarks[index];
    if (!point || !(point.x > 0 && point.x < 1 && point.y > 0 && point.y < 1)
      || !Number.isFinite(point.visibility)) return null;
    return { x: point.x, y: point.y, visibility: Math.min(1, Math.max(0, point.visibility)) };
  };
  const samples = frames.map(frame => ({
    timestamp_ms: frame.timestamp_ms,
    aspect: frame.aspect,
    joints: {
      left_hip: joint(frame, 23), right_hip: joint(frame, 24),
      left_knee: joint(frame, 25), right_knee: joint(frame, 26),
      left_ankle: joint(frame, 27), right_ankle: joint(frame, 28),
    },
  }));
  const usePhases = movement === 'squat' && view === 'side';
  const response = await fetch(usePhases ? '/api/replay/squat' : '/api/replay/measure', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ movement, view, samples } satisfies ReplayMeasureRequest),
    signal: AbortSignal.any([signal, AbortSignal.timeout(12000)]),
  });
  if (!response.ok) {
    throw new Error("Server measurement failed. Retry analysis.");
  }
  const result: ReplayMeasureResult = await response.json();
  const limits = { knee_angle: 180, left_knee_degrees: 180, right_knee_degrees: 180, hip_height_pct: 100, knee_spacing_pct: 100 } as const;
  const capturedTimestamps = new Set(frames.map(frame=>frame.timestamp_ms));
  if (!Array.isArray(result?.samples) || result.samples.length !== frames.length || !Array.isArray(result.repetition_timestamps_ms)
    || ((movement !== 'squat' || view !== 'side') && result.repetition_timestamps_ms.length > 0)
    || result.repetition_timestamps_ms.some((value,index) => !Number.isInteger(value) || value < 0 || value > 30000 || !capturedTimestamps.has(value) || (index > 0 && value <= result.repetition_timestamps_ms[index-1]))
    || result.samples.some((sample, index) => !sample || sample.timestamp_ms !== frames[index].timestamp_ms || !sample.values ||
      Object.entries(limits).some(([key, max]) => {
        const value = sample.values[key as keyof typeof limits];
        return value !== null && (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > max);
      })) || (usePhases && !validSquatPhases(result as SquatReplay))) {
    throw new Error('Measurement service returned an incomplete report.');
  }
  return result;
}

export function emitVoiceCue(
  cueId: string,
  text: string,
  priority: 'routine' | 'urgent' = 'routine',
) {
  window.dispatchEvent(
    new CustomEvent('safemove:voice-cue', {
      detail: { cueId, text, priority },
    }),
  );
}

export function stopVoiceCues() {
  window.dispatchEvent(new Event('safemove:voice-stop'));
}

export function emitAssessmentComplete(
  assessmentId: string,
  sessionId: string,
  movement: Movement,
) {
  window.dispatchEvent(
    new CustomEvent('safemove:assessment-complete', {
      detail: { assessment_id: assessmentId, session_id: sessionId, movement },
    }),
  );
}

export async function persistDiscomfortStop(
  getToken?: TokenProvider,
): Promise<'local' | 'accepted' | 'unconfirmed'> {
  const token = getToken?.();
  if (!token) return 'local';
  const headers = {
    Authorization: `Bearer ${token}`,
    'Content-Type': 'application/json',
  };
  try {
    const response = await fetch('/api/safety/check', {
      method: 'POST',
      headers,
      body: JSON.stringify({
        has_current_symptoms: true,
        professional_clearance: { status: 'unknown' },
        // A discomfort stop does not establish intensity, onset or red-flag answers.
        current_symptoms: [],
        red_flags: {},
      }),
      signal: AbortSignal.timeout(4000),
    });
    if (!response.ok || getToken?.() !== token) return 'unconfirmed';
    const decision = await response.json() as { status?: string };
    return decision.status === 'consult' || decision.status === 'urgent' ? 'accepted' : 'unconfirmed';
  } catch {
    return 'unconfirmed';
  }
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function toAssessmentUuid(sessionId: string): string {
  const trimmed = sessionId.trim();
  if (UUID_RE.test(trimmed)) return trimmed.toLowerCase();
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  let h3 = 0x85ebca6b;
  let h4 = 0xc2b2ae35;
  for (let i = 0; i < trimmed.length; i += 1) {
    const c = trimmed.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 0x01000193) >>> 0;
    h2 = Math.imul(h2 ^ (c + i), 0x85ebca6b) >>> 0;
    h3 = Math.imul(h3 ^ (c * 31), 0xc2b2ae35) >>> 0;
    h4 = Math.imul(h4 ^ (c ^ 0x5a), 0x27d4eb2f) >>> 0;
  }
  const hex = [h1, h2, h3, h4].map((n) => n.toString(16).padStart(8, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

export interface SignedInProfileSummary {
  age: number;
  classification: 'athlete' | 'non_athlete';
  primary_sport: string | null;
  training_days_per_week: number;
  training_experience?: OnboardingDraft['trainingExperience'];
  activity_level?: OnboardingDraft['activityLevel'];
  fitness_goals: string[];
  sport_dna?: {
    status: string;
    message: string;
    candidates: Array<{ movement: Movement; explanation: string }>;
  };
}

export async function fetchSignedInProfile(
  getToken?: TokenProvider,
  signal?: AbortSignal,
): Promise<SignedInProfileSummary | null> {
  const token = getToken?.();
  if (!token) return null;
  try {
    const response = await fetch('/api/profile', {
      method: 'GET',
      headers: { Authorization: `Bearer ${token}` },
      signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(5000)]) : AbortSignal.timeout(5000),
    });
    if (!response.ok || getToken?.() !== token || signal?.aborted) return null;
    const profile = await response.json() as SignedInProfileSummary;
    if (!profile || !Number.isInteger(profile.age) || profile.age < 1 || profile.age > 120 || !['athlete','non_athlete'].includes(profile.classification) || !Number.isInteger(profile.training_days_per_week) || profile.training_days_per_week < 0 || profile.training_days_per_week > 7 || !Array.isArray(profile.fitness_goals) || !profile.fitness_goals.every(goal => typeof goal === 'string')) return null;
    return getToken?.() === token && !signal?.aborted ? profile : null;
  } catch {
    return null;
  }
}

export async function reviewCapturedReplay(
  samples: readonly ReplaySample[],
  signal?: AbortSignal,
): Promise<ReplayReview | null> {
  if (samples.length < 2) return null;
  try {
    const response = await fetch('/api/replay/review', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ samples }),
      signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(6000)]) : AbortSignal.timeout(6000),
    });
    if (!response.ok) return null;
    return (await response.json()) as ReplayReview;
  } catch {
    return null;
  }
}

export async function fetchAssessmentPdf(
  reportId: string,
  getToken?: TokenProvider,
  signal?: AbortSignal,
): Promise<{ ok: false; message: string } | { ok: true; blob: Blob }> {
  const token = getToken?.();
  if (!token) {
    return { ok: false, message: 'Sign in to download the PDF report.' };
  }

  try {
    const response = await fetch(`/api/report/${encodeURIComponent(reportId)}/pdf`, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${token}`,
      },
      cache: 'no-store',
      signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(10000)]) : AbortSignal.timeout(10000),
    });

    if (!response.ok) {
      let detail = `PDF report unavailable (${response.status}).`;
      try {
        const errBody = (await response.json()) as { message?: string; detail?: string };
        if (typeof errBody.message === 'string' && errBody.message.trim()) {
          detail = errBody.message;
        } else if (typeof errBody.detail === 'string' && errBody.detail.trim()) {
          detail = errBody.detail;
        }
      } catch {
        // Keep status-based fallback message
      }
      return { ok: false, message: detail };
    }

    if (getToken?.() !== token) return { ok: false, message: 'Account changed before the report could be downloaded.' };
    if (response.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'application/pdf') return { ok: false, message: 'The report service did not return a PDF.' };
    const blob = await response.blob();
    const signature = new Uint8Array(await blob.slice(0, 4).arrayBuffer());
    if (signature.length !== 4 || signature[0] !== 37 || signature[1] !== 80 || signature[2] !== 68 || signature[3] !== 70) return { ok: false, message: 'The report file is not a valid PDF response.' };
    if (getToken?.() !== token) return { ok: false, message: 'Account changed before the report could be downloaded.' };
    return { ok: true, blob };
  } catch {
    return { ok: false, message: 'Unable to reach the report service. Please retry.' };
  }
}

export async function downloadAssessmentPdf(
  reportId: string,
  getToken?: TokenProvider,
  signal?: AbortSignal,
): Promise<{ ok: boolean; message: string }> {
  const token = getToken?.();
  const result = await fetchAssessmentPdf(reportId, getToken, signal);
  if (!result.ok) return result;
  if (signal?.aborted || getToken?.() !== token) return { ok:false, message:'Download cancelled.' };
  const { blob } = result;
  try {
    const filename = `safemove-report-${reportId}.pdf`;
    if (typeof document !== 'undefined' && typeof URL.createObjectURL === 'function') {
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = filename;
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    }

    return { ok: true, message: `Downloaded ${filename}.` };
  } catch {
    return { ok: false, message: 'Unable to reach the report service. Please retry.' };
  }
}
