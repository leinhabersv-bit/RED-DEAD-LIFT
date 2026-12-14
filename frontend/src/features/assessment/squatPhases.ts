import type { SquatCycle, SquatReplay } from '../../types/contracts.ts';

export const phaseLabels = [
  ['setup_ms', 'Start'], ['descent_ms', 'Down'], ['bottom_ms', 'Bottom'],
  ['ascent_ms', 'Up'], ['completion_ms', 'Stand'],
] as const satisfies readonly [keyof SquatCycle, string][];

export const phaseReasons = {
  insufficient_observable_joints: 'Keep your hip, knee and ankle visible on the same side.',
  excessive_tracking_loss: 'The knee track has gaps. Keep your whole body in view.',
  unstable_aspect: 'The camera frame changed shape. Keep your phone in one orientation.',
  unreliable_phase_evidence: 'The angle changed too abruptly to follow. Check lighting and camera stability.',
  no_squat_detected: 'The tracked knee moved less than 10°. No clear squat was visible.',
  incomplete_squat: 'A complete cycle needs a steady start, descent, bottom, ascent and steady return.',
} satisfies Record<NonNullable<SquatReplay['reason']>, string>;

// A phase is only replayable when it belongs to a measured frame on the locked leg.
export function validSquatPhases(report: SquatReplay) {
  const { side, cycles, reason, repetition_timestamps_ms: ends, samples } = report;
  if (!Array.isArray(cycles) || cycles.length !== ends.length ||
      (side !== 'left' && side !== 'right' && side !== null)) return false;
  const angles = new Map<number, number>();
  for (const { timestamp_ms, values } of samples) {
    const angle = side === null ? null : values[side === 'left' ? 'left_knee_degrees' : 'right_knee_degrees'];
    if (values.knee_angle !== angle) return false;
    if (angle !== null) angles.set(timestamp_ms, angle);
  }
  if (!cycles.length) return typeof reason === 'string' && Object.hasOwn(phaseReasons, reason);
  return reason === null && side !== null && cycles.every((cycle, i) => {
    if (!cycle || cycle.completion_ms !== ends[i] || (i && cycle.setup_ms < ends[i-1])) return false;
    const times = phaseLabels.map(([key]) => cycle[key]);
    return times.every((time, j) => angles.has(time) && (!j || time > times[j-1]));
  });
}
