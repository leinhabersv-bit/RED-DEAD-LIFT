import type { ReplayValues } from '../../types/contracts.ts';
import type { CompletedAssessment, NormalizedPoint } from './p3Types.ts';
import { validSquatPhases } from './squatPhases.ts';

type Language = 'en' | 'es';
type Words = Record<Language, string>;
export interface ReviewObservation {
  id: string;
  title: Words;
  detail: Words;
  action: Words;
  timestampMs?: number;
}
type Point = { time: number; value: number };
const words = (en: string, es: string): Words => ({ en, es });
const fmt = (n: number) => Number(n.toFixed(1)).toString();
const seconds = (ms: number) => (ms / 1000).toFixed(2);
const valid = (v: unknown, max: number): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= max;

// Do not bridge missing observations, change anatomical sides, or treat a
// projected image coordinate as a real-world distance or clinical judgment.
function series(result: CompletedAssessment, key: keyof ReplayValues, max: number): Point[] {
  const samples = result.measurements.samples;
  if (samples.length < 12 || samples.some((s, i) => !Number.isInteger(s.timestamp_ms) || s.timestamp_ms < 0 || s.timestamp_ms > 30000 ||
      (i > 0 && (s.timestamp_ms <= samples[i-1].timestamp_ms || s.timestamp_ms - samples[i-1].timestamp_ms > 400)))) return [];
  const points = samples.flatMap(s => {
    const value = s.values[key];
    return valid(value, max) ? [{time:s.timestamp_ms, value}] : [];
  });
  if (points.length !== samples.length || points.at(-1)!.time - points[0].time < 1000) return [];
  return points;
}
// An additional descriptive estimate from the local shoulder, hip and knee
// landmarks. It stays on-device; no new API fields, score, or clinical claim.
function localHipSeries(result: CompletedAssessment, side: 'left' | 'right'): Point[] {
  const frames = result.frames, samples = result.measurements.samples;
  if (result.view !== 'side' || frames.length < 12 || frames.length !== samples.length) return [];
  const aspect = frames[0].aspect;
  if (!Number.isFinite(aspect) || aspect <= 0 || frames.at(-1)!.timestamp_ms - frames[0].timestamp_ms < 1000) return [];
  const visible = (p: NormalizedPoint | undefined): p is NormalizedPoint => Boolean(p &&
    Number.isFinite(p.x) && Number.isFinite(p.y) && p.x > 0 && p.x < 1 && p.y > 0 && p.y < 1 &&
    Number.isFinite(p.visibility) && p.visibility >= 0.65 && p.visibility <= 1);
  const ids = side === 'left' ? [11,23,25] : [12,24,26];
  const points: Point[] = [];
  for (const [i,frame] of frames.entries()) {
    if (!Number.isInteger(frame.timestamp_ms) || frame.timestamp_ms < 0 || frame.timestamp_ms > 30000 ||
        frame.timestamp_ms !== samples[i].timestamp_ms || !Number.isFinite(frame.aspect) ||
        Math.abs(frame.aspect/aspect-1) > 0.01 ||
        (i > 0 && (frame.timestamp_ms <= frames[i-1].timestamp_ms || frame.timestamp_ms-frames[i-1].timestamp_ms > 400))) return [];
    const [shoulder,hip,knee] = ids.map(id=>frame.landmarks[id]);
    if (!visible(shoulder) || !visible(hip) || !visible(knee)) return [];
    const ax=(shoulder.x-hip.x)*frame.aspect, ay=shoulder.y-hip.y;
    const bx=(knee.x-hip.x)*frame.aspect, by=knee.y-hip.y;
    const a=Math.hypot(ax,ay), b=Math.hypot(bx,by);
    if (a<0.04 || b<0.04) return [];
    const value=Math.acos(Math.max(-1,Math.min(1,(ax*bx+ay*by)/(a*b))))*180/Math.PI;
    if (!valid(value,180)) return [];
    points.push({time:frame.timestamp_ms,value});
  }
  return points;
}
const low = (points: Point[]) => points.reduce((a,b) => b.value < a.value ? b : a);
const high = (points: Point[]) => points.reduce((a,b) => b.value > a.value ? b : a);

export function measuredReview(result: CompletedAssessment): {observations: ReviewObservation[]; limitations: Words} {
  const observations: ReviewObservation[] = [];
  const m = result.measurements;
  const limitations = {
    squat: words('The camera measures a projected knee angle, not spinal position, loading, or whether a depth is right for you.', 'La cámara mide un ángulo proyectado de rodilla, no la posición de la columna, la carga ni una profundidad ideal.'),
    lunge: words('The projected angle cannot establish balance, knee alignment or stride quality.', 'El ángulo proyectado no determina el equilibrio, la alineación ni la calidad de la zancada.'),
    running: words('Knee movement is visible; stride count, ground contact, cadence and impact are not established by this replay service.', 'Se observa la rodilla; este servicio no confirma pasos, contacto con el suelo, cadencia ni impacto.'),
    jump: words('Image-space hip travel is not jump height. Landing forces, joint alignment and injury risk cannot be determined.', 'El recorrido de la cadera en la imagen no es altura de salto. No se determinan fuerzas de aterrizaje, alineación ni riesgo de lesión.'),
    deadlift: words('The backend measures knees; when available, the device estimates a projected hip angle from visible landmarks. Neither can establish spinal position or bar path; this report cannot rate hinge technique.', 'El servidor mide las rodillas; cuando es posible, el dispositivo estima el ángulo proyectado de cadera. No se determina la posición de la columna ni la trayectoria de la barra. No puede valorar la técnica de bisagra.'),
  }[result.movement];
  const q = result.captureQuality;
  if (!Number.isInteger(q.observed) || !Number.isInteger(q.accepted) || q.observed <= 0 || q.accepted < 0 || q.accepted > q.observed || q.accepted / q.observed < 0.8) {
    return { observations, limitations: words('Tracking was incomplete. No technique findings are supported by this recording. Review the capture or record again after a fresh safety check.', 'El seguimiento fue incompleto. No hay evidencia suficiente para valorar la técnica. Revisa la grabación o repite tras una nueva comprobación de seguridad.') };
  }
  if (result.movement === 'squat' && result.view === 'side' && 'cycles' in m) {
    if (!validSquatPhases(m) || m.reason !== null || !m.side) return {observations, limitations};
    const key = m.side === 'left' ? 'left_knee_degrees' : 'right_knee_degrees';
    if (m.samples.some((s,i)=>!Number.isInteger(s.timestamp_ms)||s.timestamp_ms<0||s.timestamp_ms>30000||(i>0&&s.timestamp_ms<=m.samples[i-1].timestamp_ms))) return {observations,limitations};
    const reps = m.cycles.map((cycle,i) => {
      const samples = m.samples.filter(s => s.timestamp_ms >= cycle.setup_ms && s.timestamp_ms <= cycle.completion_ms);
      if (samples.some((s,j)=>!valid(s.values[key],180)||(j>0&&s.timestamp_ms-samples[j-1].timestamp_ms>400))) return null;
      const p = samples.map(s=>({time:s.timestamp_ms,value:s.values[key]!}));
      if (p.length < 5 || p[0].time !== cycle.setup_ms || p.at(-1)!.time !== cycle.completion_ms) return null;
      return {number:i+1, bottom:low(p), duration:cycle.completion_ms-cycle.setup_ms};
    });
    const complete = reps.filter((rep): rep is NonNullable<typeof rep> => rep !== null);
    if (!complete.length) return {observations, limitations};
    const side = m.side === 'left' ? 'left' : 'right';
    const sideEs = m.side === 'left' ? 'izquierda' : 'derecha';
    for (const rep of complete) observations.push({
      id:'squat-rep-'+rep.number,
      title:words('Rep '+rep.number+' · completed', 'Repetición '+rep.number+' · completa'),
      detail:words('Deepest projected '+side+' knee angle: '+fmt(rep.bottom.value)+'°. Cycle: '+seconds(rep.duration)+' s.',
        'Ángulo mínimo de rodilla '+sideEs+': '+fmt(rep.bottom.value)+'°. Ciclo: '+seconds(rep.duration)+' s.'),
      action:words('Review the deepest recorded bend and the return to standing.', 'Revisa la flexión máxima registrada y la vuelta a la posición de pie.'),
      timestampMs:rep.bottom.time,
    });
    // Compare only when every reported cycle has usable evidence.
    if (complete.length >= 2 && complete.length === m.cycles.length) {
      const deepest = complete.reduce((a,b)=>b.bottom.value<a.bottom.value?b:a);
      const shallowest = complete.reduce((a,b)=>b.bottom.value>a.bottom.value?b:a);
      const range = shallowest.bottom.value-deepest.bottom.value;
      observations.unshift({
        id:'squat-comparison',title:words('Depth across repetitions','Profundidad entre repeticiones'),
        detail:range===0 ? words('All '+complete.length+' measured repetitions reached '+fmt(deepest.bottom.value)+'° on the same tracked knee. Difference: 0°.','Las '+complete.length+' repeticiones medidas alcanzaron '+fmt(deepest.bottom.value)+'° en la misma rodilla. Diferencia: 0°.') : words('Rep '+deepest.number+' reached '+fmt(deepest.bottom.value)+'°; rep '+shallowest.number+' reached '+fmt(shallowest.bottom.value)+'°. Difference: '+fmt(range)+'° on the same tracked knee.',
          'Repetición '+deepest.number+': '+fmt(deepest.bottom.value)+'°; repetición '+shallowest.number+': '+fmt(shallowest.bottom.value)+'°. Diferencia: '+fmt(range)+'° en la misma rodilla.'),
        action:words('Compare these repetitions in replay. Look for a repeatable, comfortable movement; do not force extra depth.', 'Compara estas repeticiones. Busca un movimiento cómodo y repetible; no fuerces la profundidad.'),
        timestampMs:shallowest.bottom.time,
      });
      const fastest=complete.reduce((a,b)=>b.duration<a.duration?b:a), slowest=complete.reduce((a,b)=>b.duration>a.duration?b:a);
      observations.splice(1,0,{id:'squat-pace',title:words('Timing across repetitions','Tiempo entre repeticiones'),
        detail:fastest.duration===slowest.duration ? words('All '+complete.length+' measured repetitions took '+seconds(fastest.duration)+' s. Difference: 0.00 s.','Las '+complete.length+' repeticiones medidas duraron '+seconds(fastest.duration)+' s. Diferencia: 0.00 s.') : words('Rep '+fastest.number+' took '+seconds(fastest.duration)+' s; rep '+slowest.number+' took '+seconds(slowest.duration)+' s. Difference: '+seconds(slowest.duration-fastest.duration)+' s.',
          'Repetición '+fastest.number+': '+seconds(fastest.duration)+' s; repetición '+slowest.number+': '+seconds(slowest.duration)+' s. Diferencia: '+seconds(slowest.duration-fastest.duration)+' s.'),
        action:words('Compare your lowering and standing phases; there is no prescribed tempo from this measurement.','Compara las fases de bajada y subida; esta medición no prescribe un ritmo.'),timestampMs:slowest.bottom.time});
    }
    return {observations, limitations};
  }
  if (result.movement === 'jump') {
    const hips = series(result,'hip_height_pct',100);
    if (hips.length) {
      const peak = high(hips), bottom = low(hips);
      observations.push({
        id:'hip-travel',title:words('Hip movement in the recording','Movimiento de cadera en la grabación'),
        detail:words('Hips moved through '+fmt(peak.value-bottom.value)+' percentage points of image height. Highest position at '+seconds(peak.time)+' s.',
          'La cadera recorrió '+fmt(peak.value-bottom.value)+' puntos porcentuales de altura de imagen. Posición máxima a '+seconds(peak.time)+' s.'),
        action:words('Review the descent after this frame and the moment you become steady. A detected landing is not available.', 'Revisa el descenso y el momento en que recuperas estabilidad. No hay detección confirmada del aterrizaje.'),
        timestampMs:peak.time,
      });
    }
    return {observations,limitations};
  }
  // Only compare one consistently observed side. The generic API does not
  // provide verified stride, lunge or deadlift phases.
  if (result.movement !== 'squat' || result.view === 'side') {
    const left = series(result,'left_knee_degrees',180), right = series(result,'right_knee_degrees',180);
    const points = left.length ? left : right;
    if (points.length) {
      const min=low(points), max=high(points), side=left.length?'left':'right', sideEs=left.length?'izquierda':'derecha';
      if (result.movement === 'deadlift') {
        const hips = localHipSeries(result,side);
        if (hips.length) {
          const bend=low(hips), upright=high(hips);
          observations.push({id:'local-hip-angle',title:words('On-device projected hip movement','Movimiento de cadera estimado en el dispositivo'),
            detail:words('The '+side+' shoulder–hip–knee angle ranged from '+fmt(bend.value)+'° to '+fmt(upright.value)+'°. Greatest recorded bend at '+seconds(bend.time)+' s.',
              'El ángulo hombro–cadera–rodilla '+sideEs+' fue de '+fmt(bend.value)+'° a '+fmt(upright.value)+'°. Flexión máxima a '+seconds(bend.time)+' s.'),
            action:words('Inspect the hip and knee positions together at this frame. The camera cannot assess spinal alignment or load.','Revisa las posiciones de cadera y rodilla en este momento. La cámara no determina alineación de columna ni carga.'),timestampMs:bend.time});
        }
      }
      const action = result.movement === 'deadlift'
        ? words('Review this point with the hip and shoulder visible. Knee bend alone cannot confirm a hip hinge.', 'Revisa este punto con cadera y hombro visibles. La flexión de rodilla no confirma una bisagra.')
        : result.movement === 'running'
          ? words('Review the steps around this frame; the system has not measured foot contact or cadence.', 'Revisa los pasos cercanos a este punto; el sistema no ha medido contacto ni cadencia.')
          : words('Compare the bending and return in replay. This measurement is not a form score.', 'Compara la flexión y el retorno. Esta medición no es una puntuación de técnica.');
      observations.push({
        id:'knee-range',title:words('Measured '+side+' knee movement','Movimiento de rodilla '+sideEs),
        detail:words('Projected angle ranged from '+fmt(min.value)+'° to '+fmt(max.value)+'° ('+fmt(max.value-min.value)+'° change). Deepest bend at '+seconds(min.time)+' s.',
          'Ángulo proyectado de '+fmt(min.value)+'° a '+fmt(max.value)+'° (cambio de '+fmt(max.value-min.value)+'°). Flexión máxima a '+seconds(min.time)+' s.'),
        action,timestampMs:min.time,
      });
    }
  }
  return {observations,limitations};
}
