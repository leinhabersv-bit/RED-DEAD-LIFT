import { formReview, reviewNextStep } from './formReview.ts';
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
    metrics,reps,cycles,phases:phases?.cycles ?? [],review:formReview(result,reps),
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
const esc=(value:string|number)=>String(value).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]!));

/** Standalone printable report. No account IDs, raw joint coordinates, medical history or external resources. */
export function printableCaptureEvidence(d:CaptureEvidenceDigest) {
  const metricRows=d.metrics.map(m=>`<tr><td>${esc(m.en)}</td><td>${esc(format(m.minimum))}–${esc(format(m.maximum))} ${esc(m.unit)}</td><td>${m.samples}</td></tr>`).join('');
  const cycleRows=d.cycles.flatMap(side=>side.reps.map((rep,index)=>`<tr><td>${side.side} · ${index+1}</td><td>${rep?esc(rep.minimum)+'°':'Unavailable'}</td><td>${rep?esc((rep.bottomMs/1000).toFixed(2))+' s':'—'}</td><td>${rep?esc((rep.durationMs/1000).toFixed(2))+' s':'—'}</td></tr>`)).join('');
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Red Dead Lift | Local evidence record</title><style>
*{box-sizing:border-box}body{margin:0;background:#f1ece2;color:#272019;font:15px/1.6 system-ui,sans-serif}main{max-width:860px;margin:24px auto;padding:32px;background:#fffdf7;border:1px solid #c8b69b}header{border-bottom:4px solid #9b2b22;padding-bottom:20px;margin-bottom:24px}h1,h2{font-family:Georgia,serif;line-height:1.15}h1{font-size:34px;margin:8px 0}h2{font-size:22px;margin-top:28px}.kicker{font-size:12px;font-weight:800;text-transform:uppercase;letter-spacing:1.8px;color:#8a211e}.label{border-left:4px solid #9b2b22;background:#f5e9d8;padding:12px}table{border-collapse:collapse;width:100%;font-size:14px}td,th{padding:10px;text-align:left;border-bottom:1px solid #ded4c4}th{background:#efe7d9;font-size:12px;text-transform:uppercase}dl{display:grid;grid-template-columns:1fr 1fr;gap:12px}dl div{border:1px solid #ded4c4;padding:12px}dt{font-size:12px;text-transform:uppercase}dd{margin:5px 0 0;font-size:22px;font-weight:700}footer{border-top:1px solid #bba98f;padding-top:12px;margin-top:24px;font-size:12px;color:#635547}@media(max-width:520px){main{padding:18px;margin:0}td,th{padding:6px;font-size:12px}}@media print{body,main{background:white}main{border:0;margin:0;padding:0}tr,dl div{break-inside:avoid}h2{break-after:avoid}.screen-only{display:none}}</style></head><body><main><header><span class="kicker">RED DEAD LIFT · FRONTIER</span><h1>Movement assessment report</h1><p>${esc(d.name.en)} · ${esc(d.view)} view</p>
${d.capturedAt && Number.isFinite(Date.parse(d.capturedAt)) ? `<time datetime="${esc(d.capturedAt)}">${esc(new Date(d.capturedAt).toLocaleString())}</time>` : ''}</header>
<p class="label"><strong>Temporary local replay.</strong> Based on server-calculated 2D measurements; not a trusted account assessment or a medical report. No score or injury prediction is supplied.</p>
<dl><div><dt>Retained measurement samples</dt><dd>${d.sampleCount}</dd></div><div><dt>Accepted tracking</dt><dd>${d.acceptedPct===null?'Unavailable':d.acceptedPct+'%'}</dd></div><div><dt>Measurement duration</dt><dd>${d.durationMs===null?'Unavailable':esc((d.durationMs/1000).toFixed(2))+' s'}</dd></div>${d.movement==='squat'?`<div><dt>Server-detected squat repetitions</dt><dd>${d.reps===null?'Not available':d.reps}</dd></div>`:''}</dl>
<h2>${esc(d.review.title)}</h2><p>${esc(d.review.detail)}</p>
<h2>What to review</h2><p>${esc(reviewNextStep(d.movement))}</p>
${d.review.time !== undefined ? `<p>Key replay frame at ${esc((d.review.time/1000).toFixed(2))} s.</p>` : ''}
${d.phases.length ? `<h2>Squat phases</h2><ol>${d.phases.map(rep => `<li>Start ${esc(rep.setup_ms)} ms · Down ${esc(rep.descent_ms)} ms · Bottom ${esc(rep.bottom_ms)} ms · Up ${esc(rep.ascent_ms)} ms · Stand ${esc(rep.completion_ms)} ms</li>`).join('')}</ol>` : ''}
<h2>Projected measurements</h2>${metricRows?`<table><thead><tr><th>Measurement</th><th>Observed range</th><th>Samples</th></tr></thead><tbody>${metricRows}</tbody></table>`:'<p>No sufficient measured range available.</p>'}
${cycleRows?`<h2>Repetition evidence</h2><table><thead><tr><th>Knee / rep</th><th>Minimum</th><th>Bottom timestamp</th><th>Observed cycle</th></tr></thead><tbody>${cycleRows}</tbody></table>`:''}
<h2>Interpretation limits</h2><p>Measurements depend on camera angle, framing and visible joints. Tracking acceptance is not an accuracy or safety score. Changes in angle or cycle duration do not prove fatigue, unsafe movement or recovery. Missing evidence is not estimated. Stop if discomfort occurs and seek appropriate professional review.</p>
<footer>Raw video, landmark coordinates, account identifiers and medical history are omitted. <span class="screen-only">Use your browser’s Print function to save a local PDF.</span></footer></main></body></html>`;
}
