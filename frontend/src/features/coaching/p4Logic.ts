import type {
  Movement,
  ProgressEntry,
  SafetyAlert,
  SafetyDecision,
  SafetyStatus,
} from '../../types/contracts.ts';

export interface AccountSafetyDecision {
  status: SafetyStatus;
  explanation: string;
  escalation_message: string | null;
  allowed_movements: string[];
}

export interface LocalSessionSummary {
  assessmentId: string;
  sessionId: string;
  movement: Movement;
  repsLabel: string;
  qualityLabel: string;
  statusLabel: string;
}

const VALID_MOVEMENTS: Movement[] = ['squat', 'lunge', 'running', 'jump', 'deadlift'];

export function isValidMovement(value: string): value is Movement {
  return (VALID_MOVEMENTS as string[]).includes(value);
}

export function toContractSafetyDecision(
  decision: AccountSafetyDecision,
  sessionId: string | null = null,
): SafetyDecision {
  const now = new Date().toISOString();
  const permitted = decision.allowed_movements.filter(isValidMovement);
  const restricted = VALID_MOVEMENTS.filter((m) => !permitted.includes(m));
  const reasons = decision.explanation ? [decision.explanation] : [];
  const referralMessage = decision.escalation_message || decision.explanation || 'Consult a qualified clinician before continuing.';

  if (decision.status === 'urgent') {
    return {
      id: `account-safety-${Date.now()}`,
      status: 'urgent',
      assessed_at: now,
      session_id: sessionId,
      permitted_movements: [],
      restricted_movements: VALID_MOVEMENTS,
      restrictions: [{ movement: null, kind: 'seek_review', reason: referralMessage }],
      reasons,
      referral: { urgency: 'urgent', message: referralMessage },
      alert: {
        id: `account-alert-${Date.now()}`,
        created_at: now,
        severity: 'urgent',
        message: decision.explanation || 'Urgent safety review required.',
        action: referralMessage,
        session_id: sessionId,
        data_mode: 'real',
      },
      critical_information_complete: true,
      data_mode: 'real',
    };
  }

  if (decision.status === 'consult') {
    return {
      id: `account-safety-${Date.now()}`,
      status: 'consult',
      assessed_at: now,
      session_id: sessionId,
      permitted_movements: [],
      restricted_movements: VALID_MOVEMENTS,
      restrictions: [{ movement: null, kind: 'pause', reason: referralMessage }],
      reasons,
      referral: { urgency: 'routine', message: referralMessage },
      alert: null,
      critical_information_complete: true,
      data_mode: 'real',
    };
  }

  return {
    id: `account-safety-${Date.now()}`,
    status: decision.status,
    assessed_at: now,
    session_id: sessionId,
    permitted_movements: permitted.length > 0 ? permitted : VALID_MOVEMENTS,
    restricted_movements: permitted.length > 0 ? restricted : [],
    restrictions: [],
    reasons,
    referral: decision.escalation_message
      ? { urgency: 'routine', message: decision.escalation_message }
      : null,
    alert: null,
    critical_information_complete: true,
    data_mode: 'real',
  };
}

export function buildLocalSessionSummary(params: {
  assessmentId: string;
  sessionId: string;
  movement: Movement;
  reps?: number;
  qualityPct?: number | null;
}): LocalSessionSummary {
  return {
    assessmentId: params.assessmentId,
    sessionId: params.sessionId,
    movement: params.movement,
    repsLabel: typeof params.reps === 'number' && params.movement === 'squat'
      ? `${params.reps} reps`
      : 'Captured',
    qualityLabel: typeof params.qualityPct === 'number' ? `${params.qualityPct}%` : '—',
    statusLabel: 'On-device session',
  };
}

export function formatProgressDelta(entry: ProgressEntry): string {
  const comp = entry.comparison;
  if (!comp) return 'Baseline session';
  const parts: string[] = [];
  if (typeof comp.score_point_change === 'number') {
    const sign = comp.score_point_change > 0 ? '+' : '';
    parts.push(`${sign}${comp.score_point_change} pts`);
  }
  if (typeof comp.percent_change === 'number') {
    const sign = comp.percent_change > 0 ? '+' : '';
    parts.push(`${sign}${comp.percent_change.toFixed(1)}%`);
  }
  return parts.length > 0 ? parts.join(' · ') : 'Comparison recorded';
}

const ALERT_RANK: Record<SafetyAlert['severity'], number> = {
  urgent: 0,
  consult: 1,
  caution: 2,
};

export function sortAlertsBySeverityAndDate(alerts: SafetyAlert[]): SafetyAlert[] {
  return [...alerts].sort((a, b) => {
    const rankDiff = ALERT_RANK[a.severity] - ALERT_RANK[b.severity];
    if (rankDiff !== 0) return rankDiff;
    return b.created_at.localeCompare(a.created_at);
  });
}
