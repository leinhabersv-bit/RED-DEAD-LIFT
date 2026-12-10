import { computeSideKneeAngle, MIN_VISIBILITY } from './p3Logic.ts';
import type { LocalFrame, LocalView, NormalizedPoint } from './p3Types.ts';

export type MotionExercise = 'running' | 'jump';

export function measureMotion(
  movement: MotionExercise,
  view: LocalView,
  { landmarks, aspect }: Pick<LocalFrame, 'landmarks' | 'aspect'>,
) {
  const visible = (point: NormalizedPoint | undefined) => point && point.visibility >= MIN_VISIBILITY
    && point.x > 0 && point.x < 1 && point.y > 0 && point.y < 1;
  const leftHip = landmarks[23];
  const rightHip = landmarks[24];
  const leftKnee = landmarks[25];
  const rightKnee = landmarks[26];
  const bothHips = visible(leftHip) && visible(rightHip);

  return {
    left_knee_degrees: computeSideKneeAngle(landmarks, view, aspect, 1, 'left'),
    right_knee_degrees: computeSideKneeAngle(landmarks, view, aspect, 1, 'right'),
    hip_height_pct: movement === 'jump' && bothHips ? (1 - (leftHip.y + rightHip.y) / 2) * 100 : null,
    knee_spacing_pct: movement === 'jump' && view === 'front' && visible(leftKnee) && visible(rightKnee)
      ? Math.abs(leftKnee.x - rightKnee.x) * 100 : null,
  };
}

export function summarizeMotion(movement: MotionExercise, view: LocalView, frames: readonly LocalFrame[]) {
  const samples = frames.map(frame => ({ ...measureMotion(movement, view, frame), timestamp_ms: frame.timestamp_ms }));
  function range(metric: keyof ReturnType<typeof measureMotion>) {
    const values = samples.flatMap(sample => {
      const value = sample[metric];
      return value === null ? [] : [{ value, timestamp_ms: sample.timestamp_ms }];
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
