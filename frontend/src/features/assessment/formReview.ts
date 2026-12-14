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
    detail:'The camera saw you start upright, bend, and stand up again. Review the replay to see your pace and position.', time };
  const title = 'No complete squat detected';
  const start = knees.find(k => k.angle >= 155 && k.time < time);
  if (knees.length !== samples.length || knees.some((k,i) => i > 0 && k.time - knees[i-1].time > 400))
    return {title,detail:'The camera lost sight of your knee during the recording. Try a side view with your near hip, knee and ankle visible the whole time.',time};
  if (knees.every(k => k.angle >= 145))
    return {title, detail:'The tracked knee stayed between '+lowest.angle+'° and '+Math.max(...knees.map(k => k.angle))+'°. No clear bending phase was recorded. Check that the camera is side-on.',time};
  if (!start) return {title,detail:'The camera missed your standing start. Next time, wait for recording to begin and stand still briefly before bending.',time};
  if (lowest.angle > 105) return {title,detail:'Your knee bent to '+lowest.angle+' degrees. That bend did not meet the app’s counting rule. Keep your normal comfortable range. You can still review the recorded movement.',time};
  if (!knees.some(k => k.time > time && k.angle >= 155))
    return {title, detail:'The camera did not see you stand up again. Stay in the frame for a moment after standing before walking back to the camera.',time};
  return {title,detail:'The range was visible, but the camera missed a steady phase. Check the pauses at the start, bottom and finish.',time};
}


export function reviewNextStep(movement: CompletedAssessment['movement']): string {
  switch (movement) {
    case 'squat': return 'In slow motion, check the standing start, the bottom of the bend and the return to standing.';
    case 'lunge': return 'In the front replay, watch the step, the lowering phase and the return. Keep the full stride in frame.';
    case 'running': return 'Review successive strides from a fixed side view. Keep your whole body in frame.';
    case 'jump': return 'Watch from takeoff through landing and the first moment you are steady again.';
    case 'deadlift': return 'Use the side replay to watch your hips move back and return to standing. Keep your shoulders and feet in view.';
  }
}
