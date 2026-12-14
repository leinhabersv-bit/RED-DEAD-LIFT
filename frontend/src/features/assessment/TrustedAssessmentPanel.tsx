import { useEffect, useRef, useState } from 'react';
import { LockKeyhole, FileCheck, Activity } from 'lucide-react';
import type { Movement } from '../../types/contracts.ts';
import { downloadAssessmentPdf, type TokenProvider } from './p3Api.ts';
import {
  parseCompletionReceipt,
  parseForecastResponse,
  parseTrustedGuidanceReference,
  type TrustedReceipt,
  type ForecastView,
  type TrustedGuidanceReference,
} from './trustedAssessment.ts';

export function TrustedAssessmentPanel({
  reference,
  movement,
  reviewed,
  getToken,
  onReceipt,
  onHold,
  held,
  forecastAvailable = false,
}: {
  reference?: TrustedGuidanceReference | null;
  movement: Movement;
  reviewed: boolean;
  getToken?: TokenProvider;
  onReceipt: (receipt: TrustedReceipt) => void;
  onHold: () => void;
  held: boolean;
  forecastAvailable?: boolean;
}) {
  const token = getToken?.() || null,
    ref = parseTrustedGuidanceReference(reference);
  const context = ref ? ref.session_id + ':' + ref.safety_decision_id + ':' + ref.analysis_id : 'unavailable';
  const [receipt, setReceipt] = useState<TrustedReceipt | null>(null);
  const [savedContext, setSavedContext] = useState<{ token: string; context: string } | null>(null);
  const [forecast, setForecast] = useState<ForecastView | null>(null);
  const [busy, setBusy] = useState<'save' | 'forecast' | 'pdf' | null>(null);
  const [note, setNote] = useState('');
  const req = useRef<AbortController | null>(null);
  const [previous, setPrevious] = useState({ token, context, movement, held, reviewed });
  const changed = previous.token !== token || previous.context !== context || previous.movement !== movement;
  if (changed || previous.held !== held || previous.reviewed !== reviewed) {
    setPrevious({ token, context, movement, held, reviewed });
    if (changed) {
      setReceipt(null);
      setSavedContext(null);
    }
    setForecast(null);
    setBusy(null);
    setNote('');
  }
  useEffect(
    () => () => {
      req.current?.abort();
      req.current = null;
    },
    [token, context, movement, held, reviewed],
  );
  useEffect(() => {
    const hide = () => {
      if (document.hidden) {
        req.current?.abort();
        req.current = null;
        setForecast(null);
        setBusy(null);
      }
    };
    document.addEventListener('visibilitychange', hide);
    return () => document.removeEventListener('visibilitychange', hide);
  }, []);
  const visibleReceipt = savedContext?.token === token && savedContext?.context === context ? receipt : null;
  const available = Boolean(token && ref && reviewed && !held);
  async function submit(kind: 'save' | 'forecast') {
    const t = getToken?.();
    if (
      !t ||
      !ref ||
      !available ||
      (kind === 'forecast' && !forecastAvailable) ||
      busy ||
      req.current ||
      (kind === 'forecast' &&
        (!visibleReceipt || visibleReceipt.status !== 'measured' || visibleReceipt.hold))
    )
      return;
    const controller = new AbortController();
    req.current = controller;
    setBusy(kind);
    setNote('');
    if (kind === 'forecast') setForecast(null);
    const current = () => req.current === controller && !controller.signal.aborted && getToken?.() === t;
    try {
      const horizon = 1000;
      const response = await fetch(kind === 'save' ? '/api/assessment/complete' : '/api/movement/predict', {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + t, 'Content-Type': 'application/json' },
        body: JSON.stringify(
          kind === 'save'
            ? ref
            : {
                session_id: ref.session_id,
                analysis_id: ref.analysis_id,
                movement,
                data_mode: 'real',
                horizon_ms: horizon,
              },
        ),
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(12000)]),
      });
      if (!current()) return;
      if (response.status === 409) {
        setNote(
          'The server rejected the current evidence or safety context. Recheck safety; do not retry with different IDs.',
        );
        onHold();
        return;
      }
      if (response.status === 401) {
        setNote('Sign in again to continue.');
        onHold();
        return;
      }
      if (response.status === 404 || response.status === 405) {
        setNote(
          kind === 'forecast'
            ? 'The prediction service or trusted analysis is unavailable. No forecast was generated.'
            : 'The server could not find authorized assessment evidence. Nothing was saved by this request.',
        );
        return;
      }
      if (!response.ok) {
        setNote(
          kind === 'save'
            ? 'Save not confirmed. You can retry the exact same reference.'
            : 'Forecast unavailable.',
        );
        return;
      }
      const body: unknown = await response.json();
      if (!current()) return;
      if (kind === 'save') {
        const parsed = parseCompletionReceipt(body, ref, movement);
        if (!parsed) {
          setNote(
            'Save receipt could not be verified. Check account history or retry the identical reference.',
          );
          return;
        }
        setSavedContext({ token: t, context });
        setReceipt(parsed);
        onReceipt(parsed);
        if (parsed.hold) onHold();
      } else {
        const parsed = parseForecastResponse(body, ref, movement, horizon);
        if (!parsed) {
          setNote('Prediction response was inconsistent or incomplete. No forecast is displayed.');
          return;
        }
        setForecast(parsed);
      }
    } catch {
      if (current())
        setNote(
          kind === 'save'
            ? 'Save not confirmed. Retry the identical reference to recover the receipt.'
            : 'Forecast could not be reached. No estimates were generated.',
        );
    } finally {
      if (req.current === controller) {
        req.current = null;
        setBusy(null);
      }
    }
  }
  const fmt = (v: number | null) => (v === null ? 'Unavailable' : (v * 100).toFixed(0) + '%');
  return (
    <section
      className="p3-panel p3-paper p3-trusted-evidence"
      aria-label="Trusted account assessment and prediction"
    >
      <div className="p4-section-head">
        <div>
          <span className="p4-chat-kicker">Server authority · separate from replay</span>
          <h2>
            <FileCheck size={20} aria-hidden="true" /> Assessment and forecast
          </h2>
        </div>
        <span className="p4-note">
          {visibleReceipt ? 'Verified receipt' : ref ? 'Server reference supplied' : 'Local replay only'}
        </span>
      </div>
      {!ref ? (
        <div className="p3-callout">
          <h3>
            <LockKeyhole size={17} aria-hidden="true" /> Trusted analysis is not available
          </h3>
          <p>
            The public replay measures projected joints but cannot issue an owner-bound analysis or
            authorization. Account completion and predictive movement analysis are withheld, not simulated.
            You can still inspect and export the measured local evidence.
          </p>
        </div>
      ) : !reviewed ? (
        <p>Complete the post-capture symptom check first.</p>
      ) : !token ? (
        <p>Sign in to verify and save the server-issued reference.</p>
      ) : null}
      {held && (
        <p className="p3-callout danger">
          Safety context is paused. Start a fresh safety check before requesting further guidance.
        </p>
      )}
      {available && !visibleReceipt && (
        <button
          type="button"
          className="p3-btn primary"
          disabled={busy !== null}
          onClick={() => void submit('save')}
        >
          {busy === 'save' ? 'Verifying and saving…' : 'Save trusted assessment'}
        </button>
      )}
      {visibleReceipt && (
        <div className="p3-trusted-receipt">
          <p>
            <strong>Account assessment saved.</strong>{' '}
            {visibleReceipt.status === 'abstained'
              ? 'The server abstained from scoring this result.'
              : 'Server-confirmed movement observation.'}
          </p>
          <dl className="p4-metrics">
            <div>
              <dt>Observation</dt>
              <dd>{visibleReceipt.status}</dd>
            </div>
            <div>
              <dt>Movement score</dt>
              <dd>{visibleReceipt.score === null ? '—' : visibleReceipt.score}</dd>
            </div>
            <div>
              <dt>Analysis confidence</dt>
              <dd>{fmt(visibleReceipt.confidence)}</dd>
            </div>
          </dl>
          {visibleReceipt.dualWarning && (
            <p className="p3-callout danger">
              Movement improvement coexists with active symptom alerts. This is not recovery.
            </p>
          )}
          <button
            type="button"
            className="p3-btn"
            disabled={busy !== null}
            onClick={async () => {
              const t = getToken?.();
              setBusy('pdf');
              const outcome = await downloadAssessmentPdf(visibleReceipt.reportId, getToken);
              if (getToken?.() === t) {
                setNote(outcome.message);
                setBusy(null);
              }
            }}
          >
            Download account PDF
          </button>
          {forecastAvailable && available && !visibleReceipt.hold && visibleReceipt.status === 'measured' && (
            <button
              type="button"
              className="p3-btn"
              disabled={busy !== null}
              onClick={() => void submit('forecast')}
            >
              {busy === 'forecast' ? 'Requesting forecast…' : 'Request 1-second movement forecast'}
            </button>
          )}
        </div>
      )}
      {forecastAvailable && forecast && available && (
        <section className="p4-section">
          <h3>
            <Activity size={18} aria-hidden="true" /> Predictive movement evidence
          </h3>
          {forecast.status === 'abstained' ? (
            <p className="p4-empty">
              Server abstained: {forecast.reason} · confidence {fmt(forecast.confidence)}
            </p>
          ) : (
            <>
              <p className="p3-callout">
                Predicted, not observed. Horizon: {forecast.horizonMs} ms · reported confidence{' '}
                {fmt(forecast.confidence)}. Not a probability of injury or medical clearance.
              </p>
              {forecast.deterioration && (
                <p>
                  {forecast.deterioration.explanation} · reported confidence{' '}
                  {fmt(forecast.deterioration.confidence)}
                </p>
              )}
              <div className="p3-forecast-table">
                <table>
                  <thead>
                    <tr>
                      <th>Offset</th>
                      <th>Joint</th>
                      <th>Predicted angle</th>
                      <th>Confidence</th>
                    </tr>
                  </thead>
                  <tbody>
                    {forecast.points.flatMap((p) =>
                      p.angles.map((a) => (
                        <tr key={p.offsetMs + ':' + a.joint + ':' + a.side}>
                          <td>+{p.offsetMs} ms</td>
                          <td>
                            {a.joint} · {a.side}
                          </td>
                          <td>{a.degrees === null ? '—' : a.degrees + '°'}</td>
                          <td>{fmt(a.confidence)}</td>
                        </tr>
                      )),
                    )}
                  </tbody>
                </table>
              </div>
            </>
          )}
        </section>
      )}
      {note && (
        <p className="p4-note" role="status">
          {note}
        </p>
      )}
      <p className="p4-note">
        A reference is accepted only from the integrated capture producer. The server revalidates ownership,
        consent and current safety before returning a receipt or prediction. No client-generated IDs are
        submitted.
      </p>
    </section>
  );
}
