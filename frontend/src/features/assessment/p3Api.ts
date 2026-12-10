import { createConfiguredApiClient } from '../../services/api.ts';
import type {
  AnalysisResponse,
  ForecastResponse,
  MovementAnalysis,
  Movement,
  PainRequest,
  ProfileRequest,
  SafetyDecision,
  ScreeningResponse,
} from '../../types/contracts.ts';
import { evaluateLocalSafety, isMovementAllowed, toContractLandmarkFrames, validateOnboarding } from './p3Logic.ts';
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

export async function submitOnboardingAndSafety(
  draft: OnboardingDraft,
  getToken?: TokenProvider,
  signal?: AbortSignal,
): Promise<AssessmentBundle> {
  const local = evaluateLocalSafety(draft, 'real');
  const localBundle: AssessmentBundle = { safety: local, screening: null, sourceMode: 'local' };
  if (local.status === 'urgent') return localBundle;
  const invalid = validateOnboarding(draft);
  if (invalid) throw new Error(invalid);
  if (!getToken?.() || (local.status !== 'eligible' && local.status !== 'caution')) return localBundle;
  const fallback: AssessmentBundle = { safety: evaluateLocalSafety(draft), screening: null, sourceMode: 'synthetic_fallback' };
  const client = getClient(getToken);
  const dataMode = 'real' as const;

  if (client?.mode === 'real' && getToken?.()) {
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
          if (screening?.status !== 'ready') return fallback;
          const ready = screening;
          const permitted = safety.permitted_movements.filter(m => isMovementAllowed(safety, m) && isMovementAllowed(ready.safety, m) && ready.sessions.some(s => s.movement === m && s.data_mode === 'real'));
          return { safety: { ...ready.safety, permitted_movements: permitted }, screening: ready, sourceMode: 'api' };
        }
        return { safety, screening, sourceMode: 'api' };
      }
    }
  }

  // A failed authenticated screening can only fall back to the synthetic flow.
  return fallback;
}

export async function analyzeCapturedBatch(
  sessionId: string,
  movement: Movement,
  view: LocalView,
  frames: LocalFrame[],
  signal?: AbortSignal,
  getToken?: TokenProvider,
): Promise<AnalysisResponse | null> {
  const client = getClient(getToken);
  if (!client || client.mode !== 'real' || !getToken?.() || frames.length === 0) {
    return null;
  }
  const res = await client.request(
    'analyzeMovement',
    {
      body: {
        session_id: sessionId,
        movement,
        frames: toContractLandmarkFrames(frames, view, 'real'),
        baseline_id: null,
        wearable: null,
        data_mode: 'real',
      },
    },
    { signal },
  );
  return res.status === 'success' && res.data.data_mode === 'real' && res.data.session_id === sessionId && res.data.movement === movement ? res.data : null;
}

export async function requestMovementForecast(
  analysis: MovementAnalysis,
  signal: AbortSignal,
  getToken?: TokenProvider,
): Promise<ForecastResponse | null> {
  const client = getClient(getToken);
  if (signal.aborted || client?.mode !== 'real' || analysis.data_mode !== 'real' || !getToken?.()) return null;

  const response = await client.request('predictMovement', {
    body: {
      session_id: analysis.session_id,
      analysis_id: analysis.analysis_id,
      movement: analysis.movement,
      horizon_ms: 1000,
      data_mode: 'real',
    },
  }, { signal });
  if (response.status !== 'success') return null;

  const forecast = response.data;
  if (forecast.data_mode !== 'real' || forecast.session_id !== analysis.session_id || forecast.movement !== analysis.movement) return null;
  return forecast;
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
