import { useState } from 'react';
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import type { LiveProgressTrend } from '../liveProgress.ts';

export function LiveProgressChart({ trends }: { trends: LiveProgressTrend[] }) {
  const [selection, setSelection] = useState('');
  const active = trends.find(trend => trend.movement === selection) ?? trends[0];
  if (!active) return <p className="p3-field-note">No comparable recorded scores yet. Missing observations are not estimated.</p>;
  const points = active.points.slice(-8).map((point, index) => ({
    ...point, label: `${index + 1} · ${point.date.slice(5,10)}`,
  }));
  return <section className="p4-live-chart" aria-label="Recorded movement progress">
    <h3>Movement progress</h3>
    <label className="p3-field">Exercise
      <select value={active.movement} onChange={event => setSelection(event.target.value)}>
        {trends.map(trend => <option key={trend.movement} value={trend.movement}>{trend.movement}</option>)}
      </select>
    </label>
    <div style={{ width: '100%', height: 220, minWidth: 0 }}>
      <ResponsiveContainer width="100%" height="100%">
        <BarChart data={points} margin={{ left: 0, right: 8, top: 8, bottom: 8 }}>
          <CartesianGrid stroke="#c9ae8c" vertical={false} strokeDasharray="3 3" />
          <XAxis dataKey="label" tick={{ fontSize: 10, fill: '#503a2b' }} />
          <YAxis domain={[0,100]} width={32} tick={{ fontSize: 10, fill: '#503a2b' }} />
          <Tooltip />
          <Bar dataKey="score" name="Comparable score" fill="#a91e20" maxBarSize={42} isAnimationActive={false} />
        </BarChart>
      </ResponsiveContainer>
    </div>
    <ul className="p3-findings-list">{points.map(point => <li key={point.sessionId}><span>{point.date.slice(0,10)}</span><strong>{point.score.toFixed(1)}</strong></li>)}</ul>
    <p className="p3-field-note">Server-recorded comparable scores only. Movement performance does not establish medical recovery or exercise clearance.</p>
  </section>;
}
