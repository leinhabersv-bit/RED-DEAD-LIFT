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
  if (new Set(ids).size !== ids.length) return null;
  const alerts = envelope.alerts.map(record);
  if (alerts.some(alert => !alert || typeof alert.id !== 'string' || typeof alert.severity !== 'string' || !['urgent','consult','caution'].includes(alert.severity))) return null;
  if (new Set(alerts.map(alert => alert?.id)).size !== alerts.length) return null;
  const current = alerts.filter(alert => alert && ids.includes(alert.id));
  if (ids.some(id => !current.some(alert => alert?.id === id))) return null;
  const expected = current.some(alert => alert?.severity === 'urgent') ? 'urgent' :
    current.some(alert => alert?.severity === 'consult') ? 'consult' :
    current.some(alert => alert?.severity === 'caution') ? 'caution' : null;
  if (expected !== severity) return null;
  return { ids, severity };
}

/** Current authenticated alerts apply across the review, not only to the history panel.
 * Invalid snapshots do not authorize practice or turn historical alerts into current ones.
 */
export function progressHoldMessage(raw: unknown): string | null {
  const snapshot = currentAlertSnapshot(raw);
  if (!snapshot) return null;
  if (snapshot.severity === 'urgent' || snapshot.severity === 'consult') {
    const alerts = record(record(raw)?.alerts)?.alerts;
    const message = Array.isArray(alerts) ? alerts.map(record).find(alert =>
      alert && snapshot.ids.includes(String(alert.id)) && alert.severity === snapshot.severity &&
      typeof alert.message === 'string' && alert.message.trim().length > 0 && alert.message.length <= 3000
    )?.message : undefined;
    return typeof message === 'string' ? message :
      snapshot.severity === 'urgent' ? 'A current urgent safety alert requires urgent medical review. Guidance is paused.' :
      'A current safety alert requires professional consultation. Guidance is paused.';
  }
  if (record(record(raw)?.dual_verification)?.movement_improved_with_symptom_alert === true)
    return 'Movement improvement coexists with an active symptom warning. Guidance is paused until a fresh safety review.';
  return null;
}

export function comparisonSummary(raw: unknown, movement: Movement, baseline: string, reassessment: string) {
  const data = record(raw);
  const comparison = record(data?.requested_comparison);
  const snapshot = currentAlertSnapshot(data);
  const dual = record(data?.dual_verification);
  if (!comparison || comparison.movement !== movement || comparison.baseline_session_id !== baseline ||
      comparison.reassessment_session_id !== reassessment || baseline === reassessment ||
      !snapshot || typeof dual?.movement_improved_with_symptom_alert !== 'boolean' ||
      !Array.isArray(comparison.limitations) || !comparison.limitations.every(value => typeof value === 'string')) return null;
  const status = comparison.status;
  if (status !== 'partial' && status !== 'comparable' && status !== 'insufficient_data' && status !== 'incompatible') return null;
  const metrics: string[] = [];
  if (status === 'comparable' || status === 'partial') {
    const add = (name: string, value: unknown, unit: string) => {
      if (typeof value === 'number' && Number.isFinite(value)) metrics.push(
        name + ' ' + (value > 0 ? '+' : '') + value.toFixed(1) + ' ' + unit
      );
    };
    add('Score', comparison.score_difference, 'points');
    add('Asymmetry', comparison.asymmetry_change, 'percentage points');
    add('Repetition consistency', comparison.repetition_consistency_change, 'percentage points');
    if (Array.isArray(comparison.joint_metric_differences)) {
      for (const value of comparison.joint_metric_differences) {
        const item = record(value);
        if (typeof item?.name === 'string' && typeof item.side === 'string' && typeof item.unit === 'string') {
          add((item.name + ' · ' + item.side).replaceAll('_', ' '), item.difference, item.unit);
        }
      }
    }
  }
  return {
    status: status.replaceAll('_', ' '), metrics,
    limitations: comparison.limitations.map(value => value.replaceAll('_', ' ')),
    warning: dual.movement_improved_with_symptom_alert || snapshot.ids.length > 0,
  };
}
