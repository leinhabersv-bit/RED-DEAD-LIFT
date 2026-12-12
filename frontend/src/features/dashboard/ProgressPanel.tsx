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
    <div className="p3-panel p3-paper" aria-label="Progress and Alerts">
      <div className="p3-viewport-head">
        <h2><Activity size={17} aria-hidden="true" /> Progress &amp; Alerts</h2>
        <span className="p3-pill">{!token ? 'LOCAL SUMMARY' : loading ? 'LOADING' : syncedToken === token ? 'ACCOUNT DATA LOADED' : 'NOT SYNCED'}</span>
      </div>

      {localSummary && <div className="p3-metrics-grid">
        <div className="p3-metric-box">
          <span>Active Session</span>
          <strong>{localSummary.movement}</strong>
        </div>
        <div className="p3-metric-box">
          <span>Output</span>
          <strong>{localSummary.repsLabel}</strong>
        </div>
        <div className="p3-metric-box">
          <span>Capture Quality</span>
          <strong>{localSummary.qualityLabel}</strong>
        </div>
      </div>}

      {!token ? (
        <p>Sign in to view recorded progress, pain trends and safety alerts.</p>
      ) : (
        <div>
          {loading && <p role="status">Loading progress, pain trends, and safety alerts…</p>}
          {statusNote && <p className="p3-callout" role="status">{statusNote}</p>}

          {!loading && syncedToken === token && <LiveProgressChart trends={trends} />}
          {sessions.length > 0 ? (
            <div style={{ marginTop: 10 }}>
              <span className="p3-cap">Recent sessions</span>
              <ul className="p3-findings-list">
                {sessions.slice(0, 5).map((entry) => (
                  <li key={entry.sessionId}>
                    <span>
                      <strong>{entry.movementLabel}</strong> · {entry.safetyStatus} · {entry.detailLabel}
                    </span>
                    <span className="p3-mono">{entry.dateLabel}</span>
                    {entry.reportId && <button type="button" className="p3-btn" onClick={async () => {
                      const outcome = await downloadAssessmentPdf(entry.reportId!, getToken);
                      setStatusNote(outcome.message);
                    }}>Download PDF</button>}
                  </li>
                ))}
              </ul>
              {practiceSummary && <p className="p3-field-note">{practiceSummary}</p>}
              {interpretation && <p className="p3-field-note">{interpretation}</p>}
            </div>
          ) : !loading && syncedToken === token && (
            <p>No prior server sessions recorded yet.</p>
          )}

          {painTrends.length > 0 && (
            <div style={{ marginTop: 10 }}>
              <span className="p3-cap">Pain trends</span>
              <ul className="p3-findings-list">
                {painTrends.map((trend, idx) => (
                  <li key={`${trend.region}-${idx}`}>
                    <span>
                      <strong>{trend.region}</strong> · {trend.status}
                    </span>
                    <span className="p3-mono">{trend.spanDays}d</span>
                  </li>
                ))}
              </ul>
            </div>
          )}

          {alerts.length > 0 && (
            <div style={{ marginTop: 10 }}>
              <span className="p3-cap"><Bell size={13} aria-hidden="true" /> Safety alerts</span>
              <ul className="p3-findings-list">
                {alerts.map((alert) => (
                  <li key={alert.id}>
                    <span>
                      <strong>{alert.severity.toUpperCase()}:</strong> {alert.message} — {alert.action}
                    </span>
                    {alert.acknowledged ? (
                      <span className="p3-mono"><Check size={13} aria-hidden="true" /> Ack</span>
                    ) : (
                      <button
                        type="button"
                        className="p3-btn"
                        style={{ minHeight: 36, padding: '4px 10px', fontSize: 11 }}
                        disabled={actionBusy}
                        onClick={() => { void handleAcknowledgeAlert(alert.id); }}
                      >
                        Acknowledge
                      </button>
                    )}
                  </li>
                ))}
              </ul>
            </div>
          )}

          <div className="p3-actions">
            <button
              type="button"
              className="p3-btn"
              disabled={loading || actionBusy}
              onClick={() => { void fetchDashboard(); }}
            >
              Refresh progress
            </button>
            {localSummary && <button
              type="button"
              className="p3-btn primary"
              disabled={loading || actionBusy || alerts.some(alert => alert.severity === 'urgent' || alert.severity === 'consult')}
              onClick={() => { void handleLogPractice(); }}
            >
              <PlusCircle size={15} aria-hidden="true" /> Log Practice
            </button>}
          </div>
        </div>
      )}
    </div>
  );
}
