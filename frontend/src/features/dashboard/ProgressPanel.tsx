import { useCallback, useEffect, useState } from 'react';
import { Activity, Bell } from 'lucide-react';
import type {
  AlertsPage,
  Movement,
  ProgressEntry,
  ProgressPage,
  SafetyAlert,
} from '../../types/contracts.ts';
import type { TokenProvider } from '../assessment/p3Api.ts';
import {
  buildLocalSessionSummary,
  formatProgressDelta,
  sortAlertsBySeverityAndDate,
} from '../coaching/p4Logic.ts';

interface AssessmentCompleteDetail {
  assessment_id?: string;
  session_id?: string;
  movement?: Movement;
}

export interface ProgressPanelProps {
  assessmentId: string;
  sessionId: string;
  movement: Movement;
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
  const [progress, setProgress] = useState<ProgressEntry[]>([]);
  const [alerts, setAlerts] = useState<SafetyAlert[]>([]);
  const [loading, setLoading] = useState(false);
  const [statusNote, setStatusNote] = useState('');

  useEffect(() => {
    function onComplete(event: Event) {
      const detail = (event as CustomEvent<AssessmentCompleteDetail>).detail;
      if (!detail) return;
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
    if (!currentToken) {
      setProgress([]);
      setAlerts([]);
      setStatusNote('');
      return;
    }

    setLoading(true);
    setStatusNote('');
    const headers = { Authorization: `Bearer ${currentToken}` };
    const reqSignal = signal
      ? AbortSignal.any([signal, AbortSignal.timeout(8000)])
      : AbortSignal.timeout(8000);

    try {
      const [progressRes, alertsRes] = await Promise.all([
        fetch('/api/progress?limit=5', { method: 'GET', headers, signal: reqSignal }),
        fetch('/api/alerts?limit=5', { method: 'GET', headers, signal: reqSignal }),
      ]);

      if (progressRes.ok) {
        const page = (await progressRes.json()) as ProgressPage;
        setProgress(Array.isArray(page.items) ? page.items : []);
      } else if (progressRes.status === 401) {
        setStatusNote('Sign in again to sync progress history.');
      }

      if (alertsRes.ok) {
        const page = (await alertsRes.json()) as AlertsPage;
        setAlerts(sortAlertsBySeverityAndDate(Array.isArray(page.items) ? page.items : []));
      }

      if (!progressRes.ok && !alertsRes.ok && progressRes.status !== 401) {
        setStatusNote('Progress service unavailable; showing local session summary.');
      }
    } catch (error) {
      if ((error as Error).name !== 'AbortError') {
        setStatusNote('Offline or progress service unreachable; showing local session summary.');
      }
    } finally {
      setLoading(false);
    }
  }, [getToken]);

  useEffect(() => {
    if (!token) return;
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

  const localSummary = buildLocalSessionSummary({
    assessmentId: activeIds.assessmentId,
    sessionId: activeIds.sessionId,
    movement: activeIds.movement,
    reps,
    qualityPct,
  });

  return (
    <div className="p3-panel p3-paper" aria-label="Progress and Alerts">
      <div className="p3-viewport-head">
        <h2><Activity size={17} aria-hidden="true" /> Progress &amp; Alerts</h2>
        <span className="p3-pill">{token ? 'SYNCED' : 'LOCAL SUMMARY'}</span>
      </div>

      <div className="p3-metrics-grid">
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
      </div>

      {!token ? (
        <p>Local session summary active ({localSummary.sessionId}). Sign in to track cross-session progress and safety alerts.</p>
      ) : (
        <div>
          {loading && <p role="status">Loading progress and safety alerts…</p>}
          {statusNote && <p className="p3-callout" role="status">{statusNote}</p>}

          {progress.length > 0 ? (
            <div>
              <span className="p3-cap">Recent sessions</span>
              <ul className="p3-findings-list">
                {progress.map((entry) => (
                  <li key={entry.session_id}>
                    <span>
                      <strong>{entry.movement}</strong> · {entry.safety_status} · {formatProgressDelta(entry)}
                    </span>
                    <span className="p3-mono">{entry.measured_at.slice(0, 10)}</span>
                  </li>
                ))}
              </ul>
            </div>
          ) : !loading && (
            <p>No prior server sessions recorded yet.</p>
          )}

          {alerts.length > 0 && (
            <div>
              <span className="p3-cap"><Bell size={13} aria-hidden="true" /> Safety alerts</span>
              <ul className="p3-findings-list">
                {alerts.map((alert) => (
                  <li key={alert.id}>
                    <span>
                      <strong>{alert.severity.toUpperCase()}:</strong> {alert.message}
                    </span>
                    <span>{alert.action}</span>
                  </li>
                ))}
              </ul>
            </div>
          )}

          <div className="p3-actions">
            <button
              type="button"
              className="p3-btn"
              disabled={loading}
              onClick={() => { void fetchDashboard(); }}
            >
              Refresh progress
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
