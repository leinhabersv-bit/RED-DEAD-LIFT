import { useMemo, useState } from 'react';
import { describeRepChange, squatObservations, type KneeSide } from './repetitionEvidence.ts';
import type { CompletedAssessment } from './p3Types.ts';

export function RepetitionEvidence({ result, onJump }: { result: CompletedAssessment; onJump: (timestamp: number) => void }) {
  const [side,setSide] = useState<KneeSide>(() => squatObservations(result.measurements,'left').some(Boolean) ? 'left' : 'right');
  const observations = useMemo(() => squatObservations(result.measurements,side),[result.measurements,side]);
  const change = describeRepChange(observations);
  if (result.movement !== 'squat' || result.view !== 'side') return null;
  return <section className="p3-panel p3-paper p4-dossier-body" aria-label="Measured repetition consistency">
    <div className="p4-section-head"><div><span className="p4-chat-kicker">Measured evidence · local preview</span><h2>Movement consistency</h2></div>
      <label>Visible knee <select value={side} onChange={event => setSide(event.target.value as KneeSide)}><option value="left">Left</option><option value="right">Right</option></select></label></div>
    <p>Compare projected knee angles at the bottom of server-detected squat repetitions. Select a measurement to inspect the corresponding frame.</p>
    {observations.length === 0 ? <p className="p4-empty">No complete squat repetitions were detected.</p> : <ul className="p4-record-list">
      {observations.map((rep,index) => <li key={index}><div><strong>Rep {index+1}</strong><p className="p4-note">{rep ? rep.minimum+'° minimum · '+(rep.durationMs/1000).toFixed(2)+'s observed cycle' : 'Insufficient continuous evidence for this knee'}</p></div>
      {rep && <button className="p3-btn" type="button" onClick={() => onJump(rep.bottomMs)}>Review {(rep.bottomMs/1000).toFixed(1)}s</button>}</li>)}
    </ul>}
    {change ? <dl className="p4-metrics"><div><dt>First → last minimum</dt><dd>{change.angleChange>0?'+':''}{change.angleChange}°</dd></div><div><dt>Across-rep range</dt><dd>{change.range}°</dd></div><div><dt>Cycle time change</dt><dd>{change.durationChangeMs>0?'+':''}{(change.durationChangeMs/1000).toFixed(2)}s</dd></div></dl> :
      <p className="p4-note">A trend requires at least two complete, continuously visible repetitions. Missing observations are not estimated.</p>}
    <p className="p4-note">A changing angle or cycle duration is an observation, not proof of fatigue, unsafe form or injury risk. No prediction or clinical threshold has been validated.</p>
  </section>;
}
