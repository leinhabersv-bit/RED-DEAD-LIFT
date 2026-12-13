import type { ReplayMeasureResult, ReplaySample } from '../../types/contracts.ts';

export type KneeSide = 'left' | 'right';
export interface RepObservation {
  number: number;
  startMs: number;
  endMs: number;
  bottomMs: number;
  minimum: number;
  durationMs: number;
  samples: number;
}
const angle = (sample: ReplaySample, side: KneeSide) => sample.values[side === 'left' ? 'left_knee_degrees' : 'right_knee_degrees'];
const valid = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 180;

/** Reject fabricated, duplicated or non-sample server boundaries. */
export function validRepetitionBoundaries(result: ReplayMeasureResult): boolean {
  const timestamps = new Set(result.samples.map(s=>s.timestamp_ms));
  return result.repetition_timestamps_ms.every((end,i)=>Number.isInteger(end) && timestamps.has(end) && (i===0 || end>result.repetition_timestamps_ms[i-1]));
}

/** Descriptive preview of server-detected squat cycles, not trusted analysis or clinical prediction.
 * Require continuous measurements of the same knee and a visible standing start and end.
 * A missing cycle remains null, not a zero or an inferred value.
 */
export function squatObservations(result: ReplayMeasureResult, side: KneeSide): (RepObservation | null)[] {
  const samples = result.samples;
  if (samples.some((s, i) => !Number.isFinite(s.timestamp_ms) || (i > 0 && s.timestamp_ms <= samples[i-1].timestamp_ms))) return [];
  const ends = result.repetition_timestamps_ms;
  if (!validRepetitionBoundaries(result)) return [];
  return ends.map((endMs,i) => {
    const window = samples.filter(s => s.timestamp_ms >= (i ? ends[i-1] : -Infinity) && s.timestamp_ms <= endMs);
    const end = window.at(-1);
    if (!end || end.timestamp_ms !== endMs || !valid(angle(end,side)) || angle(end,side)! < 155) return null;
    const bend = window.findLastIndex(s => valid(angle(s,side)) && angle(s,side)! < 145);
    if (bend < 1) return null;
    const start = window.slice(0,bend).findLastIndex(s => valid(angle(s,side)) && angle(s,side)! >= 155);
    if (start < 0) return null;
    const cycle = window.slice(start);
    if (cycle.length < 8 || cycle.some((s,k) => !valid(angle(s,side)) || (k > 0 && s.timestamp_ms-cycle[k-1].timestamp_ms > 400))) return null;
    const bottom = cycle.reduce((a,b) => angle(a,side)! <= angle(b,side)! ? a : b);
    const minimum = angle(bottom,side)!;
    if (minimum > 105 || endMs-cycle[0].timestamp_ms < 500) return null;
    if (bottom.timestamp_ms <= cycle[0].timestamp_ms || bottom.timestamp_ms >= endMs) return null;
    return { number:i+1,startMs:cycle[0].timestamp_ms,endMs,bottomMs:bottom.timestamp_ms,minimum,durationMs:endMs-cycle[0].timestamp_ms,samples:cycle.length };
  });
}

/** Changes are observed, not a validated fatigue or injury threshold. */
export function describeRepChange(observations: readonly (RepObservation | null)[]) {
  const first = observations[0], last = observations.at(-1);
  if (observations.length < 2 || observations.some(rep => rep === null) || !first || !last) return null;
  return { angleChange: last.minimum-first.minimum, durationChangeMs: last.durationMs-first.durationMs,
    range: Math.max(...observations.map(rep=>rep!.minimum))-Math.min(...observations.map(rep=>rep!.minimum)) };
}
