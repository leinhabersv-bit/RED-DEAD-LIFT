import { SessionComparison } from './SessionComparison.tsx';
import type { TokenProvider } from '../../assessment/p3Api.ts';
import { useState } from 'react';
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import type { LiveProgressTrend } from '../liveProgress.ts';

export function LiveProgressChart({ trends, getToken }: { trends: LiveProgressTrend[]; getToken?: TokenProvider }) {
  const [selection, setSelection] = useState('');
  const active = trends.find(trend => trend.movement === selection) ?? trends[0];
  if (!active) return <section className="p4-section"><h3>Movement progress</h3><p className="p4-empty">No comparable recorded scores yet. Missing observations are not estimated.</p></section>;
  const points = active.points.slice(-8).map((point, index) => ({
    ...point, label: `${Math.max(0, active.points.length - 8) + index + 1}`,
  }));
  return <section className="p4-section p4-live-chart" aria-label="Recorded movement progress">
    <div className="p4-section-head"><h3>Movement progress</h3>
    <label className="p3-field">Exercise
      <select value={active.movement} onChange={event => setSelection(event.target.value)}>
        {trends.map(trend => <option key={trend.movement} value={trend.movement}>{trend.movement.charAt(0).toUpperCase() + trend.movement.slice(1)}</option>)}
      </select>
    </label></div>
    <div className="p4-chart-plot">
      <ResponsiveContainer width="100%" height="100%">
        <BarChart data={points} margin={{ left: 0, right: 8, top: 8, bottom: 8 }}>
          <CartesianGrid stroke="#c9ae8c" vertical={false} strokeDasharray="3 3" />
          <XAxis dataKey="label" tick={{ fontSize: 10, fill: '#503a2b' }} />
          <YAxis domain={[0,100]} width={32} tick={{ fontSize: 10, fill: '#503a2b' }} />
          <Tooltip labelFormatter={label => `Session ${label}`} contentStyle={{ background: "#f4e8d0", border: "1px solid #a9835f", color: "#2e1912", fontSize: 13 }} />
          <Bar dataKey="score" name="Comparable score" fill="#a91e20" maxBarSize={42} radius={[3,3,0,0]} isAnimationActive={false} />
        </BarChart>
      </ResponsiveContainer>
    </div>
    <ul className="p4-chart-values">{points.map(point => <li key={point.sessionId}><span>{point.date.slice(0,10)} · {point.status.replace(/_/g, ' ')}</span><strong>{point.score === null ? 'Unavailable' : point.score.toFixed(1)}</strong></li>)}</ul>
    {active.limitations.length > 0 && <p className="p4-note">Comparison limitations: {active.limitations.join('; ')}.</p>}
    <p className="p3-field-note">Server-recorded comparable scores only. Movement performance does not establish medical recovery or exercise clearance.</p>
    {getToken && <SessionComparison key={active.movement} trend={active} getToken={getToken} />}
  </section>;
}
