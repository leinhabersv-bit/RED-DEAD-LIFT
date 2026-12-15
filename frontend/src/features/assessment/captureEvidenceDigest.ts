import { formReview, reviewNextStep } from './formReview.ts';
import { measuredReview } from './measuredReview.ts';
import type { ReplayValues } from '../../types/contracts.ts';
import type { CompletedAssessment } from './p3Types.ts';
import { squatObservations, validRepetitionBoundaries, type RepObservation, type KneeSide } from './repetitionEvidence.ts';
import { captureQualityPercent } from './p3Logic.ts';

const movementNames = {
  squat: { en:'Squat',es:'Sentadilla' },
  lunge: { en:'Lunge',es:'Zancada' },
  running: { en:'Running',es:'Carrera' },
  jump: { en:'Jump',es:'Salto' },
  deadlift: { en:'Unloaded deadlift',es:'Peso muerto sin carga' },
} as const;
const metricSpecs = [
  { key:'left_knee_degrees',en:'Left knee angle',es:'Ángulo de rodilla izquierda',unit:'°',max:180 },
  { key:'right_knee_degrees',en:'Right knee angle',es:'Ángulo de rodilla derecha',unit:'°',max:180 },
  { key:'hip_height_pct',en:'Projected hip height',es:'Altura proyectada de cadera',unit:'% of image height',max:100 },
  { key:'knee_spacing_pct',en:'Projected knee spacing',es:'Separación proyectada de rodillas',unit:'% of image width',max:100 },
] as const satisfies readonly {key:keyof ReplayValues;en:string;es:string;unit:string;max:number}[];

export function captureEvidenceDigest(result: CompletedAssessment) {
  const samples = result.measurements.samples;
  const ordered = samples.every((s,i)=>Number.isFinite(s.timestamp_ms) && (i===0 || s.timestamp_ms>samples[i-1].timestamp_ms));
  const durationMs = ordered && samples.length>=2 ? samples[samples.length-1].timestamp_ms-samples[0].timestamp_ms : null;
  const metrics = ordered ? metricSpecs.flatMap(spec=>{
    const values=samples.map(s=>s.values[spec.key]).filter((n):n is number=>typeof n==='number'&&Number.isFinite(n)&&n>=0&&n<=spec.max);
    if(values.length<2)return [];
    return [{...spec,minimum:Math.min(...values),maximum:Math.max(...values),samples:values.length}];
  }) : [];
  const squat = ordered && result.movement==='squat' && result.view==='side';
  const phases = squat && 'cycles' in result.measurements ? result.measurements : null;
  const withheld = phases?.reason && !['no_squat_detected','incomplete_squat'].includes(phases.reason);
  const reps = squat && !withheld && validRepetitionBoundaries(result.measurements) && metrics.some(m=>m.key==='left_knee_degrees'||m.key==='right_knee_degrees') ?
    result.measurements.repetition_timestamps_ms.length : null;
  const cycles: {side:KneeSide;reps:(RepObservation|null)[]}[] = squat ?
    (['left','right'] as const).map(side=>({side,reps:squatObservations(result.measurements,side)})) : [];
  return {
    movement:result.movement, name:movementNames[result.movement], view:result.view,
    capturedAt: result.frames[0]?.capturedAt ?? null,
    durationMs, sampleCount:ordered?samples.length:0,
    acceptedPct:captureQualityPercent(result.captureQuality.observed,result.captureQuality.accepted),
    metrics,reps,cycles,phases:phases?.cycles ?? [],review:formReview(result,reps), measured:measuredReview(result),
  };
}
export type CaptureEvidenceDigest = ReturnType<typeof captureEvidenceDigest>;
const format = (n:number) => Number(n.toFixed(1)).toString();

export function spokenCaptureEvidence(d:CaptureEvidenceDigest,language:'en'|'es') {
  const spanish=language==='es';
  const text=[spanish?`Registro temporal de ${d.name.es.toLowerCase()}.`:`Temporary ${d.name.en.toLowerCase()} replay.`];
  if(d.acceptedPct!==null)text.push(spanish?`Se aceptó el ${d.acceptedPct} por ciento de los fotogramas observados.`:`${d.acceptedPct} percent of observed frames were accepted.`);
  if(d.reps!==null)text.push(spanish?`El servidor detectó ${d.reps} ${d.reps===1?'repetición':'repeticiones'} de sentadilla.`:`The server detected ${d.reps} squat ${d.reps===1?'repetition':'repetitions'}.`);
  for(const m of d.metrics){
    const unit=spanish?(m.unit==='°'?'grados':m.key==='hip_height_pct'?'por ciento de la altura de la imagen':'por ciento del ancho de la imagen'):(m.unit==='°'?'degrees':m.unit.replace('%','percent'));
    text.push(spanish?`${m.es}: de ${format(m.minimum)} a ${format(m.maximum)} ${unit}.`:`${m.en}: ${format(m.minimum)} to ${format(m.maximum)} ${unit}.`);
  }
  if(!d.metrics.length)text.push(spanish?'No hay suficientes mediciones continuas para resumir.':'There are not enough measurements to summarize.');
  text.push(spanish?'Son mediciones proyectadas, no un diagnóstico, una predicción de lesión ni una autorización médica.':'These are projected observations, not a diagnosis, an injury prediction or medical clearance.');
  return text.join(' ');
}
function recordingTip(d: CaptureEvidenceDigest) {
  if (!d.metrics.length || (d.acceptedPct !== null && d.acceptedPct < 80))
    return 'The camera missed part of your movement. Use steady lighting and keep your whole body in view.';
  switch (d.movement) {
    case 'jump': return 'Leave space above your head and keep both feet visible until you settle after landing.';
    case 'running': return 'Keep the camera fixed beside the treadmill so you can compare consecutive steps.';
    case 'lunge': return 'Face the camera and leave enough room for your full step forward and back.';
    case 'deadlift': return 'Place the camera beside you at hip height so you can see the whole bend and return.';
    case 'squat': return 'Stand sideways and pause briefly before and after each squat so the camera catches both ends.';
  }
}
const esc=(value:string|number)=>String(value).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]!));

/** Standalone printable report. No account IDs, raw joint coordinates, medical history or external resources. */
export function printableCaptureEvidence(d:CaptureEvidenceDigest, language: 'en' | 'es' = 'en') {
  const summary = spanishReview(d);
  const observations = d.measured.observations.map(item => '<li><strong>'+esc(item.title[language])+'</strong><p>'+esc(item.detail[language])+'</p><p>'+esc(item.action[language])+'</p>'+(item.timestampMs === undefined ? '' : '<p>'+esc((item.timestampMs/1000).toFixed(2))+' s</p>')+'</li>').join('');
  const metricRows=d.metrics.map(m=>`<tr><td>${esc(m.en)}</td><td>${esc(format(m.minimum))}–${esc(format(m.maximum))} ${esc(m.unit)}</td><td>${m.samples}</td></tr>`).join('');
  const cycleRows=d.cycles.flatMap(side=>side.reps.map((rep,index)=>`<tr><td>${side.side} · ${index+1}</td><td>${rep?esc(rep.minimum)+'°':'Unavailable'}</td><td>${rep?esc((rep.bottomMs/1000).toFixed(2))+' s':'—'}</td><td>${rep?esc((rep.durationMs/1000).toFixed(2))+' s':'—'}</td></tr>`)).join('');
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Red Dead Lift | Local evidence record</title><style>
*{box-sizing:border-box}body{margin:0;background:#f1ece2;color:#272019;font:15px/1.6 system-ui,sans-serif}main{max-width:860px;margin:24px auto;padding:32px;background:#fffdf7;border:1px solid #c8b69b}header{border-bottom:4px solid #9b2b22;padding-bottom:20px;margin-bottom:24px}h1,h2{font-family:Georgia,serif;line-height:1.15}h1{font-size:34px;margin:8px 0}h2{font-size:22px;margin-top:28px}.kicker{font-size:12px;font-weight:800;text-transform:uppercase;letter-spacing:1.8px;color:#8a211e}.label{border-left:4px solid #9b2b22;background:#f5e9d8;padding:12px}table{border-collapse:collapse;width:100%;font-size:14px}td,th{padding:10px;text-align:left;border-bottom:1px solid #ded4c4}th{background:#efe7d9;font-size:12px;text-transform:uppercase}dl{display:grid;grid-template-columns:1fr 1fr;gap:12px}dl div{border:1px solid #ded4c4;padding:12px}dt{font-size:12px;text-transform:uppercase}dd{margin:5px 0 0;font-size:22px;font-weight:700}footer{border-top:1px solid #bba98f;padding-top:12px;margin-top:24px;font-size:12px;color:#635547}@media(max-width:520px){main{padding:18px;margin:0}td,th{padding:6px;font-size:12px}}@media print{body,main{background:white}main{border:0;margin:0;padding:0}tr,dl div{break-inside:avoid}h2{break-after:avoid}.screen-only{display:none}}summary{cursor:pointer;padding:16px 0;font-weight:700;color:#8a211e}details{margin-top:22px;border-top:1px solid #ccbda6}p{max-width:62ch}</style></head><body><main><header><span class="kicker">RED DEAD LIFT · FRONTIER</span></header>${language === 'es' ? `<section lang="es"><h1>Informe de movimiento</h1><h2>${esc(summary.title)}</h2><p>${esc(summary.detail)}</p><p>${esc(summary.next)}</p><p>Detente si sientes molestias. La cámara no puede confirmar que el ejercicio sea seguro para ti.</p><details><summary>Mediciones</summary><p>${esc(spokenCaptureEvidence(d,'es'))}</p></details></section>` : ''}<header><h1>Movement assessment report</h1><p>${esc(d.name.en)} · ${esc(d.view)} view</p>
${d.capturedAt && Number.isFinite(Date.parse(d.capturedAt)) ? `<time datetime="${esc(d.capturedAt)}">${esc(new Date(d.capturedAt).toLocaleString())}</time>` : ''}</header>
<p class="label"><strong>Temporary local replay.</strong> Save this report before leaving your results.</p>
<h2>${esc(d.review.title)}</h2><p>${esc(d.review.detail)}</p>
<h2>${language==='es'?'Observaciones medidas':'What the recording shows'}</h2>${observations?'<ol>'+observations+'</ol>':'<p>'+esc(language==='es'?'No hay observaciones fiables adicionales.':'No additional reliable observations are available.')+'</p>'}
<p><strong>${language==='es'?'Límites:':'Limits:'}</strong> ${esc(d.measured.limitations[language])}</p>
<h2>What to review</h2><p>${esc(reviewNextStep(d.movement))}</p>
${d.review.time !== undefined ? `<p>Key replay frame at ${esc((d.review.time/1000).toFixed(2))} s.</p>` : ''}
<h2>For your next recording</h2><p>${esc(recordingTip(d))}</p>
<p>Stop if you feel discomfort. A camera view alone cannot tell you whether a movement is safe for you.</p>
<details><summary>Show measurements and timing</summary>
${d.phases.length ? `<h2>Squat timing</h2><ol>${d.phases.map(rep => `<li>Start ${esc(rep.setup_ms)} ms · Bottom ${esc(rep.bottom_ms)} ms · Stand ${esc(rep.completion_ms)} ms</li>`).join('')}</ol>` : ''}
<h2>Recorded ranges</h2>${metricRows?`<table><thead><tr><th>Measurement</th><th>Observed range</th><th>Samples</th></tr></thead><tbody>${metricRows}</tbody></table>`:'<p>No sufficient measured range available.</p>'}
${cycleRows?`<h2>Each squat</h2><table><thead><tr><th>Knee / rep</th><th>Minimum</th><th>Deepest bend</th><th>Duration</th></tr></thead><tbody>${cycleRows}</tbody></table>`:''}
</details>
<footer>Video and personal details stay out of this report. <span class="screen-only">Choose Print in your browser to save a PDF.</span></footer></main></body></html>`;
}

export function spanishReview(d: CaptureEvidenceDigest) {
  const next = {
    squat: 'Observa cómo bajas y vuelves a ponerte de pie. Mantén un ritmo cómodo y no fuerces la profundidad.',
    jump: 'Revisa el aterrizaje a cámara lenta. Mantén ambos pies a la vista hasta recuperar el equilibrio.',
    running: 'Mira dónde aterriza el pie en el siguiente paso. Compara varios pasos desde el mismo ángulo.',
    deadlift: 'Observa cómo se desplazan las caderas hacia atrás y vuelven al inicio. Practica sin peso.',
    lunge: 'Mira la trayectoria de la rodilla al avanzar y al volver. Deja espacio para que se vea el paso completo.',
  }[d.movement];
  const title = d.reps == null ? d.name.es : d.reps === 1 ? '1 sentadilla completa' : d.reps + ' sentadillas completas';
  let detail = 'No hay datos suficientes para valorar el movimiento. Comprueba el encuadre y la iluminación.';
  if (d.review.time !== undefined) {
    detail = d.movement === 'jump' ? 'Aquí se ve la posición más alta de las caderas.'
      : 'En este momento se ve la mayor flexión de la rodilla.';
    if (d.movement === 'squat' && d.view === 'side') {
      detail = d.reps ? 'La cámara registró la posición de pie, la bajada y la vuelta al inicio.'
        : d.reps === 0 ? 'No se detectó un ciclo completo. Comprueba que se vean la cadera, la rodilla y el tobillo desde el inicio hasta el final.'
        : 'No se pudo confirmar el número de repeticiones.';
    }
  }
  return {title, detail, next};
}
