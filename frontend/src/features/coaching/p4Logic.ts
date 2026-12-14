import type {
  Movement,
  ProgressEntry,
  SafetyAlert,
  SafetyDecision,
  SafetyStatus,
} from '../../types/contracts.ts';
import type { LocalFinding } from '../assessment/p3Types.ts';
import { parseTrustedGuidanceReference,type TrustedGuidanceReference } from '../assessment/trustedAssessment.ts';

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
  reportId?: string;
  movementLabel: string;
  safetyStatus: string;
  detailLabel: string;
  dateLabel: string;
  limitations?: string[];
  observations?: { movement: string; protocol?: string; details: string[] }[];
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
  points: { recordedAt: string; intensity: number }[];
  region: string;
  status: string;
  change: number | null;
  spanDays: number;
  side?: string;
  reason?: string;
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
    permitted_movements: permitted,
    restricted_movements: restricted,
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
        ? `${params.reps} ${params.reps === 1 ? 'rep' : 'reps'}`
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

function savedObservation(raw: unknown) {
  if (!raw || typeof raw !== 'object') return [];
  const row = raw as Record<string, unknown>;
  if (typeof row.movement !== 'string' || !isValidMovement(row.movement)) return [];
  const details: string[] = [];
  const text = (value: unknown) => typeof value === 'string' ? value.replaceAll('_', ' ') : '';
  if (row.abstention_reason) {
    details.push('No measurement · ' + text(row.abstention_reason));
  } else {
    const percent = (value: unknown, label: string) => {
      if (typeof value === 'number' && value >= 0 && value <= 100) details.push(label + ' · ' + value + '%');
    };
    if (typeof row.score === 'number' && row.score >= 0 && row.score <= 100) details.push('Score · ' + row.score);
    if (typeof row.confidence === 'number' && row.confidence >= 0 && row.confidence <= 1)
      percent(Math.round(row.confidence * 100), 'Confidence');
    percent(row.asymmetry_percent, 'Asymmetry');
    percent(row.repetition_consistency_percent, 'Repetition consistency');
    if (Array.isArray(row.joint_metrics)) {
      for (const metric of row.joint_metrics) {
        if (text(metric?.name) && text(metric.unit) && Number.isFinite(metric.value))
          details.push([text(metric.side), text(metric.name), metric.value, text(metric.unit)].join(' '));
      }
    }
  }
  let protocol: string | undefined;
  if (row.conditions && typeof row.conditions === 'object') {
    const c = row.conditions as Record<string, unknown>;
    protocol = typeof c.protocol === 'string' ? c.protocol.trim() || undefined : undefined;
    const setup = [text(c.camera_view), text(c.protocol), text(c.scoring_version)].filter(Boolean);
    if (setup.length) details.push('Setup · ' + setup.join(' · '));
  }
  if (row.data_mode) details.push('Source · ' + text(row.data_mode));
  return [{ movement: row.movement, protocol, details }];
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
          report_id?: string;
          completed_at?: string;
          safety_status?: string;
          movements?: Array<{ movement?: string; score?: number | null }>;
        };
        comparisons?: Array<{ movement?: string; status?: string; score_difference?: number | null; limitations?: string[] }>;
      };
      const a = e.assessment;
      const observations = Array.isArray(a?.movements) ? a.movements.flatMap(savedObservation) : [];
      const mv = a?.movements?.[0];
      const comp = e.comparisons?.find(item => item.movement === mv?.movement || (!item.movement && e.comparisons?.length === 1));
      const scoreDiff =
        (comp?.status === 'comparable' || comp?.status === 'partial') && typeof comp.score_difference === 'number'
          ? `${comp.score_difference > 0 ? '+' : ''}${comp.score_difference.toFixed(1)} pts`
          : typeof mv?.score === 'number'
            ? `Movement score ${mv.score}`
            : comp?.status || 'Recorded';
      return {
        sessionId: a?.session_id || '',
        reportId: a?.report_id,
        observations,
        movementLabel: observations.map(item => item.movement).join(', ') || 'assessment',
        safetyStatus: a?.safety_status || 'Unknown',
        detailLabel: observations.length > 1 ? observations.length + ' movements' : scoreDiff,
        dateLabel: a?.completed_at || "",
        limitations: comp?.limitations ?? [],
      };
    }).filter(entry => entry.sessionId).sort((a,b) => Date.parse(b.dateLabel) - Date.parse(a.dateLabel));

    const adherence = (obj.practice_activity ?? obj.practice_adherence) as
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
  const obj = raw as { trends?: Array<{ points?: unknown; region?: string; side?: string; reason_code?: string; status?: string; change?: number | null; span_days?: number }> };
  if (!Array.isArray(obj.trends)) return [];
  return obj.trends.map((t) => ({
    points: Array.isArray(t.points) ? t.points.flatMap(point =>
      typeof point?.recorded_at === 'string' && Number.isFinite(Date.parse(point.recorded_at)) &&
      Number.isInteger(point.intensity) && point.intensity >= 0 && point.intensity <= 10
        ? [{ recordedAt: String(point.recorded_at), intensity: Number(point.intensity) }] : []) : [],
    region: (t.region || 'other').replace(/_/g, ' '),
    side: t.side?.replace(/_/g, ' '),
    reason: t.reason_code?.replace(/_/g, ' '),
    status: (t.status || 'insufficient_data').replace(/_/g, ' '),
    change: typeof t.change === 'number' ? t.change : null,
    spanDays: typeof t.span_days === 'number' ? t.span_days : 0,
  }));
}

export function buildGuidanceRequest(params: {
  movement: Movement;
  reps?: number;
  qualityPct?: number | null;
  findings?: LocalFinding[];
  safetyIntake?: Record<string, unknown>;
  language?: 'en' | 'es';
  trustedReference?: TrustedGuidanceReference | null;
}) {
  // Only a trusted server capture can establish movement findings.
  const reference=parseTrustedGuidanceReference(params.trustedReference);
  return {
    safety_intake: params.safetyIntake ?? {},
    language: params.language ?? 'en',
    ...(reference??{}),
  };
}

type GuidanceEnvelope = {
  safety?: { status?: string; allowed_movements?: string[]; restricted_movements?: string[] };
  decision?: { status?: string; movement?: string | null };
};

export function permitsGuidance(data: GuidanceEnvelope, movement: Movement): boolean {
  const safety = data.safety;
  return (safety?.status === 'eligible' || safety?.status === 'caution') &&
    Array.isArray(safety.allowed_movements) && safety.allowed_movements.every(isValidMovement) && safety.allowed_movements.includes(movement) &&
    Array.isArray(safety.restricted_movements) && safety.restricted_movements.every(isValidMovement) && !safety.restricted_movements.includes(movement) &&
    data.decision?.status === 'available' && data.decision.movement === movement;
}

export function practiceCards(data: GuidanceEnvelope & { source?: string; recommendations?: unknown }, movement: Movement) {
  if (!['adaption_ai', 'deterministic_fallback', 'safe_gate'].includes(data.source ?? '')) return [];
  return verifiedPracticeCards(data, movement);
}

// The rules-only recommendations endpoint has no external provider field.
export function verifiedPracticeCards(data: GuidanceEnvelope & { recommendations?: unknown }, movement: Movement) {
  if (!permitsGuidance(data, movement) || !Array.isArray(data.recommendations)) return [];
  return data.recommendations.flatMap(row => {
    if (!row || ![row.practice_name, row.observation, row.focus, row.reason].every(text => typeof text === 'string' && text.trim())) return [];
    return [{ name: String(row.practice_name), observation: String(row.observation), focus: String(row.focus), reason: String(row.reason) }];
  });
}


export function filterSessions(sessions: NormalizedProgressSession[], movement: string, protocol: string, reportsOnly: boolean) {
  return sessions.filter(session => {
    if (reportsOnly && !session.reportId) return false;
    if (!movement && !protocol) return true;
    return session.observations?.some(item =>
      (!movement || item.movement === movement) && (!protocol || item.protocol === protocol));
  });
}
