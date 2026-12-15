import type { ReplayValues } from '../../types/contracts.ts';
import type { CompletedAssessment } from './p3Types.ts';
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
    deadlift: words('The backend measures knees, not shoulder-to-hip geometry, spinal position or bar path. It cannot rate hinge technique.', 'El servidor mide las rodillas, no la geometría hombro-cadera, columna ni trayectoria de la barra. No puede valorar la técnica de bisagra.'),
  }[result.movement];
  const q = result.captureQuality;
  if (!Number.isInteger(q.observed) || !Number.isInteger(q.accepted) || q.observed <= 0 || q.accepted < 0 || q.accepted > q.observed || q.accepted / q.observed < 0.8) {
    return { observations, limitations: words('Tracking was incomplete. No technique findings are supported by this recording. Review the capture or record again after a fresh safety check.', 'El seguimiento fue incompleto. No hay evidencia suficiente para valorar la técnica. Revisa la grabación o repite tras una nueva comprobación de seguridad.') };
  }
  if (result.movement === 'squat' && result.view === 'side' && 'cycles' in m) {
    if (!validSquatPhases(m) || m.reason !== null || !m.side) return {observations, limitations};
    const points = series(result, m.side === 'left' ? 'left_knee_degrees' : 'right_knee_degrees', 180);
    if (!points.length) return {observations, limitations};
    const reps = m.cycles.map((cycle,i) => {
      const p = points.filter(x => x.time >= cycle.setup_ms && x.time <= cycle.completion_ms);
      if (p.length < 5 || p[0].time !== cycle.setup_ms || p.at(-1)!.time !== cycle.completion_ms) return null;
      return {number:i+1, bottom:low(p), duration:cycle.completion_ms-cycle.setup_ms};
    });
    const complete = reps.filter((rep): rep is NonNullable<typeof rep> => rep !== null);
    if (!complete.length || complete.length !== m.cycles.length) return {observations, limitations};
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
    if (complete.length >= 2) {
      const deepest = complete.reduce((a,b)=>b.bottom.value<a.bottom.value?b:a);
      const shallowest = complete.reduce((a,b)=>b.bottom.value>a.bottom.value?b:a);
      const range = shallowest.bottom.value-deepest.bottom.value;
      observations.unshift({
        id:'squat-comparison',title:words('Depth across repetitions','Profundidad entre repeticiones'),
        detail:words('Rep '+deepest.number+' reached '+fmt(deepest.bottom.value)+'°; rep '+shallowest.number+' reached '+fmt(shallowest.bottom.value)+'°. Difference: '+fmt(range)+'° on the same tracked knee.',
          'Repetición '+deepest.number+': '+fmt(deepest.bottom.value)+'°; repetición '+shallowest.number+': '+fmt(shallowest.bottom.value)+'°. Diferencia: '+fmt(range)+'° en la misma rodilla.'),
        action:words('Compare these repetitions in replay. Look for a repeatable, comfortable movement; do not force extra depth.', 'Compara estas repeticiones. Busca un movimiento cómodo y repetible; no fuerces la profundidad.'),
        timestampMs:shallowest.bottom.time,
      });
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
