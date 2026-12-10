import type {
  Movement,
  ProgressEntry,
  SafetyAlert,
  SafetyDecision,
  SafetyStatus,
} from '../../types/contracts.ts';
import type { LocalFinding } from '../assessment/p3Types.ts';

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

export interface NormalizedProgressSession {
  sessionId: string;
  movementLabel: string;
  safetyStatus: string;
  detailLabel: string;
  dateLabel: string;
}

export interface NormalizedAlertItem {
  id: string;
  severity: 'urgent' | 'consult' | 'caution';
  message: string;
  action: string;
  createdAt: string;
  acknowledged: boolean;
}

export interface NormalizedPainTrend {
  region: string;
  status: string;
  change: number | null;
  spanDays: number;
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
  const referralMessage =
    decision.escalation_message ||
    decision.explanation ||
    'Consult a qualified clinician before continuing.';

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
    repsLabel:
      typeof params.reps === 'number' && params.movement === 'squat'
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

export function normalizeProgressPayload(raw: unknown): {
  sessions: NormalizedProgressSession[];
  practiceSummary: string | null;
  interpretation: string | null;
} {
  if (!raw || typeof raw !== 'object') {
    return { sessions: [], practiceSummary: null, interpretation: null };
  }
  const obj = raw as Record<string, unknown>;

  if (Array.isArray(obj.assessments)) {
    const sessions: NormalizedProgressSession[] = obj.assessments.map((entry) => {
      const e = entry as {
        assessment?: {
          session_id?: string;
          completed_at?: string;
          safety_status?: string;
          movements?: Array<{ movement?: string; score?: number | null }>;
        };
        comparisons?: Array<{ status?: string; score_difference?: number | null }>;
      };
      const a = e.assessment;
      const mv = a?.movements?.[0];
      const comp = e.comparisons?.[0];
      const scoreDiff =
        typeof comp?.score_difference === 'number'
          ? `${comp.score_difference > 0 ? '+' : ''}${comp.score_difference.toFixed(1)} pts`
          : typeof mv?.score === 'number'
            ? `Quality ${mv.score}%`
            : comp?.status || 'Recorded';
      return {
        sessionId: a?.session_id || 'session',
        movementLabel: mv?.movement || 'assessment',
        safetyStatus: a?.safety_status || 'eligible',
        detailLabel: scoreDiff,
        dateLabel: (a?.completed_at || '').slice(0, 10),
      };
    });

    const adherence = obj.practice_adherence as
      | { logged_sessions?: number; mean_completion_percent?: number | null }
      | undefined;
    const practiceSummary =
      adherence && typeof adherence.logged_sessions === 'number'
        ? `${adherence.logged_sessions} practice logs${typeof adherence.mean_completion_percent === 'number' ? ` · ${adherence.mean_completion_percent.toFixed(0)}% avg` : ''}`
        : null;

    return {
      sessions,
      practiceSummary,
      interpretation: typeof obj.interpretation === 'string' ? obj.interpretation : null,
    };
  }

  if (Array.isArray(obj.items)) {
    const entries = obj.items as ProgressEntry[];
    return {
      sessions: entries.map((entry) => ({
        sessionId: entry.session_id,
        movementLabel: entry.movement,
        safetyStatus: entry.safety_status,
        detailLabel: formatProgressDelta(entry),
        dateLabel: entry.measured_at.slice(0, 10),
      })),
      practiceSummary: null,
      interpretation: null,
    };
  }

  return { sessions: [], practiceSummary: null, interpretation: null };
}

export function normalizeAlertsPayload(raw: unknown): NormalizedAlertItem[] {
  if (!raw || typeof raw !== 'object') return [];
  const obj = raw as Record<string, unknown>;

  if (Array.isArray(obj.alerts)) {
    const items: NormalizedAlertItem[] = obj.alerts.map((a) => {
      const alert = a as {
        id: string;
        severity: 'urgent' | 'consult' | 'caution';
        source?: string;
        reason_codes?: string[];
        created_at?: string;
        recommended_next_action?: string;
        acknowledged_at?: string | null;
      };
      const codeSummary = Array.isArray(alert.reason_codes) && alert.reason_codes.length
        ? alert.reason_codes.join(', ').replace(/_/g, ' ')
        : alert.source || 'safety alert';
      return {
        id: alert.id,
        severity: alert.severity,
        message: codeSummary,
        action: alert.recommended_next_action || 'Review before continuing.',
        createdAt: alert.created_at || '',
        acknowledged: Boolean(alert.acknowledged_at),
      };
    });
    return items.sort((a, b) => {
      const rankDiff = ALERT_RANK[a.severity] - ALERT_RANK[b.severity];
      return rankDiff !== 0 ? rankDiff : b.createdAt.localeCompare(a.createdAt);
    });
  }

  if (Array.isArray(obj.items)) {
    return sortAlertsBySeverityAndDate(obj.items as SafetyAlert[]).map((a) => ({
      id: a.id,
      severity: a.severity,
      message: a.message,
      action: a.action,
      createdAt: a.created_at,
      acknowledged: false,
    }));
  }

  return [];
}

export function normalizePainTrendsPayload(raw: unknown): NormalizedPainTrend[] {
  if (!raw || typeof raw !== 'object') return [];
  const obj = raw as { trends?: Array<{ region?: string; status?: string; change?: number | null; span_days?: number }> };
  if (!Array.isArray(obj.trends)) return [];
  return obj.trends.map((t) => ({
    region: (t.region || 'other').replace(/_/g, ' '),
    status: (t.status || 'insufficient_data').replace(/_/g, ' '),
    change: typeof t.change === 'number' ? t.change : null,
    spanDays: typeof t.span_days === 'number' ? t.span_days : 0,
  }));
}

export function toCoachFindingCode(code: string): string {
  const lower = code.toLowerCase();
  if (lower.includes('asym')) return 'bilateral_asymmetry';
  if (lower.includes('instab') || lower.includes('wobble')) return 'movement_instability';
  if (lower.includes('range') || lower.includes('depth') || lower.includes('flexion')) {
    return 'limited_range_of_motion';
  }
  if (lower.includes('inconsist')) return 'repetition_inconsistency';
  if (lower.includes('deterior')) return 'movement_deterioration';
  return 'movement_control_deviation';
}

export function buildGuidanceRequest(params: {
  movement: Movement;
  reps?: number;
  qualityPct?: number | null;
  findings?: LocalFinding[];
  safetyIntake?: Record<string, unknown>;
  language?: 'en' | 'es';
}) {
  const confidence =
    typeof params.qualityPct === 'number' && Number.isFinite(params.qualityPct)
      ? Math.max(0, Math.min(1, Number((params.qualityPct / 100).toFixed(2))))
      : 0.8;
  const mappedFindings =
    params.findings && params.findings.length > 0
      ? params.findings.slice(0, 10).map((f) => ({
          code: toCoachFindingCode(f.code),
          confidence,
        }))
      : [{ code: 'movement_control_deviation', confidence }];

  return {
    analysis: {
      movement: params.movement,
      reps: typeof params.reps === 'number' ? Math.max(0, Math.round(params.reps)) : 1,
      confidence,
      status: 'measured',
      findings: mappedFindings,
    },
    safety_intake: params.safetyIntake ?? {
      injury_history_confirmed: true,
      has_current_symptoms: false,
      current_symptoms: [],
      professional_clearance: { status: 'not_required' },
      red_flags: {
        chest_pain: false,
        difficulty_breathing: false,
        fainting_or_loss_of_consciousness: false,
        new_numbness_or_weakness: false,
        unable_to_bear_weight: false,
      },
    },
    ...(params.language ? { language: params.language } : {}),
  };
}
