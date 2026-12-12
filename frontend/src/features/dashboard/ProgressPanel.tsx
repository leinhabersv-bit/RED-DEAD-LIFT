import { useCallback, useEffect, useState } from 'react';
import { Activity, Bell, Check, PlusCircle } from 'lucide-react';
import { LiveProgressChart } from './components/LiveProgressChart.tsx';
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

interface AssessmentCompleteDetail {
  assessment_id?: string;
  session_id?: string;
  movement?: Movement;
}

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
  const [eventIds, setEventIds] = useState<{
    assessmentId: string;
    sessionId: string;
    movement: Movement;
  } | null>(null);
  const activeIds = eventIds ?? { assessmentId, sessionId, movement };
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

  useEffect(() => {
    function onComplete(event: Event) {
      const detail = (event as CustomEvent<AssessmentCompleteDetail>).detail;
      if (!detail || !assessmentId || !sessionId || !movement) return;
      setEventIds({
        assessmentId: detail.assessment_id || assessmentId,
        sessionId: detail.session_id || sessionId,
        movement: detail.movement || movement,
      });
    }
    window.addEventListener('safemove:assessment-complete', onComplete);
    return () => window.removeEventListener('safemove:assessment-complete', onComplete);
  }, [assessmentId, sessionId, movement]);

  const token = getToken?.() || null;

  const fetchDashboard = useCallback(async (signal?: AbortSignal) => {
    const currentToken = getToken?.();
    setSyncedToken(null);
    if (!currentToken) {
      setSessions([]);
    setTrends([]);
      setAlerts([]);
      setPainTrends([]);
      setPracticeSummary(null);
      setInterpretation(null);
      setStatusNote('');
      return;
    }

    setLoading(true);
    setSessions([]);
    setTrends([]);
    setAlerts([]);
    setPainTrends([]);
    setPracticeSummary(null);
    setInterpretation(null);
    setStatusNote('');
    const headers = { Authorization: `Bearer ${currentToken}` };
    const reqSignal = signal
      ? AbortSignal.any([signal, AbortSignal.timeout(8000)])
      : AbortSignal.timeout(8000);

    try {
      const [progressRes, alertsRes, trendsRes] = await Promise.all([
        fetch('/api/progress', { method: 'GET', headers, signal: reqSignal }),
        fetch('/api/alerts', { method: 'GET', headers, signal: reqSignal }),
        fetch('/api/pain/trends', { method: 'GET', headers, signal: reqSignal }),
      ]);

      if (signal?.aborted || getToken?.() !== currentToken) return;
      if (progressRes.ok) {
        const raw: unknown = await progressRes.json();
        if (signal?.aborted || getToken?.() !== currentToken) return;
        const parsed = normalizeProgressPayload(raw);
        setTrends(parseLiveProgress(raw));
        setSessions(parsed.sessions);
        setPracticeSummary(parsed.practiceSummary);
        setInterpretation(parsed.interpretation);
      } else if (progressRes.status === 401) {
        setStatusNote('Sign in again to sync progress history.');
      }

      if (alertsRes.ok) {
        setAlerts(normalizeAlertsPayload(await alertsRes.json()));
      }

      if (trendsRes.ok) {
        setPainTrends(normalizePainTrendsPayload(await trendsRes.json()));
      }

      if (progressRes.ok && alertsRes.ok && trendsRes.ok && !signal?.aborted && getToken?.() === currentToken) {
        setSyncedToken(currentToken);
      } else if (progressRes.status !== 401) {
        setStatusNote('Some account data could not be loaded; showing available results only.');
      }
    } catch (error) {
      if (!signal?.aborted && (error as Error).name !== 'AbortError') {
        setStatusNote('Offline or progress service unreachable; showing local session summary.');
      }
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }, [getToken]);

  useEffect(() => {
    if (!token) {
      void fetchDashboard();
      setLoading(false);
      return;
    }
    let active = true;
    const controller = new AbortController();
    queueMicrotask(() => {
      if (active) void fetchDashboard(controller.signal);
    });
    return () => {
      active = false;
      controller.abort();
    };
  }, [token, activeIds.sessionId, fetchDashboard]);

  async function handleAcknowledgeAlert(alertId: string) {
    const currentToken = getToken?.();
    if (!currentToken) return;
    setActionBusy(true);
    setStatusNote('');
    try {
      const res = await fetch(`/api/alerts/${encodeURIComponent(alertId)}/acknowledge`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${currentToken}` },
        signal: AbortSignal.timeout(6000),
      });
      if (res.ok) {
        setAlerts((prev) =>
          prev.map((item) => (item.id === alertId ? { ...item, acknowledged: true } : item)),
        );
      } else {
        setStatusNote('Alert could not be acknowledged. Please retry.');
      }
    } catch {
      setStatusNote('Could not reach the alert service. Please retry.');
    } finally {
      setActionBusy(false);
    }
  }

  async function handleLogPractice() {
    const currentToken = getToken?.();
    if (!currentToken || !activeIds.movement || alerts.some(alert => alert.severity === 'urgent' || alert.severity === 'consult')) return;
    setActionBusy(true);
    setStatusNote('');
    try {
      const practiceId =
        typeof crypto.randomUUID === 'function'
          ? crypto.randomUUID()
          : toAssessmentUuid(`practice-${Date.now()}`);
      const res = await fetch('/api/progress', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${currentToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          id: practiceId,
          movement: activeIds.movement,
          completion_percent: 100,
          notes: `Logged from ${activeIds.movement} assessment dossier`,
          recorded_at: new Date(Date.now() - 1000).toISOString(),
        }),
        signal: AbortSignal.timeout(6000),
      });
      if (res.ok) {
        setStatusNote('Practice session logged.');
        await fetchDashboard();
      } else {
        setStatusNote('Could not log practice session right now.');
      }
    } catch {
      setStatusNote('Offline: practice session could not be synced.');
    } finally {
      setActionBusy(false);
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
          {alerts.length > 0 && <section className="p4-section p4-alerts">
            <h3><Bell size={17} aria-hidden="true" /> Safety alerts</h3>
            <ul className="p4-record-list">{alerts.map(alert => <li key={alert.id} className="p4-alert" data-severity={alert.severity}>
              <div><span className="p4-alert-label">{alert.severity}</span><p>{alert.message}</p><p className="p4-note">{alert.action}</p></div>
              {alert.acknowledged ? <span className="p4-note"><Check size={14} aria-hidden="true" /> Acknowledged</span> :
                <button type="button" className="p3-btn" disabled={actionBusy} onClick={() => { void handleAcknowledgeAlert(alert.id); }}>Acknowledge</button>}
            </li>)}</ul>
          </section>}
          {!loading && syncedToken === token && <LiveProgressChart trends={trends} />}
          {sessions.length > 0 ? <section className="p4-section">
            <h3>Recent sessions</h3>
            <ul className="p4-record-list">{sessions.slice(0,5).map(entry => <li key={entry.sessionId}>
              <div><strong>{entry.movementLabel}</strong><p className="p4-note">{entry.safetyStatus} · {entry.detailLabel}</p><time>{entry.dateLabel}</time></div>
              {entry.reportId && <button type="button" className="p3-btn" onClick={async () => {
                const outcome = await downloadAssessmentPdf(entry.reportId!, getToken);
                setStatusNote(outcome.message);
              }}>Download PDF</button>}
            </li>)}</ul>
            {practiceSummary && <p className="p4-note">{practiceSummary}</p>}
            {interpretation && <p className="p4-note">{interpretation}</p>}
          </section> : !loading && syncedToken === token && <p className="p4-empty">No prior server sessions recorded yet.</p>}
          {painTrends.length > 0 && <section className="p4-section"><h3>Reported discomfort</h3>
            <ul className="p4-record-list">{painTrends.map((trend, idx) => <li key={`${trend.region}-${idx}`}><div><strong>{trend.region}</strong><p className="p4-note">{trend.status}</p></div><span className="p4-note">{trend.spanDays} days</span></li>)}</ul>
          </section>}
          <div className="p4-actions">
            <button type="button" className="p3-btn" disabled={loading || actionBusy} onClick={() => { void fetchDashboard(); }}>Refresh progress</button>
            {localSummary && <button type="button" className="p3-btn primary" disabled={loading || actionBusy || alerts.some(alert => alert.severity === 'urgent' || alert.severity === 'consult')} onClick={() => { void handleLogPractice(); }}><PlusCircle size={16} aria-hidden="true" /> Log practice</button>}
          </div>
        </>}
      </div>
    </section>
  );
}
