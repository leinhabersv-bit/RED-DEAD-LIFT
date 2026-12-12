import type { Movement } from '../../types/contracts.ts';

export interface LiveProgressPoint { sessionId: string; date: string; score: number }
export interface LiveProgressTrend { movement: Movement; points: LiveProgressPoint[] }
const movements: readonly Movement[] = ['squat','lunge','running','jump','deadlift'];
const record = (value: unknown): Record<string, unknown> | null =>
  value !== null && typeof value === 'object' ? value as Record<string, unknown> : null;

// Only the longitudinal service's comparable scores are charted. Missing,
// incompatible and abstained observations are never turned into zeros.
export function parseLiveProgress(raw: unknown): LiveProgressTrend[] {
  const rows = record(raw)?.movement_trends;
  if (!Array.isArray(rows)) return [];
  return rows.flatMap(row => {
    const trend = record(row);
    if (!trend || !movements.includes(trend.movement as Movement) || !Array.isArray(trend.points)) return [];
    const points = trend.points.flatMap(value => {
      const point = record(value);
      if (!point || typeof point.session_id !== 'string' || typeof point.completed_at !== 'string'
          || !Number.isFinite(Date.parse(point.completed_at))
          || !['baseline','comparable','partial'].includes(String(point.comparison_status))
          || typeof point.comparable_score !== 'number' || !Number.isFinite(point.comparable_score)
          || point.comparable_score < 0 || point.comparable_score > 100) return [];
      return [{ sessionId: point.session_id, date: point.completed_at, score: point.comparable_score }];
    }).sort((a,b) => Date.parse(a.date)-Date.parse(b.date));
    return points.length ? [{ movement: trend.movement as Movement, points }] : [];
  });
}
