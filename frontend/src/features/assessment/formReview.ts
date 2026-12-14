import { phaseReasons } from './squatPhases.ts';
import type { CompletedAssessment } from './p3Types.ts';

// These are the replay detector's recognition limits, never training targets.
export function formReview({ movement, view, measurements }: Pick<CompletedAssessment,'movement'|'view'|'measurements'>, count: number | null) {
  const samples = measurements.samples;
  if ('cycles' in measurements && measurements.reason && measurements.reason !== 'incomplete_squat' && measurements.reason !== 'no_squat_detected') {
    return {title:'Rep count unavailable', detail:phaseReasons[measurements.reason]};
  }
  const knees = samples.flatMap(s => {
    const angle = s.values.knee_angle;
    return angle !== null && Number.isFinite(angle) && angle >= 0 && angle <= 180
      ? [{ angle, time: s.timestamp_ms }] : [];
  });
  const lowest = knees.reduce<typeof knees[number] | undefined>((best,k) =>
    !best || k.angle < best.angle ? k : best, undefined);
  if (movement === 'jump') {
    const hips = samples.filter(s => s.values.hip_height_pct !== null);
    const peak = hips.reduce<typeof hips[number] | undefined>((best,s) =>
      !best || s.values.hip_height_pct! > best.values.hip_height_pct! ? s : best, undefined);
    return hips.length > 1 && peak
      ? { title:'Jump review', detail:'Check the replay from the highest hip position through landing. Image height cannot measure landing force or certify form.', time:peak.timestamp_ms }
      : { title:'Hip tracking incomplete', detail:'Both hips must stay visible from takeoff through landing.' };
  }
  if (!lowest || knees.length < 2) return { title:'Knee angle unavailable', detail:'The camera needs a clear view of the hip, knee and ankle together.' };
  const time = lowest.time;
  if (movement !== 'squat' || view !== 'side') {
    const detail = movement === 'deadlift' ? 'Knee bend alone cannot assess the hip hinge or back position.'
      : movement === 'running' ? 'Review the most bent frame in your stride. Knee angles alone cannot assess foot strike.'
      : view === 'front' ? 'Front-view angles show alignment on screen. They cannot measure true bend depth.'
      : 'Review the most bent frame. A single angle cannot establish correct technique.';
    return {title:'Knee bend recorded',detail,time};
  }
  if (count === null) return { title:'Rep count unavailable', detail:'The recording lacks consistent repetition data.', time };
  if (count) return { title:count === 1 ? '1 full squat detected' : count+' full squats detected',
    detail:'The camera saw a standing start, knee bend and return. This checks the movement sequence only.', time };
  const title = 'No complete squat detected';
  const start = knees.find(k => k.angle >= 155 && k.time < time);
  if (knees.length !== samples.length || knees.some((k,i) => i > 0 && k.time - knees[i-1].time > 400))
    return {title,detail:'The knee track has gaps. Keep your near hip, knee and ankle visible throughout.',time};
  if (knees.every(k => k.angle >= 145))
    return {title, detail:'The tracked knee stayed between '+lowest.angle+'° and '+Math.max(...knees.map(k => k.angle))+'°. No clear bending phase was recorded. Check that the camera is side-on.',time};
  if (!start) return {title,detail:'No clear standing start before the deepest bend. The detector looks for at least 155° at the start.',time};
  if (lowest.angle > 105) return {title,detail:'Lowest knee angle was '+lowest.angle+'°. The counter needs 105° or less. This is a counting rule, not a depth goal. Never force a deeper bend.',time};
  if (!knees.some(k => k.time > time && k.angle >= 155))
    return {title, detail:'The recording ends without a clear return to standing (155° or more).',time};
  return {title,detail:'The range was visible, but the camera missed a steady phase. Check the pauses at the start, bottom and finish.',time};
}
