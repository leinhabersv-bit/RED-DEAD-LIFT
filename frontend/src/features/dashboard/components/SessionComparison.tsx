import { useEffect, useRef, useState, type FormEvent } from 'react';
import { comparisonSummary, type LiveProgressTrend } from '../liveProgress.ts';
import type { TokenProvider } from '../../assessment/p3Api.ts';

export function SessionComparison({ trend, getToken }: { trend: LiveProgressTrend; getToken: TokenProvider }) {
  const [result, setResult] = useState<ReturnType<typeof comparisonSummary>>(null);
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const active = useRef<AbortController | null>(null);
  useEffect(() => () => active.current?.abort(), []);
  const points = trend.points;
  if (points.length < 2) return null;
  async function compare(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const token = getToken();
    if (!token || active.current) return;
    const form = new FormData(event.currentTarget);
    const first = Number(form.get('first'));
    const last = Number(form.get('last'));
    setResult(null);
    if (first >= last) {
      setMessage('Select an earlier baseline and a later follow-up.');
      return;
    }
    const baseline = points[first].sessionId;
    const reassessment = points[last].sessionId;
    const query = new URLSearchParams({ movement: trend.movement, baseline_session_id: baseline, reassessment_session_id: reassessment });
    const controller = new AbortController();
    active.current = controller;
    setBusy(true);
    setMessage('');
    try {
      const response = await fetch('/api/progress?' + query, {
        headers: { Authorization: 'Bearer ' + token },
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10000)]),
      });
      const summary = response.ok ? comparisonSummary(await response.json(), trend.movement, baseline, reassessment) : null;
      if (controller.signal.aborted || getToken() !== token) return;
      if (!summary) throw new Error('Comparison unavailable');
      setResult(summary);
    } catch {
      if (!controller.signal.aborted && getToken() === token) setMessage('Comparison unavailable. Refresh progress and try again.');
    } finally {
      active.current = null;
      if (!controller.signal.aborted) setBusy(false);
    }
  }
  return <form className="p3-account-form" onSubmit={compare} onChange={() => { setMessage(''); setResult(null); }}>
    <h3>Compare saved sessions</h3>
    <div className="p3-row2">
      {['first', 'last'].map(name => <label key={name} className="p3-field">{name === 'first' ? 'Baseline' : 'Follow-up'}
        <select name={name} defaultValue={name === 'first' ? 0 : points.length - 1} disabled={busy}>
          {points.map((point, index) => <option value={index} key={point.sessionId}>{index + 1} · {new Date(point.date).toLocaleString()}</option>)}
        </select>
      </label>)}
    </div>
    <button className="p3-btn" disabled={busy}>{busy ? 'Comparing…' : 'Compare sessions'}</button>
    {message && <p role="status">{message}</p>}
    {result && <div role="status">
      {result.warning && <p className="p3-callout danger">Safety alerts remain active. Review them before continuing.</p>}
      <strong>{result.status}</strong>
      {result.metrics.map(line => <p className="p4-note" key={line}>{line}</p>)}
      {!result.metrics.length && <p>No comparable changes available.</p>}
      <p className="p4-note">{result.limitations.join(' · ')}</p>
    </div>}
  </form>;
}
