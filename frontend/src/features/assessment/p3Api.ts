import { createConfiguredApiClient } from '../../services/api.ts';
import type {
  AnalysisResponse,
  Movement,
  PainRequest,
  ProfileRequest,
  SafetyDecision,
  ScreeningResponse,
} from '../../types/contracts.ts';
import { evaluateLocalSafety, toContractLandmarkFrames } from './p3Logic.ts';
import type { AssessmentBundle, LocalFrame, LocalView, OnboardingDraft } from './p3Types.ts';

function getClient() {
  try {
    return createConfiguredApiClient({
      getToken: () => null,
      timeoutMs: 3500,
    });
  } catch {
    return null;
  }
}

export async function submitOnboardingAndSafety(
  draft: OnboardingDraft,
): Promise<AssessmentBundle> {
  const client = getClient();
  const dataMode = 'synthetic' as const;

  if (client && client.mode === 'mock') {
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

    const profileRes = await client.request('putProfile', { body: profileReq });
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
      });

      if (safetyRes.status === 'success') {
        const safety: SafetyDecision = safetyRes.data;
        let screening: ScreeningResponse | null = null;
        if (safety.status === 'eligible' || safety.status === 'caution') {
          const screenRes = await client.request('generateScreening', {
            body: {
              safety_decision_id: safety.id,
              movements: safety.permitted_movements,
              goal: draft.sport || 'Movement screening',
              data_mode: dataMode,
            },
          });
          if (screenRes.status === 'success') {
            screening = screenRes.data;
          }
        }
        return { safety, screening, sourceMode: 'api' };
      }
    }
  }

  // Fallback to conservative local synthetic safety evaluation
  const safety = evaluateLocalSafety(draft);
  return {
    safety,
    screening: null,
    sourceMode: 'synthetic_fallback',
  };
}

export async function analyzeCapturedBatch(
  sessionId: string,
  movement: Movement,
  view: LocalView,
  frames: LocalFrame[],
  signal?: AbortSignal,
): Promise<AnalysisResponse | null> {
  const client = getClient();
  if (!client || client.mode !== 'mock' || frames.length === 0) {
    return null;
  }
  const res = await client.request(
    'analyzeMovement',
    {
      body: {
        session_id: sessionId,
        movement,
        frames: toContractLandmarkFrames(frames, view, 'synthetic'),
        baseline_id: null,
        wearable: null,
        data_mode: 'synthetic',
      },
    },
    { signal },
  );
  return res.status === 'success' ? res.data : null;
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
