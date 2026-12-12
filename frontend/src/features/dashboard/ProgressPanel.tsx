import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { Activity, Bell, Check, PlusCircle } from 'lucide-react';

import { parseLiveProgress, type LiveProgressTrend } from './liveProgress.ts';
import type { Movement } from '../../types/contracts.ts';
import { downloadAssessmentPdf, toAssessmentUuid, type TokenProvider } from '../assessment/p3Api.ts';
import {
  buildLocalSessionSummary,
  normalizeAlertsPayload,
  normalizePainTrendsPayload,
  normalizeProgressPayload,
  type NormalizedAlertItem,
  type NormalizedPainTrend,
  type NormalizedProgressSession,
} from '../coaching/p4Logic.ts';

const AccountSymptomCheckIn = lazy(() => import('./components/AccountSymptomCheckIn.tsx').then(module => ({ default: module.AccountSymptomCheckIn })));
const LiveProgressChart = lazy(() => import('./components/LiveProgressChart.tsx').then(module => ({ default: module.LiveProgressChart })));

type PracticeReceipt = { id: string; movement: Movement; completion_percent: number; notes: string; recorded_at: string };

export interface ProgressPanelProps {
  assessmentId?: string;
  sessionId?: string;
  movement?: Movement;
  reps?: number;
  qualityPct?: number | null;
  getToken?: TokenProvider;
}

export function ProgressPanel({
  assessmentId,
  sessionId,
  movement,
  reps,
  qualityPct,
  getToken,
}: ProgressPanelProps) {
  const activeIds = { assessmentId, sessionId, movement };
  const [trends, setTrends] = useState<LiveProgressTrend[]>([]);
  const [sessions, setSessions] = useState<NormalizedProgressSession[]>([]);
  const [practiceSummary, setPracticeSummary] = useState<string | null>(null);
  const [interpretation, setInterpretation] = useState<string | null>(null);
  const [alerts, setAlerts] = useState<NormalizedAlertItem[]>([]);
  const [painTrends, setPainTrends] = useState<NormalizedPainTrend[]>([]);
  const [loading, setLoading] = useState(false);
  const [syncedToken, setSyncedToken] = useState<string | null>(null);
  const [actionBusy, setActionBusy] = useState(false);
  const [statusNote, setStatusNote] = useState('');

  const token = getToken?.() || null;
  const [dataToken, setDataToken] = useState<string | null>(null);
  const [currentAlertIds, setCurrentAlertIds] = useState<string[] | null>(null);
  const [dualWarning, setDualWarning] = useState(false);
  const [practicePercent, setPracticePercent] = useState('');
  const [pendingPractice, setPendingPractice] = useState<PracticeReceipt | null>(null);
  const requestRef = useRef<AbortController | null>(null);
  const actionRef = useRef(false);

  const fetchDashboard = useCallback(async () => {
    const currentToken = getToken?.();
    requestRef.current?.abort();
    setSyncedToken(null);
    if (!currentToken) { setDataToken(null); setLoading(false); return; }
    const controller = new AbortController();
    requestRef.current = controller;
    const current = () => !controller.signal.aborted && getToken?.() === currentToken && requestRef.current === controller;
    setLoading(true);
    setStatusNote('');
    try {
      const response = await fetch('/api/progress', { headers: { Authorization: `Bearer ${currentToken}` }, signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10000)]) });
      if (!current()) return;
      if (!response.ok) {
        setStatusNote(response.status === 401 ? 'Sign in again to sync progress history.' : 'Account history could not be refreshed. Any previous results are out of date.');
        return;
      }
      const raw = await response.json() as Record<string, unknown>;
      if (!current()) return;
      if (!raw || !Array.isArray(raw.assessments) || !Array.isArray(raw.movement_trends)) throw new Error('Unexpected progress response');
      const parsed = normalizeProgressPayload(raw);
      const dual = raw.dual_verification as { current_symptom_alert_ids?: unknown; movement_improved_with_symptom_alert?: boolean } | undefined;
      const ids = Array.isArray(dual?.current_symptom_alert_ids) && dual.current_symptom_alert_ids.every(id => typeof id === 'string') ? dual.current_symptom_alert_ids as string[] : null;
      const alertData = raw.alerts as { alerts?: unknown } | undefined;
      const painData = raw.pain_trends as { trends?: unknown } | undefined;
      setTrends(parseLiveProgress(raw));
      setSessions(parsed.sessions);
      setPracticeSummary(parsed.practiceSummary);
      setInterpretation(parsed.interpretation);
      setAlerts(normalizeAlertsPayload(alertData));
      setPainTrends(normalizePainTrendsPayload(painData));
      setCurrentAlertIds(ids);
      setDualWarning(dual?.movement_improved_with_symptom_alert === true);
      setDataToken(currentToken);
      if (ids !== null && Array.isArray(alertData?.alerts) && Array.isArray(painData?.trends)) setSyncedToken(currentToken);
      else setStatusNote('Some safety or symptom data is unavailable. Practice logging is paused.');
    } catch {
      if (current()) setStatusNote('Account data could not be refreshed. Previous results, if shown, are out of date.');
    } finally {
      if (current()) setLoading(false);
    }
  }, [getToken]);

  useEffect(() => {
    setDataToken(null);
    setCurrentAlertIds(null);
    setPendingPractice(null);
    setPracticePercent('');
    setStatusNote('');
    let active = true;
    queueMicrotask(() => { if (active) void fetchDashboard(); });
    return () => { active = false; requestRef.current?.abort(); };
  }, [token, activeIds.sessionId, fetchDashboard]);

  const fresh = Boolean(token && syncedToken === token);
  const visible = Boolean(token && dataToken === token);
  const safetyHold = !fresh || currentAlertIds === null || currentAlertIds.some(id => !alerts.some(alert => alert.id === id)) || alerts.some(alert => (alert.severity === 'urgent' || alert.severity === 'consult') && (currentAlertIds.includes(alert.id) || !alert.acknowledged));

  async function handleAcknowledgeAlert(alertId: string) {
    const currentToken = getToken?.();
    if (!currentToken || actionRef.current || !fresh) return;
    actionRef.current = true;
    setActionBusy(true);
    setStatusNote('');
    try {
      const res = await fetch(`/api/alerts/${encodeURIComponent(alertId)}/acknowledge`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${currentToken}` },
        signal: AbortSignal.timeout(6000),
      });
      if (getToken?.() !== currentToken) return;
      if (res.ok) {
        setAlerts((prev) =>
          prev.map((item) => (item.id === alertId ? { ...item, acknowledged: true } : item)),
        );
      } else {
        setStatusNote('Alert could not be acknowledged. Please retry.');
      }
    } catch {
      if (getToken?.() === currentToken) setStatusNote('Could not reach the alert service. Please retry.');
    } finally {
      actionRef.current = false;
      setActionBusy(false);
    }
  }

  async function handleLogPractice() {
    const currentToken = getToken?.();
    if (!currentToken || !activeIds.movement || safetyHold || actionRef.current || practicePercent === '') return;
    const percent = Number(practicePercent);
    if (!Number.isInteger(percent) || percent < 0 || percent > 100) return;
    actionRef.current = true;
    setActionBusy(true);
    setStatusNote('');
    const receipt = pendingPractice ?? {
      id: typeof crypto.randomUUID === 'function' ? crypto.randomUUID() : toAssessmentUuid(`practice-${Date.now()}`),
      movement: activeIds.movement, completion_percent: percent,
      notes: 'Self-reported past practice; not a verified exercise assessment.',
      recorded_at: new Date(Date.now() - 1000).toISOString(),
    };
    setPendingPractice(receipt);
    try {
      const res = await fetch('/api/progress', {
        method: 'POST', headers: { Authorization: `Bearer ${currentToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(receipt), signal: AbortSignal.timeout(6000),
      });
      if (getToken?.() !== currentToken) return;
      if (res.ok) {
        setPendingPractice(null); setPracticePercent('');
        await fetchDashboard();
        if (getToken?.() === currentToken) setStatusNote('Self-reported practice logged.');
      } else setStatusNote('Practice was not confirmed. Retry the same receipt to avoid duplicates.');
    } catch {
      if (getToken?.() === currentToken) setStatusNote('Practice was not confirmed. Retry the same receipt when connected.');
    } finally {
      actionRef.current = false; setActionBusy(false);
    }
  }

  const localSummary = activeIds.assessmentId && activeIds.sessionId && activeIds.movement ? buildLocalSessionSummary({
    assessmentId: activeIds.assessmentId,
    sessionId: activeIds.sessionId,
    movement: activeIds.movement,
    reps,
    qualityPct,
  }) : null;

  return (
    <section className="p3-panel p3-paper p4-dossier p4-progress" aria-label="Progress and Alerts">
      <header className="p4-masthead">
        <div><span className="p4-kicker">Your training record</span><h2>Progress &amp; recovery</h2>
          <p>Track recorded sessions and review changes over time.</p></div>
        <Activity size={24} aria-hidden="true" />
        <span className="p4-status" role="status">{!token ? 'On device' : loading ? 'Loading' : syncedToken === token ? 'Account data loaded' : 'Not synced'}</span>
      </header>
      <div className="p4-dossier-body">
        {localSummary && <dl className="p4-metrics">
          <div><dt>Movement</dt><dd>{localSummary.movement}</dd></div>
          <div><dt>Session</dt><dd>{localSummary.repsLabel}</dd></div>
          <div><dt>Capture quality</dt><dd>{localSummary.qualityLabel}</dd></div>
        </dl>}
        {!token ? <p className="p4-empty">Sign in to view recorded progress, pain trends and safety alerts.</p> : <>
          {loading && <p className="p4-empty" role="status">Loading your training record…</p>}
          {statusNote && <p className="p3-callout" role="status">{statusNote}</p>}
          {visible && dualWarning && <p className="p3-callout danger" role="alert">Movement scores improved while symptom alerts remain active. This does not establish recovery; follow the safety guidance.</p>}
          {visible && !fresh && <p className="p4-note">Previously loaded account data is not current.</p>}
          {visible && alerts.length > 0 && <section className="p4-section p4-alerts">
            <h3><Bell size={17} aria-hidden="true" /> Safety alerts</h3>
            <ul className="p4-record-list">{alerts.map(alert => <li key={alert.id} className="p4-alert" data-severity={alert.severity}>
              <div><span className="p4-alert-label">{alert.severity} · {currentAlertIds?.includes(alert.id) ? 'Current symptom alert' : 'Alert history'}</span><p>{alert.message}</p><p className="p4-note">{alert.action}</p></div>
              {alert.acknowledged ? <span className="p4-note"><Check size={14} aria-hidden="true" /> Acknowledged</span> :
                <button type="button" className="p3-btn" disabled={actionBusy || !fresh} onClick={() => { void handleAcknowledgeAlert(alert.id); }}>Acknowledge</button>}
            </li>)}</ul>
          </section>}
          {visible && <Suspense fallback={<p className="p4-note">Loading chart…</p>}><LiveProgressChart trends={trends} /></Suspense>}
          {visible && sessions.length > 0 ? <section className="p4-section">
            <h3>Recent sessions</h3>
            <ul className="p4-record-list">{sessions.slice(0,5).map(entry => <li key={entry.sessionId}>
              <div><strong>{entry.movementLabel}</strong><p className="p4-note">{entry.safetyStatus} · {entry.detailLabel}</p><time>{entry.dateLabel}</time>{entry.limitations?.length ? <p className="p4-note">{entry.limitations.join('; ')}</p> : null}</div>
              {entry.reportId && <button type="button" className="p3-btn" onClick={async () => {
                const outcome = await downloadAssessmentPdf(entry.reportId!, getToken);
                if (getToken?.() === token) setStatusNote(outcome.message);
              }}>Download PDF</button>}
            </li>)}</ul>

          </section> : !loading && syncedToken === token && <p className="p4-empty">No prior server sessions recorded yet.</p>}
          {visible && practiceSummary && <p className="p4-note">{practiceSummary} (self-reported)</p>}
          {visible && interpretation && <p className="p4-note">{interpretation}</p>}
          {visible && painTrends.length > 0 && <section className="p4-section"><h3>Reported discomfort</h3>
            <ul className="p4-record-list">{painTrends.map((trend, idx) => <li key={`${trend.region}-${idx}`}><div><strong>{trend.region}{trend.side ? ' · ' + trend.side : ''}</strong><p className="p4-note">{trend.status}{trend.change != null ? ' · Change: ' + trend.change : ''}</p>{trend.reason && <p className="p4-note">{trend.reason}</p>}</div><span className="p4-note">{trend.spanDays} days</span></li>)}</ul>
          </section>}
          <div className="p4-actions">
            <button type="button" className="p3-btn" disabled={loading || actionBusy} onClick={() => { void fetchDashboard(); }}>Refresh progress</button>
          </div>
          {!localSummary && <Suspense fallback={<p className="p4-note">Loading symptom check-in…</p>}><AccountSymptomCheckIn getToken={getToken} onStart={() => { requestRef.current?.abort(); setSyncedToken(null); setLoading(false); }} onRefresh={fetchDashboard} /></Suspense>}
          {localSummary && <section className="p4-section"><h3>Log past practice</h3><p className="p4-note">Self-report the portion actually completed. This is not a recommendation or medical clearance.</p>
            {safetyHold && <p className="p4-note">Logging is paused until current safety information is available and any active hold is reviewed.</p>}
            <label className="p3-field">Completion (%)<input type="number" min={0} max={100} step={1} value={practicePercent} disabled={Boolean(pendingPractice) || actionBusy || safetyHold} onChange={event => setPracticePercent(event.target.value)} /></label>
            <button type="button" className="p3-btn primary" disabled={loading || actionBusy || safetyHold || practicePercent === '' || !Number.isInteger(Number(practicePercent)) || Number(practicePercent) < 0 || Number(practicePercent) > 100} onClick={() => { void handleLogPractice(); }}><PlusCircle size={16} aria-hidden="true" /> {pendingPractice ? 'Retry same receipt' : 'Save self-reported practice'}</button>
          </section>}
        </>}
      </div>
    </section>
  );
}
