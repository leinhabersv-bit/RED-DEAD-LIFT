import type { Movement } from '../../types/contracts.ts';
import { currentAlertSnapshot } from '../dashboard/liveProgress.ts';

export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isUuid = (v: unknown): v is string => typeof v === 'string' && UUID_RE.test(v);
export const record = (v: unknown): Record<string, unknown> | null =>
  v !== null && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
const finite = (v: unknown, min: number, max: number): v is number =>
  typeof v === 'number' && Number.isFinite(v) && v >= min && v <= max;
const label = (v: unknown): v is string => typeof v === 'string' && v.trim().length > 0 && v.length <= 3000;

/** A shape check is not an ownership check. Only the authorized server producer may provide these references. */
export type TrustedGuidanceReference = {
  session_id: string;
  safety_decision_id: string;
  analysis_id: string;
  data_mode: 'real';
};
export function parseTrustedGuidanceReference(value: unknown): TrustedGuidanceReference | null {
  const v = record(value);
  if (
    !v ||
    v.data_mode !== 'real' ||
    !isUuid(v.session_id) ||
    !isUuid(v.safety_decision_id) ||
    !isUuid(v.analysis_id)
  )
    return null;
  return {
    session_id: v.session_id,
    safety_decision_id: v.safety_decision_id,
    analysis_id: v.analysis_id,
    data_mode: 'real',
  };
}
export type TrustedReceipt = {
  reportId: string;
  sessionId: string;
  analysisId: string;
  completedAt: string;
  status: 'measured' | 'abstained';
  score: number | null;
  confidence: number | null;
  hold: boolean;
  dualWarning: boolean;
};
export function parseCompletionReceipt(
  raw: unknown,
  reference: TrustedGuidanceReference,
  movement: Movement,
): TrustedReceipt | null {
  const v = record(raw),
    a = record(v?.assessment),
    dual = record(v?.dual_verification);
  if (
    !v ||
    !a ||
    !isUuid(v.report_id) ||
    v.report_id !== a.report_id ||
    a.session_id !== reference.session_id ||
    a.analysis_id !== reference.analysis_id ||
    !label(a.completed_at) ||
    !Number.isFinite(Date.parse(a.completed_at)) ||
    typeof a.observation_status !== 'string' ||
    !['measured', 'abstained'].includes(a.observation_status) ||
    !Array.isArray(a.movements) ||
    typeof a.safety_status !== 'string' ||
    !['eligible', 'caution', 'consult', 'urgent'].includes(a.safety_status) ||
    !Array.isArray(a.allowed_movements) ||
    !Array.isArray(v.comparisons) ||
    typeof dual?.movement_improved_with_symptom_alert !== 'boolean'
  )
    return null;
  const snapshot = currentAlertSnapshot(v);
  if (!snapshot) return null;
  const matches = a.movements.map(record).filter((m) => m?.movement === movement && m.data_mode === 'real');
  if (matches.length !== 1) return null;
  const m = matches[0]!;
  if (m.score !== null && !finite(m.score, 0, 100)) return null;
  if (m.confidence !== null && !finite(m.confidence, 0, 1)) return null;
  if (
    a.observation_status === 'abstained' &&
    (m.score !== null || (Array.isArray(m.joint_metrics) && m.joint_metrics.length > 0))
  )
    return null;
  const hold =
    a.safety_status === 'urgent' ||
    a.safety_status === 'consult' ||
    !a.allowed_movements.includes(movement) ||
    snapshot.severity === 'urgent' ||
    snapshot.severity === 'consult' ||
    dual.movement_improved_with_symptom_alert;
  return {
    reportId: v.report_id,
    sessionId: reference.session_id,
    analysisId: reference.analysis_id,
    completedAt: a.completed_at,
    status: a.observation_status as TrustedReceipt['status'],
    score: m.score as number | null,
    confidence: m.confidence as number | null,
    hold,
    dualWarning: dual.movement_improved_with_symptom_alert,
  };
}
export type ForecastView =
  | { status: 'abstained'; reason: string; confidence: number | null }
  | {
      status: 'predicted';
      confidence: number;
      horizonMs: number;
      deterioration: { explanation: string; confidence: number | null } | null;
      points: {
        offsetMs: number;
        angles: { joint: string; side: string; degrees: number | null; confidence: number | null }[];
      }[];
    };
export function parseForecastResponse(
  raw: unknown,
  reference: TrustedGuidanceReference,
  movement: Movement,
  horizonMs: number,
): ForecastView | null {
  const v = record(raw);
  if (
    !v ||
    v.session_id !== reference.session_id ||
    v.movement !== movement ||
    v.data_mode !== 'real' ||
    !isUuid(v.prediction_id) ||
    !label(v.generated_at) ||
    !Number.isFinite(Date.parse(v.generated_at)) ||
    v.horizon_ms !== horizonMs
  )
    return null;
  if (v.outcome === 'abstained')
    return label(v.reason) && (v.confidence === null || finite(v.confidence, 0, 1))
      ? { status: 'abstained', reason: v.reason, confidence: v.confidence as number | null }
      : null;
  if (
    v.outcome !== 'predicted' ||
    !finite(v.confidence, 0, 1) ||
    !Array.isArray(v.points) ||
    v.points.length === 0 ||
    v.points.length > 1000
  )
    return null;
  const points: Extract<ForecastView, { status: 'predicted' }>['points'] = [];
  for (const item of v.points) {
    const p = record(item);
    if (
      !p ||
      p.origin !== 'predicted' ||
      !finite(p.offset_ms, 1, horizonMs) ||
      !Number.isInteger(p.offset_ms) ||
      p.offset_ms <= (points.at(-1)?.offsetMs ?? 0) ||
      !(p.confidence === null || finite(p.confidence, 0, 1)) ||
      !Array.isArray(p.joint_angles) ||
      p.joint_angles.length > 100
    )
      return null;
    const angles: (typeof points)[number]['angles'] = [],
      seen = new Set<string>();
    for (const joint of p.joint_angles) {
      const a = record(joint);
      if (
        !a ||
        a.origin !== 'predicted' ||
        !label(a.joint) ||
        !label(a.side) ||
        !(a.angle_degrees === null || finite(a.angle_degrees, -360, 360)) ||
        !(a.confidence === null || finite(a.confidence, 0, 1))
      )
        return null;
      const key = a.joint + ':' + a.side;
      if (seen.has(key)) return null;
      seen.add(key);
      angles.push({
        joint: a.joint,
        side: a.side,
        degrees: a.angle_degrees as number | null,
        confidence: a.confidence as number | null,
      });
    }
    points.push({ offsetMs: p.offset_ms, angles });
  }
  let deterioration: Extract<ForecastView, { status: 'predicted' }>['deterioration'] = null;
  if (v.deterioration !== null) {
    const d = record(v.deterioration);
    if (
      !d ||
      d.origin !== 'predicted' ||
      !label(d.explanation) ||
      !(d.confidence === null || finite(d.confidence, 0, 1))
    )
      return null;
    deterioration = { explanation: d.explanation, confidence: d.confidence as number | null };
  }
  return { status: 'predicted', confidence: v.confidence, horizonMs, points, deterioration };
}
