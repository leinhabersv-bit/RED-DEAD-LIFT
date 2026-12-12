import type { Movement } from '../../types/contracts.ts';

export interface LiveProgressPoint { sessionId: string; date: string; score: number | null; status: string }
export interface LiveProgressTrend { movement: Movement; points: LiveProgressPoint[]; limitations: string[] }
const movements: readonly Movement[] = ['squat','lunge','running','jump','deadlift'];
const record = (value: unknown): Record<string, unknown> | null =>
  value !== null && typeof value === 'object' ? value as Record<string, unknown> : null;

// Preserve each observation and null gap; never imply comparable evidence where none exists.
export function parseLiveProgress(raw: unknown): LiveProgressTrend[] {
  const rows = record(raw)?.movement_trends;
  if (!Array.isArray(rows)) return [];
  return rows.flatMap(row => {
    const trend = record(row);
    if (!trend || !movements.includes(trend.movement as Movement) || !Array.isArray(trend.points)) return [];
    const points = trend.points.flatMap(value => {
      const point = record(value);
      if (!point || typeof point.session_id !== 'string') return [];
      const date = typeof point.measured_at === 'string' && Number.isFinite(Date.parse(point.measured_at)) ? point.measured_at : point.completed_at;
      if (typeof date !== 'string' || !Number.isFinite(Date.parse(date))) return [];
      const status = typeof point.comparison_status === 'string' ? point.comparison_status : 'unknown';
      const score = ['baseline','comparable','partial'].includes(status) && typeof point.comparable_score === 'number'
        && Number.isFinite(point.comparable_score) && point.comparable_score >= 0 && point.comparable_score <= 100 ? point.comparable_score : null;
      return [{ sessionId: point.session_id, date, score, status }];
    }).sort((a,b) => Date.parse(a.date)-Date.parse(b.date));
    const rawLimits = record(trend.latest_comparison)?.limitations;
    const limitations = Array.isArray(rawLimits) ? rawLimits.filter((value): value is string => typeof value === 'string') : [];
    return points.length ? [{ movement: trend.movement as Movement, points, limitations }] : [];
  });
}

/** The full current-alert set is authoritative, not the symptom-only dual-verification subset. */
export function currentAlertSnapshot(raw: unknown): { ids: string[]; severity: 'urgent' | 'consult' | 'caution' | null } | null {
  const envelope = record(record(raw)?.alerts);
  if (!envelope || !Array.isArray(envelope.alerts) || !Array.isArray(envelope.current_alert_ids)) return null;
  const ids = envelope.current_alert_ids;
  const severity = envelope.highest_current_severity;
  if (!ids.every(id => typeof id === 'string' && id.length > 0) ||
      !(severity === null || severity === 'urgent' || severity === 'consult' || severity === 'caution')) return null;
  const alerts = envelope.alerts.map(record);
  if (alerts.some(alert => !alert || typeof alert.id !== 'string' || !['urgent','consult','caution'].includes(String(alert.severity)))) return null;
  const current = alerts.filter(alert => alert && ids.includes(alert.id));
  if (ids.some(id => !current.some(alert => alert?.id === id))) return null;
  const expected = current.some(alert => alert?.severity === 'urgent') ? 'urgent' :
    current.some(alert => alert?.severity === 'consult') ? 'consult' :
    current.some(alert => alert?.severity === 'caution') ? 'caution' : null;
  if (expected !== severity) return null;
  return { ids, severity };
}
