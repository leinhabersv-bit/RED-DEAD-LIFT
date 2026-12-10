import { useCallback, useEffect, useState } from 'react';
import { Sparkles, FileText } from 'lucide-react';
import type {
  AssessmentReport,
  ExplainResponse,
  Movement,
} from '../../types/contracts.ts';
import type { TokenProvider } from '../assessment/p3Api.ts';
import { buildLocalSessionSummary } from './p4Logic.ts';

interface AssessmentCompleteDetail {
  assessment_id?: string;
  session_id?: string;
  movement?: Movement;
}

interface CoachSessionPayload {
  decision?: { message?: string; status?: string };
  message?: string;
  outcome?: string;
}

export interface CoachingPanelProps {
  assessmentId: string;
  sessionId: string;
  movement: Movement;
  safetyDecisionId?: string;
  findingId?: string;
  reps?: number;
  qualityPct?: number | null;
  getToken?: TokenProvider;
}

function readCoachMessage(data: ExplainResponse | CoachSessionPayload): {
  title: string;
  body: string;
  evidence: string[];
} {
  if ('outcome' in data) {
    if (data.outcome === 'available' && 'explanation' in data && typeof data.explanation === 'string') {
      return {
        title: 'Coaching Explanation',
        body: data.explanation,
        evidence: data.evidence ?? [],
      };
    }
    if (data.outcome === 'blocked' && 'message' in data && typeof data.message === 'string') {
      return {
        title: 'Coaching Held for Safety',
        body: data.message,
        evidence: [],
      };
    }
    if (data.outcome === 'fallback' && 'message' in data && typeof data.message === 'string') {
      return {
        title: 'Deterministic Guidance',
        body: data.message,
        evidence: [],
      };
    }
  }
  const sessionData = data as CoachSessionPayload;
  if (sessionData.decision?.message) {
    return {
      title: sessionData.decision.status === 'insufficient_evidence'
        ? 'Coaching Pending Evidence'
        : 'Coaching Guidance',
      body: sessionData.decision.message,
      evidence: [],
    };
  }
  return {
    title: 'Coaching Guidance',
    body: sessionData.message || 'Guidance received from RED DEAD Lift.',
    evidence: [],
  };
}

export function CoachingPanel({
  assessmentId,
  sessionId,
  movement,
  safetyDecisionId,
  findingId,
  reps,
  qualityPct,
  getToken,
}: CoachingPanelProps) {
  const [eventIds, setEventIds] = useState<{
    assessmentId: string;
    sessionId: string;
    movement: Movement;
  } | null>(null);
  const activeIds = eventIds ?? { assessmentId, sessionId, movement };
  const [report, setReport] = useState<AssessmentReport | null>(null);
  const [coaching, setCoaching] = useState<{
    title: string;
    body: string;
    evidence: string[];
  } | null>(null);
  const [statusNote, setStatusNote] = useState('');
  const [loading, setLoading] = useState(false);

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

  const fetchCoachingAndReport = useCallback(async (signal?: AbortSignal) => {
    const currentToken = getToken?.();
    if (!currentToken) {
      setReport(null);
      setCoaching(null);
      setStatusNote('');
      return;
    }

    setLoading(true);
    setStatusNote('');
    const headers = {
      Authorization: `Bearer ${currentToken}`,
      'Content-Type': 'application/json',
    };

    try {
      const reportRes = await fetch(
        `/api/report/${encodeURIComponent(activeIds.assessmentId)}`,
        {
          method: 'GET',
          headers,
          signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(8000)]) : AbortSignal.timeout(8000),
        },
      );
      if (reportRes.ok) {
        const reportJson = (await reportRes.json()) as AssessmentReport;
        setReport(reportJson);
      } else {
        setReport(null);
      }

      const useExplain = Boolean(safetyDecisionId && findingId);
      const coachUrl = useExplain ? '/api/coach/explain' : '/api/coach/session';
      const coachBody = useExplain
        ? {
            session_id: activeIds.sessionId,
            analysis_id: activeIds.assessmentId,
            finding_id: findingId,
            safety_decision_id: safetyDecisionId,
            language: 'en',
            data_mode: 'real',
          }
        : {
            session_id: activeIds.sessionId,
            assessment_id: activeIds.assessmentId,
            movement: activeIds.movement,
          };

      const coachRes = await fetch(coachUrl, {
        method: 'POST',
        headers,
        body: JSON.stringify(coachBody),
        signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(10000)]) : AbortSignal.timeout(10000),
      });
      if (coachRes.ok) {
        const coachJson = (await coachRes.json()) as ExplainResponse | CoachSessionPayload;
        setCoaching(readCoachMessage(coachJson));
      } else {
        setStatusNote(
          coachRes.status === 401
            ? 'Sign in again to load personalized coaching.'
            : 'Coaching service is currently unavailable; showing on-device session summary.',
        );
      }
    } catch (error) {
      if ((error as Error).name !== 'AbortError') {
        setStatusNote('Offline or coaching service unreachable; showing local session summary.');
      }
    } finally {
      setLoading(false);
    }
  }, [activeIds.assessmentId, activeIds.movement, activeIds.sessionId, findingId, getToken, safetyDecisionId]);

  useEffect(() => {
    if (!token) return;
    let active = true;
    const controller = new AbortController();
    queueMicrotask(() => {
      if (active) void fetchCoachingAndReport(controller.signal);
    });
    return () => {
      active = false;
      controller.abort();
    };
  }, [token, fetchCoachingAndReport]);

  const localSummary = buildLocalSessionSummary({
    assessmentId: activeIds.assessmentId,
    sessionId: activeIds.sessionId,
    movement: activeIds.movement,
    reps,
    qualityPct,
  });

  return (
    <div className="p3-panel p3-paper" aria-label="P4 Coaching and Report">
      <div className="p3-viewport-head">
        <h2><Sparkles size={17} aria-hidden="true" /> P4 Coaching &amp; Report</h2>
        <span className="p3-pill">{token ? 'AUTHENTICATED' : 'LOCAL MODE'}</span>
      </div>

      {!token ? (
        <div>
          <p>Sign in via Account safety and coaching to sync saved reports and request server-side coaching explanations.</p>
          <div className="p3-metrics-grid">
            <div className="p3-metric-box">
              <span>Movement</span>
              <strong>{localSummary.movement}</strong>
            </div>
            <div className="p3-metric-box">
              <span>Session</span>
              <strong>{localSummary.repsLabel}</strong>
            </div>
            <div className="p3-metric-box">
              <span>Quality</span>
              <strong>{localSummary.qualityLabel}</strong>
            </div>
          </div>
        </div>
      ) : (
        <div>
          {loading && <p role="status">Loading coaching guidance and report…</p>}
          {statusNote && <p className="p3-callout" role="status">{statusNote}</p>}

          {coaching && (
            <div className="p3-callout ok">
              <strong>{coaching.title}</strong>
              <p>{coaching.body}</p>
              {coaching.evidence.length > 0 && (
                <ul className="p3-findings-list">
                  {coaching.evidence.map((item, idx) => (
                    <li key={idx}><span>{item}</span></li>
                  ))}
                </ul>
              )}
            </div>
          )}

          {report && (
            <div className="p3-safety-notes">
              <p><FileText size={15} aria-hidden="true" /> <strong>Saved Report:</strong> {report.summary}</p>
              {report.pdf?.url && (
                <a className="p3-btn" href={report.pdf.url} target="_blank" rel="noreferrer">
                  Open PDF Report
                </a>
              )}
            </div>
          )}

          <div className="p3-actions">
            <button
              type="button"
              className="p3-btn"
              disabled={loading}
              onClick={() => { void fetchCoachingAndReport(); }}
            >
              Refresh coaching
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
