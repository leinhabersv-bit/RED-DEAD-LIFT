import type { ReplaySample, ReplayValues } from '../../types/contracts.ts';

export function summarizeMotion(samples: readonly ReplaySample[]) {
  function range(metric: keyof ReplayValues) {
    const values = samples.flatMap(sample => {
      const value = sample.values[metric];
      return typeof value !== 'number' || !Number.isFinite(value) ? [] : [{ value, timestamp_ms: sample.timestamp_ms }];
    });
    if (values.length < 2) return null;
    const min = values.reduce((best, item) => item.value < best.value ? item : best);
    const max = values.reduce((best, item) => item.value > best.value ? item : best);
    return { min, max, samples: values.length };
  }

  return {
    left_knee_degrees: range('left_knee_degrees'),
    right_knee_degrees: range('right_knee_degrees'),
    hip_height_pct: range('hip_height_pct'),
    knee_spacing_pct: range('knee_spacing_pct'),
  };
}
