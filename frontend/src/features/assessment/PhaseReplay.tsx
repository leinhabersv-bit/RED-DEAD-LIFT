import { useState } from 'react';
import type { SquatReplay } from '../../types/contracts.ts';
import { phaseLabels } from './squatPhases.ts';

export function PhaseReplay({ report, jump }: { report: SquatReplay; jump: (time:number) => void }) {
  const [index, setIndex] = useState(0);
  const cycle = report.cycles[index];
  if (!cycle) return null;
  return <section className="phase-review" aria-label="Squat phases">
    <header>
      <strong>Rep {index + 1} · {report.side} knee</strong>
      <span>{((cycle.completion_ms - cycle.setup_ms) / 1000).toFixed(2)} s</span>
      {report.cycles.length > 1 && <select aria-label="Review repetition" value={index} onChange={e => setIndex(Number(e.target.value))}>
        {report.cycles.map((rep, i) => <option key={rep.completion_ms} value={i}>Rep {i + 1}</option>)}
      </select>}
    </header>
    <p>Choose a phase to replay its first detected frame.</p>
    <div className="phase-steps">
      {phaseLabels.map(([key, label]) => {
        const time = cycle[key];
        const sample = report.samples.find(s => s.timestamp_ms === time);
        return <button key={key} type="button" onClick={() => jump(time)}>
          <span>{label}</span>
          <strong>{sample?.values.knee_angle}°</strong>
          <small>{(time / 1000).toFixed(2)}s</small>
        </button>;
      })}
    </div>
  </section>;
}
