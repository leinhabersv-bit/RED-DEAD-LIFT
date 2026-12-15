import { RecentActivity } from './RecentActivity.tsx';
import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { Activity, Bell, Check, PlusCircle } from 'lucide-react';

import { currentAlertSnapshot, parseLiveProgress, progressHoldMessage, type LiveProgressTrend } from './liveProgress.ts';
import type { Movement } from '../../types/contracts.ts';
import { ReportControls } from './ReportControls.tsx';
import { toAssessmentUuid, type TokenProvider } from '../assessment/p3Api.ts';
import {
  buildLocalSessionSummary,
  normalizeAlertsPayload,
  normalizePainTrendsPayload,
  normalizeProgressPayload, filterSessions,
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
  onSafetyHold?: (message: string) => void;
}

export function ProgressPanel({
  assessmentId,
  sessionId,
  movement,
  reps,
  qualityPct,
  getToken,
  onSafetyHold,
}: ProgressPanelProps) {
  const activeIds = { assessmentId, sessionId, movement };
  const [trends, setTrends] = useState<LiveProgressTrend[]>([]);
  const [movementFilter, setMovementFilter] = useState('');
  const [protocolFilter, setProtocolFilter] = useState('');
  const [reportsOnly, setReportsOnly] = useState(false);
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
  const [currentAlerts, setCurrentAlerts] = useState<ReturnType<typeof currentAlertSnapshot>>(null);
  const currentAlertIds = currentAlerts?.ids ?? null;
  const [dualWarning, setDualWarning] = useState(false);
  const [practicePercent, setPracticePercent] = useState('');
  const [practiceNotes, setPracticeNotes] = useState('');
  const [pendingPractice, setPendingPractice] = useState<PracticeReceipt | null>(null);
  const requestRef = useRef<AbortController | null>(null);
  const actionRef = useRef(false);

  const fetchDashboard = useCallback(async (refreshSafety = false) => {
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
      const options: RequestInit = {
        headers: { Authorization: `Bearer ${currentToken}` },
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10000)]),
        cache: 'no-store',
      };
      const response = await fetch('/api/progress', options);
      if (!current()) return;
      if (!response.ok) {
        setStatusNote(response.status === 401 ? 'Sign in again to sync progress history.' : 'Account history could not be refreshed. Any previous results are out of date.');
        return;
      }
      const raw = await response.json() as Record<string, unknown>;
      if (!current()) return;
      if (!raw || !Array.isArray(raw.assessments) || !Array.isArray(raw.movement_trends)) throw new Error('Unexpected progress response');
      // Propagate verified current restrictions immediately, even if an optional refresh subsequently fails.
      const initialHold = progressHoldMessage(raw);
      if (initialHold) onSafetyHold?.(initialHold);
      // Initial progress already includes both snapshots. An explicit refresh
      // asks for current alerts and individual symptom readings as well.
      if (refreshSafety) {
        const [alerts, trends] = await Promise.all([
          fetch('/api/alerts', options), fetch('/api/pain/trends', options),
        ]);
        if (!current()) return;
        if (!alerts.ok || !trends.ok) throw new Error('Safety refresh incomplete');
        const [latestAlerts, latestTrends] = await Promise.all([alerts.json(), trends.json()]);
        if (!current()) return;
        const previous = currentAlertSnapshot(raw);
        const latest = currentAlertSnapshot({ alerts: latestAlerts });
        const latestHold = progressHoldMessage({ alerts: latestAlerts });
        if (latestHold && latestHold !== initialHold) onSafetyHold?.(latestHold);
        if (!latest || !previous || previous.severity !== latest.severity ||
            previous.ids.length !== latest.ids.length || previous.ids.some(id => !latest.ids.includes(id))) {
          setStatusNote('Safety records changed during refresh. Refresh again before logging practice.');
          return;
        }
        raw.alerts = latestAlerts;
        raw.pain_trends = latestTrends;
      }
      const parsed = normalizeProgressPayload(raw);
      const dual = raw.dual_verification as { current_symptom_alert_ids?: unknown; movement_improved_with_symptom_alert?: boolean } | undefined;
      const snapshot = currentAlertSnapshot(raw);
      const alertData = raw.alerts as { alerts?: unknown } | undefined;
      const painData = raw.pain_trends as { trends?: unknown } | undefined;
      setTrends(parseLiveProgress(raw));
      setSessions(parsed.sessions);
      setPracticeSummary(parsed.practiceSummary);
      setInterpretation(parsed.interpretation);
      setAlerts(normalizeAlertsPayload(alertData));
      setPainTrends(normalizePainTrendsPayload(painData));
      setCurrentAlerts(snapshot);
      setDualWarning(dual?.movement_improved_with_symptom_alert === true);
      setDataToken(currentToken);
      if (snapshot !== null && Array.isArray(painData?.trends)) setSyncedToken(currentToken);
      else setStatusNote('Some safety or symptom data is unavailable. Practice logging is paused.');
    } catch {
      if (current()) setStatusNote('Account data could not be refreshed. Previous results, if shown, are out of date.');
    } finally {
      if (current()) setLoading(false);
    }
  }, [getToken, onSafetyHold]);

  useEffect(() => {
    let active = true;
    queueMicrotask(() => {
      if (!active) return;
      setDataToken(null);
      setCurrentAlerts(null);
      setMovementFilter(""); setProtocolFilter(""); setReportsOnly(false);
      setPendingPractice(null);
      setPracticePercent(''); setPracticeNotes('');
      void fetchDashboard();
    });
    return () => { active = false; requestRef.current?.abort(); };
  }, [token, activeIds.sessionId, fetchDashboard]);

  const fresh = Boolean(token && syncedToken === token);
  const observations = sessions.flatMap(session => session.observations ?? []);
  const movements = new Set(observations.map(item => item.movement));
  const protocols = new Set(observations.flatMap(item =>
    (!movementFilter || item.movement === movementFilter) && item.protocol ? [item.protocol] : []));
  const matches = filterSessions(sessions, movementFilter, protocolFilter, reportsOnly);
  const visible = Boolean(token && dataToken === token);
  const safetyHold = !fresh || !currentAlerts || dualWarning || currentAlerts.severity === 'urgent' || currentAlerts.severity === 'consult';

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
        // Acknowledgement is not resolution. Refresh authoritative current alerts.
        await fetchDashboard();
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
      notes: practiceNotes.trim() || 'Self-reported past practice.',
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
        setPendingPractice(null); setPracticePercent(''); setPracticeNotes('');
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
          <div><dt>Frames tracked</dt><dd>{localSummary.qualityLabel}</dd></div>
        </dl>}
        {!token ? <p className="p4-empty">Sign in to view recorded progress, pain trends and safety alerts.</p> : <>
          {loading && <p className="p4-empty" role="status">Loading your training record…</p>}
          {statusNote && <p className="p3-callout" role="status">{statusNote}</p>}
          {visible && dualWarning && <p className="p3-callout danger" role="alert">Movement scores improved while symptom alerts remain active. This does not establish recovery; follow the safety guidance.</p>}
          {visible && !fresh && <p className="p4-note">Previously loaded account data is not current.</p>}
          {visible && alerts.length > 0 && <section className="p4-section p4-alerts">
            <h3><Bell size={17} aria-hidden="true" /> Safety alerts</h3>
            <ul className="p4-record-list">{alerts.map(alert => <li key={alert.id} className="p4-alert" data-severity={alert.severity}>
              <div><span className="p4-alert-label">{alert.severity} · {currentAlertIds?.includes(alert.id) ? 'Current safety alert' : currentAlertIds ? 'Alert history' : 'Current status unknown'}</span><p>{alert.message}</p><p className="p4-note">{alert.action}</p></div>
              {alert.acknowledged ? <span className="p4-note"><Check size={14} aria-hidden="true" /> Acknowledged</span> :
                <button type="button" className="p3-btn" disabled={actionBusy || !fresh} onClick={() => { void handleAcknowledgeAlert(alert.id); }}>Acknowledge</button>}
            </li>)}</ul>
          </section>}
          {visible && fresh && sessions.length > 0 && <RecentActivity sessions={sessions} />}
          {visible && <Suspense fallback={<p className="p4-note">Loading chart…</p>}><LiveProgressChart trends={trends} getToken={fresh ? getToken : undefined} /></Suspense>}
          {visible && sessions.length > 0 ? <section className="p4-section">
            <h3>Saved sessions</h3>
            <div className="p3-actions">
              <label className="p3-field">Movement
                <select value={movementFilter} onChange={e => { setMovementFilter(e.target.value); setProtocolFilter(''); }}>
                  <option value="">All movements</option>
                  {Array.from(movements, value => <option key={value}>{value}</option>)}
                </select>
              </label>
              <label className="p3-field">Protocol
                <select value={protocolFilter} disabled={!protocols.size && !protocolFilter} onChange={e => setProtocolFilter(e.target.value)}>
                  <option value="">{protocols.size ? 'All protocols' : 'Protocol unavailable'}</option>
                  {Array.from(protocols, value => <option key={value} value={value}>{value.replaceAll('_',' ')}</option>)}
                </select>
              </label>
              <label><input type="checkbox" checked={reportsOnly} onChange={e => setReportsOnly(e.target.checked)} /> With PDF report</label>
            </div>
            <p className="p4-note" role="status">{matches.length} of {sessions.length} sessions · Includes all movements in each matching session.</p>
            <ul className="p4-record-list">{matches.map(entry => <li key={entry.sessionId}>
              <div><strong>{entry.movementLabel}</strong><p className="p4-note">{entry.safetyStatus} · {entry.detailLabel}</p><time dateTime={entry.dateLabel}>{Number.isFinite(Date.parse(entry.dateLabel)) ? new Date(entry.dateLabel).toLocaleString() : "Date unavailable"}</time>{entry.limitations?.length ? <p className="p4-note">{entry.limitations.join(' · ')}</p> : null}
                {entry.observations?.some(item => item.details.length) && <details className="p4-readings">
                  <summary>Session measurements</summary>
                  {entry.observations.map((item,i) => <div key={i}>
                    <strong>{item.movement}</strong>
                    {item.details.map((line,j) => <p key={j}>{line}</p>)}
                  </div>)}
                </details>}
              </div>
              {entry.reportId && <ReportControls key={entry.reportId} id={entry.reportId} date={entry.dateLabel} getToken={getToken} />}
            </li>)}</ul>

          </section> : !loading && syncedToken === token && <p className="p4-empty">No prior server sessions recorded yet.</p>}
          {visible && practiceSummary && <p className="p4-note">{practiceSummary} (self-reported)</p>}
          {visible && interpretation && <p className="p4-note">{interpretation}</p>}
          {visible && painTrends.length > 0 && <section className="p4-section"><h3>Reported discomfort</h3>
            <p className="p4-note">Reported intensity ranges from 0 to 10. Changes need professional interpretation.</p>
            <ul className="p4-record-list">{painTrends.map((trend, idx) => (
              <li key={`${trend.region}-${idx}`}>
                <div>
                  <strong>{trend.region}{trend.side ? ' · ' + trend.side : ''}</strong>
                  <p className="p4-note">{trend.status}{trend.change != null ? ' · Change ' + trend.change : ''}</p>
                  {trend.reason && <p className="p4-note">{trend.reason}</p>}
                  {trend.points.length > 0 && <details className="p4-readings">
                    <summary>View readings ({trend.points.length})</summary>
                    {trend.points.map((point, i) => <p key={i}>
                      <time dateTime={point.recordedAt}>{new Date(point.recordedAt).toLocaleString()}</time>
                      <strong>{point.intensity}/10</strong>
                    </p>)}
                  </details>}
                </div>
                <span className="p4-note">{trend.spanDays} days</span>
              </li>
            ))}</ul>
          </section>}
          <div className="p4-actions">
            <button type="button" className="p3-btn" disabled={loading || actionBusy} onClick={() => { void fetchDashboard(true); }}>Refresh progress</button>
          </div>
          {!localSummary && <Suspense fallback={<p className="p4-note">Loading symptom check-in…</p>}><AccountSymptomCheckIn getToken={getToken} onStart={() => { requestRef.current?.abort(); setSyncedToken(null); setLoading(false); }} onRefresh={fetchDashboard} /></Suspense>}
          {localSummary && <section className="p4-section"><h3>Log past practice</h3><p className="p4-note">Self-report the portion actually completed. This is not a recommendation or medical clearance.</p>
            {safetyHold && <p className="p4-note">Logging is paused until current safety information is available and any active hold is reviewed.</p>}
            <label className="p3-field">Completion (%)<input type="number" min={0} max={100} step={1} value={practicePercent} disabled={Boolean(pendingPractice) || actionBusy || safetyHold} onChange={event => setPracticePercent(event.target.value)} /></label>
            <label className="p3-field">Practice notes (optional)
              <textarea value={practiceNotes} maxLength={500} disabled={Boolean(pendingPractice) || actionBusy || safetyHold} onChange={event => setPracticeNotes(event.target.value)} />
            </label>
            <button type="button" className="p3-btn primary" disabled={loading || actionBusy || safetyHold || practicePercent === '' || !Number.isInteger(Number(practicePercent)) || Number(practicePercent) < 0 || Number(practicePercent) > 100} onClick={() => { void handleLogPractice(); }}><PlusCircle size={16} aria-hidden="true" /> {pendingPractice ? 'Retry same receipt' : 'Save self-reported practice'}</button>
          </section>}
        </>}
      </div>
    </section>
  );
}
