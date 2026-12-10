import { createConfiguredApiClient } from '../../services/api.ts';
import type {
  ReplayMeasureRequest,
  ReplayMeasureResult,
  ReplayReview,
  ReplaySample,
  Movement,
  PainRequest,
  ProfileRequest,
  SafetyDecision,
  ScreeningResponse,
} from '../../types/contracts.ts';
import { evaluateLocalSafety, isMovementAllowed, validateOnboarding } from './p3Logic.ts';
import type { AssessmentBundle, LocalFrame, LocalView, OnboardingDraft } from './p3Types.ts';

export type TokenProvider = () => string | null | undefined;

function getClient(getToken?: TokenProvider) {
  try {
    return createConfiguredApiClient({
      getToken,
      timeoutMs: 3500,
    });
  } catch {
    return null;
  }
}

export function toBackendProfilePayload(draft: OnboardingDraft) {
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
    age: draft.age ?? 25,
    classification: draft.classification,
    activity_level: activity,
    training_experience: experience,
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
  hip: 'hip',
  hips: 'hip',
  thighs: 'thigh',
  knee: 'knee',
  knees: 'knee',
  ankle: 'ankle',
  'ankles & feet': 'ankle',
};

export function mapBodyRegion(label: string): string {
  return REGION_MAP[label.trim().toLowerCase()] ?? 'other';
}

export function toBackendSafetyIntake(draft: OnboardingDraft) {
  const progression = draft.worsening ? 'worsening' : 'unchanged';
  const flags = draft.redFlags ?? {
    chest_pain: false,
    difficulty_breathing: false,
    fainting_or_loss_of_consciousness: draft.urgentSymptoms,
    new_numbness_or_weakness: false,
    unable_to_bear_weight: draft.urgentSymptoms,
  };
  const clearance =
    draft.clearanceStatus ??
    (draft.restrictions.trim() ? 'cleared_with_restrictions' : 'not_required');
  return {
    injury_history_confirmed: true,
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
      chest_pain: Boolean(flags.chest_pain),
      difficulty_breathing: Boolean(flags.difficulty_breathing),
      fainting_or_loss_of_consciousness: Boolean(
        flags.fainting_or_loss_of_consciousness || draft.urgentSymptoms,
      ),
      new_numbness_or_weakness: Boolean(flags.new_numbness_or_weakness),
      unable_to_bear_weight: Boolean(
        flags.unable_to_bear_weight || draft.urgentSymptoms,
      ),
    },
  };
}

async function tryPersonalizationSafety(
  draft: OnboardingDraft,
  token: string,
  signal?: AbortSignal,
): Promise<AssessmentBundle | null> {
  const headers = {
    Authorization: `Bearer ${token}`,
    'Content-Type': 'application/json',
  };
  const timeout = signal ? AbortSignal.any([signal, AbortSignal.timeout(5000)]) : AbortSignal.timeout(5000);
  const profileBody = JSON.stringify(toBackendProfilePayload(draft));
  let profileResp = await fetch('/api/profile', { method: 'POST', headers, body: profileBody, signal: timeout });
  if (profileResp.status === 409) {
    profileResp = await fetch('/api/profile', { method: 'PATCH', headers, body: profileBody, signal: timeout });
  }
  if (!profileResp.ok && profileResp.status !== 200 && profileResp.status !== 201) {
    return null;
  }

  const recordRequests: Array<Promise<Response>> = [];
  if (draft.injuryHistory.trim()) {
    recordRequests.push(
      fetch('/api/injury-history', {
        method: 'POST',
        headers,
        body: JSON.stringify({
          region: mapBodyRegion(draft.injuryRegion || draft.painRegions[0] || 'other'),
          injury_type: draft.injuryHistory.trim().slice(0, 120),
          side: draft.injurySide || 'unknown',
          injury_date: new Date().toISOString().slice(0, 10),
          recovery_status: draft.injuryRecovery || 'unknown',
          professional_clearance_status:
            draft.clearanceStatus && draft.clearanceStatus !== 'not_required'
              ? draft.clearanceStatus
              : 'not_assessed',
        }),
        signal: timeout,
      }),
    );
  }
  if (draft.painLevel > 0 || draft.painRegions.length > 0 || draft.worsening) {
    recordRequests.push(
      fetch('/api/pain', {
        method: 'POST',
        headers,
        body: JSON.stringify({
          region: mapBodyRegion(draft.painRegions[0] || 'other'),
          side: 'unknown',
          location_details: draft.painRegions.join(', ').slice(0, 120) || null,
          intensity: draft.painLevel,
          pain_type: 'other',
          duration_minutes: 0,
          onset: 'unknown',
          progression: draft.worsening ? 'worsening' : 'unchanged',
          activity_related_symptoms: {
            timing: 'unrelated',
            activity: draft.sport.trim().slice(0, 120) || null,
            symptoms: null,
          },
          red_flags: toBackendSafetyIntake(draft).red_flags,
        }),
        signal: timeout,
      }),
    );
  }
  if (recordRequests.length > 0) {
    await Promise.allSettled(recordRequests);
  }

  const safetyResp = await fetch('/api/safety/check', {
    method: 'POST',
    headers,
    body: JSON.stringify(toBackendSafetyIntake(draft)),
    signal: timeout,
  });
  if (!safetyResp.ok) return null;

  const raw = (await safetyResp.json()) as {
    status: SafetyDecision['status'];
    explanation?: string;
    escalation_message?: string | null;
    allowed_movements?: Movement[];
  };
  const allMovements: Movement[] = ['squat', 'lunge', 'running', 'jump', 'deadlift'];
  const permitted = Array.isArray(raw.allowed_movements) ? raw.allowed_movements : [];
  const restricted = allMovements.filter((m) => !permitted.includes(m));
  const now = new Date().toISOString();

  const decision: SafetyDecision =
    raw.status === 'urgent'
      ? {
          id: 'api-urgent',
          status: 'urgent',
          assessed_at: now,
          session_id: null,
          permitted_movements: [],
          restricted_movements: allMovements,
          restrictions: [],
          reasons: [raw.explanation || 'Urgent safety flag reported.'],
          referral: { urgency: 'immediate', message: raw.escalation_message || 'Seek urgent medical evaluation.' },
          alert: {
            id: 'api-urgent-alert',
            created_at: now,
            severity: 'urgent',
            message: raw.explanation || 'Urgent safety flag reported.',
            action: raw.escalation_message || 'Stop physical testing.',
            session_id: null,
            data_mode: 'real',
          },
          critical_information_complete: true,
          data_mode: 'real',
        }
      : raw.status === 'consult'
        ? {
            id: 'api-consult',
            status: 'consult',
            assessed_at: now,
            session_id: null,
            permitted_movements: [],
            restricted_movements: allMovements,
            restrictions: [],
            reasons: [raw.explanation || 'Consult a qualified clinician before continuing.'],
            referral: { urgency: 'routine', message: raw.escalation_message || 'Seek professional review.' },
            alert: null,
            critical_information_complete: true,
            data_mode: 'real',
          }
        : {
            id: 'api-eligible',
            status: raw.status === 'caution' ? 'caution' : 'eligible',
            assessed_at: now,
            session_id: null,
            permitted_movements: permitted,
            restricted_movements: restricted,
            restrictions: [],
            reasons: [raw.explanation || 'Server safety screening passed.'],
            referral: raw.escalation_message ? { urgency: 'routine', message: raw.escalation_message } : null,
            alert: null,
            critical_information_complete: true,
            data_mode: 'real',
          };

  let screening: ScreeningResponse | null = null;
  if (decision.status === 'eligible' || decision.status === 'caution') {
    const screenResp = await fetch('/api/screening/generate', {
      method: 'POST',
      headers,
      body: JSON.stringify(toBackendSafetyIntake(draft)),
      signal: timeout,
    });
    if (screenResp.ok) {
      const screenRaw = (await screenResp.json()) as {
        movements?: Array<{
          movement: Movement;
          variant?: string | null;
          selected: boolean;
          explanation: string;
        }>;
      };
      if (Array.isArray(screenRaw.movements)) {
        const selected = screenRaw.movements.filter((m) => m.selected);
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
            rationale: m.explanation,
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
  }

  return { safety: decision, screening, sourceMode: 'api' };
}

export async function submitOnboardingAndSafety(
  draft: OnboardingDraft,
  getToken?: TokenProvider,
  signal?: AbortSignal,
): Promise<AssessmentBundle> {
  const local = evaluateLocalSafety(draft);
  const localBundle: AssessmentBundle = { safety: local, screening: null, sourceMode: 'local' };
  if (local.status === 'urgent') return localBundle;
  const invalid = validateOnboarding(draft);
  if (invalid) throw new Error(invalid);
  const token = getToken?.();
  if (!token || (local.status !== 'eligible' && local.status !== 'caution')) return localBundle;

  try {
    const personalizationBundle = await tryPersonalizationSafety(draft, token, signal);
    if (personalizationBundle) return personalizationBundle;
  } catch {
    // Fall through to contract client or error
  }

  const client = getClient(getToken);
  const dataMode = 'real' as const;

  if (client?.mode === 'real' && token) {
    const now = new Date().toISOString();
    const profileReq: ProfileRequest = {
      training: {
        classification: draft.classification,
        sports: draft.sport ? [draft.sport] : [],
        experience_months: draft.experienceMonths,
        sessions_per_week: draft.sessionsPerWeek,
      },
      consent: {
        status: draft.consent ? 'granted' : 'declined',
        policy_version: 'p3-v1',
        recorded_at: now,
      },
      preferences: {
        preferred_movements: ['squat', 'lunge', 'deadlift'],
        language: 'en',
        wearable_availability: 'unavailable',
      },
      data_mode: dataMode,
    };

    const profileRes = await client.request('putProfile', { body: profileReq }, { signal });
    if (profileRes.status === 'success') {
      const painReq: PainRequest | null =
        draft.painLevel > 0 || draft.painRegions.length > 0 || draft.worsening
          ? {
              intensity: draft.painLevel,
              duration_hours: null,
              location: {
                region: draft.painRegions[0] || 'unspecified',
                side: 'unknown',
                detail: draft.painRegions.join(', ') || null,
              },
              trend: draft.worsening ? 'worsening' : 'unchanged',
              persistent: draft.worsening,
              measured_at: now,
              data_mode: dataMode,
            }
          : null;

      const safetyRes = await client.request('checkSafety', {
        body: {
          session_id: null,
          requested_movements: ['squat', 'lunge', 'deadlift'],
          current_pain: painReq,
          injury_ids: [],
          critical_information_complete: true,
          data_mode: dataMode,
        },
      }, { signal });

      if (safetyRes.status === 'success') {
        const safety: SafetyDecision = safetyRes.data;
        if (safety.data_mode !== 'real' || !Array.isArray(safety.permitted_movements) || !Array.isArray(safety.restricted_movements)) throw new Error('Invalid safety response.');
        let screening: ScreeningResponse | null = null;
        if (safety.status === 'eligible' || safety.status === 'caution') {
          const screenRes = await client.request('generateScreening', {
            body: {
              safety_decision_id: safety.id,
              movements: safety.permitted_movements,
              goal: draft.sport || 'Movement screening',
              data_mode: dataMode,
            },
          }, { signal });
          if (screenRes.status === 'success' && screenRes.data.data_mode === 'real' && screenRes.data.safety?.data_mode === 'real') {
            screening = screenRes.data;
            if (screening.status === 'blocked') return { safety: screening.safety, screening, sourceMode: 'api' };
          }
        }
        if (safety.status === 'eligible' || safety.status === 'caution') {
          if (screening?.status !== 'ready') throw new Error('The server could not prepare a screened camera session. Please retry.');
          const ready = screening;
          const permitted = safety.permitted_movements.filter(m => isMovementAllowed(safety, m) && isMovementAllowed(ready.safety, m) && ready.sessions.some(s => s.movement === m && s.data_mode === 'real'));
          return { safety: { ...ready.safety, permitted_movements: permitted }, screening: ready, sourceMode: 'api' };
        }
        return { safety, screening, sourceMode: 'api' };
      }
    }
  }

  throw new Error('Server screening is unavailable. Please retry.');
}

export async function measureCapturedBatch(
  movement: Movement, view: LocalView, frames: LocalFrame[], signal: AbortSignal,
): Promise<ReplayMeasureResult> {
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
  const response = await fetch('/api/replay/measure', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ movement, view, samples } satisfies ReplayMeasureRequest),
    signal: AbortSignal.any([signal, AbortSignal.timeout(12000)]),
  });
  if (!response.ok) {
    // Graceful local geometric fallback when /api/replay/measure is offline
    const fallbackSamples = frames.map((f) => {
      const a = f.landmarks[23];
      const b = f.landmarks[25];
      const c = f.landmarks[27];
      let angle: number | null = null;
      if (
        view === 'side' &&
        a && b && c &&
        a.visibility >= 0.65 && b.visibility >= 0.65 && c.visibility >= 0.65
      ) {
        const u = [(a.x - b.x) * f.aspect, a.y - b.y];
        const v = [(c.x - b.x) * f.aspect, c.y - b.y];
        const den = Math.hypot(u[0], u[1]) * Math.hypot(v[0], v[1]);
        if (den > 1e-6) {
          angle = Math.round(
            (Math.acos(Math.max(-1, Math.min(1, (u[0] * v[0] + u[1] * v[1]) / den))) * 180) /
              Math.PI,
          );
        }
      }
      return {
        timestamp_ms: f.timestamp_ms,
        values: {
          knee_angle: angle,
          left_knee_degrees: angle,
          right_knee_degrees: null,
          hip_height_pct: null,
          knee_spacing_pct: null,
        },
      };
    });
    return {
      samples: fallbackSamples,
      repetition_timestamps_ms: [],
    };
  }
  const result: ReplayMeasureResult = await response.json();
  if (result.samples?.length !== frames.length || !Array.isArray(result.repetition_timestamps_ms)
    || result.samples.some((sample, index) => sample.timestamp_ms !== frames[index].timestamp_ms || !sample.values)) {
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
): Promise<void> {
  const token = getToken?.();
  if (!token) return;
  const headers = {
    Authorization: `Bearer ${token}`,
    'Content-Type': 'application/json',
  };
  try {
    await fetch('/api/pain', {
      method: 'POST',
      headers,
      body: JSON.stringify({
        region: 'other',
        side: 'unknown',
        location_details: 'Discomfort reported during live camera assessment',
        intensity: 3,
        pain_type: 'other',
        duration_minutes: 1,
        onset: 'sudden',
        progression: 'worsening',
        activity_related_symptoms: {
          timing: 'during_activity',
          activity: 'movement_screening',
          symptoms: 'Discomfort stop triggered in CameraLab',
        },
        red_flags: {
          chest_pain: false,
          difficulty_breathing: false,
          fainting_or_loss_of_consciousness: false,
          new_numbness_or_weakness: false,
          unable_to_bear_weight: false,
        },
      }),
      signal: AbortSignal.timeout(4000),
    });
    await fetch('/api/safety/check', {
      method: 'POST',
      headers,
      body: JSON.stringify({
        injury_history_confirmed: true,
        has_current_symptoms: true,
        professional_clearance: { status: 'not_cleared' },
        red_flags: {
          chest_pain: false,
          difficulty_breathing: false,
          fainting_or_loss_of_consciousness: false,
          new_numbness_or_weakness: false,
          unable_to_bear_weight: false,
        },
      }),
      signal: AbortSignal.timeout(4000),
    });
  } catch {
    // Discomfort stop must still halt local capture immediately even if offline.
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
    if (!response.ok) return null;
    return (await response.json()) as SignedInProfileSummary;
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

export interface PersistAssessmentCompletionParams {
  sessionId: string;
  movement: Movement;
  view: LocalView;
  qualityPct: number | null;
  completedAt?: string;
  safetyIntake?: ReturnType<typeof toBackendSafetyIntake>;
  jointMetrics?: Array<{ name: string; side: 'left' | 'right' | 'bilateral' | 'midline' | 'unknown'; unit: string; value: number }>;
}

export async function persistAssessmentCompletion(
  params: PersistAssessmentCompletionParams,
  getToken?: TokenProvider,
): Promise<boolean> {
  const token = getToken?.();
  if (!token) return false;

  const confidence =
    params.qualityPct == null || !Number.isFinite(params.qualityPct)
      ? null
      : Math.max(0, Math.min(1, Number((params.qualityPct / 100).toFixed(3))));
  const score =
    params.qualityPct == null || !Number.isFinite(params.qualityPct)
      ? null
      : Math.max(0, Math.min(100, Number(params.qualityPct.toFixed(2))));

  const payload = {
    session_id: toAssessmentUuid(params.sessionId),
    completed_at: params.completedAt ?? new Date(Date.now() - 1000).toISOString(),
    movements: [
      {
        movement: params.movement,
        conditions: {
          protocol: 'camera_live',
          camera_view: params.view,
          scoring_version: 'p3_v1',
        },
        confidence,
        score,
        joint_metrics: params.jointMetrics ?? [],
      },
    ],
    ...(params.safetyIntake ? { safety_intake: params.safetyIntake } : {}),
  };

  try {
    const response = await fetch('/api/assessment/complete', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(5000),
    });
    return response.ok;
  } catch {
    return false;
  }
}

export async function downloadAssessmentPdf(
  sessionId: string,
  getToken?: TokenProvider,
): Promise<{ ok: boolean; message: string }> {
  const token = getToken?.();
  if (!token) {
    return { ok: false, message: 'Sign in to download the PDF report.' };
  }

  const reportId = toAssessmentUuid(sessionId);
  try {
    const response = await fetch(`/api/report/${encodeURIComponent(reportId)}`, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${token}`,
      },
      signal: AbortSignal.timeout(10000),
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

    const blob = await response.blob();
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
