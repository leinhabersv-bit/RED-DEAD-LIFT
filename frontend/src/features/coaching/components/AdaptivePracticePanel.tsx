import { useEffect, useRef, useState } from 'react';
import { ClipboardList } from 'lucide-react';
import type { Movement } from '../../../types/contracts.ts';
import type { TokenProvider } from '../../assessment/p3Api.ts';
import {
  parsePracticePlan,
  parseTrustedGuidanceReference,
  type TrustedGuidanceReference,
  type PlanView,
} from '../practicePlan.ts';

export function AdaptivePracticePanel({
  movement,
  safetyIntake,
  language,
  getToken,
  reference,
  contextId,
  onHold,
  busy,
  safetyAvailable,
}: {
  movement: Movement;
  safetyIntake?: Record<string, unknown>;
  language: 'en' | 'es';
  getToken?: TokenProvider;
  reference?: TrustedGuidanceReference | null;
  contextId: string;
  onHold: () => void;
  busy: boolean;
  safetyAvailable: boolean;
}) {
  const token = getToken?.() || null;
  const [result, setResult] = useState<PlanView | null>(null),
    [loading, setLoading] = useState(false),
    [error, setError] = useState('');
  const request = useRef<AbortController | null>(null);
  const verified = parseTrustedGuidanceReference(reference);
  const refKey = verified
    ? verified.session_id + ':' + verified.safety_decision_id + ':' + verified.analysis_id
    : 'local';
  const paused = Boolean(verified && !safetyAvailable);
  const [previous, setPrevious] = useState({
    token,
    language,
    contextId,
    movement,
    refKey,
    safetyIntake,
    paused,
  });
  if (
    previous.token !== token ||
    previous.language !== language ||
    previous.contextId !== contextId ||
    previous.movement !== movement ||
    previous.refKey !== refKey ||
    previous.safetyIntake !== safetyIntake ||
    previous.paused !== paused
  ) {
    setPrevious({ token, language, contextId, movement, refKey, safetyIntake, paused });
    setResult(null);
    setError('');
    setLoading(false);
  }
  useEffect(
    () => () => {
      request.current?.abort();
      request.current = null;
    },
    [token, language, contextId, movement, refKey, safetyIntake, paused],
  );
  const [resultContext, setResultContext] = useState<{
    token: string;
    contextId: string;
    language: string;
    refKey: string;
  } | null>(null);
  const currentResult =
    resultContext?.token === token &&
    resultContext?.contextId === contextId &&
    resultContext?.language === language &&
    resultContext?.refKey === refKey
      ? result
      : null;
  async function check() {
    const currentToken = getToken?.();
    if (!currentToken || busy || loading || request.current || (verified && !safetyAvailable)) return;
    const controller = new AbortController();
    request.current = controller;
    setLoading(true);
    setResult(null);
    setError('');
    const current = () =>
      request.current === controller && !controller.signal.aborted && getToken?.() === currentToken;
    try {
      const response = await fetch('/api/plan/generate', {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + currentToken, 'Content-Type': 'application/json' },
        body: JSON.stringify({ safety_intake: safetyIntake ?? {}, language, ...(verified ?? {}) }),
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10000)]),
      });
      if (!current()) return;
      if (response.status === 409) {
        onHold();
        setError(
          'The server reported a changed or stopped safety context. Recheck safety before requesting guidance.',
        );
        return;
      }
      if (response.status === 401) {
        setError('Sign in again to check plan availability.');
        return;
      }
      if (response.status === 404) {
        setError('Trusted assessment evidence or the plan service is unavailable.');
        return;
      }
      if (!response.ok) {
        setError('The plan service did not respond successfully. No plan was generated.');
        return;
      }
      const parsed = parsePracticePlan(await response.json(), movement, verified);
      if (!current()) return;
      setResultContext({ token: currentToken, contextId, language, refKey });
      setResult(parsed);
      if (parsed.status === 'blocked' || parsed.status === 'unverified') onHold();
    } catch {
      if (current()) setError('The plan service could not be reached. No plan was generated.');
    } finally {
      if (request.current === controller) {
        request.current = null;
        setLoading(false);
      }
    }
  }
  // A backgrounded page must not retain an actionable plan as if its authorization were still fresh.
  useEffect(() => {
    const hide = () => {
      if (document.hidden) {
        request.current?.abort();
        request.current = null;
        setResult(null);
        setLoading(false);
      }
    };
    document.addEventListener('visibilitychange', hide);
    return () => document.removeEventListener('visibilitychange', hide);
  }, []);
  return (
    <section className="p4-section p3-adaptive-plan" aria-label="Adaptive practice plan">
      <div className="p4-section-head">
        <h3>
          <ClipboardList size={18} aria-hidden="true" /> Adaptive practice
        </h3>
        <span className="p4-note">
          {verified ? 'Server evidence reference' : 'Trusted evidence required'}
        </span>
      </div>
      <p>
        Check the server for approved corrective activities, instructions, amounts, rest and safety
        restrictions. The local replay is not a plan authorization.
      </p>
      {!token ? (
        <p className="p4-empty">
          Sign in to check account plan availability. No exercise plan is generated for a guest replay.
        </p>
      ) : (
        <>
          {!verified && (
            <p className="p4-note">
              The current camera flow does not issue a trusted analysis ID. The server can explain eligibility
              but cannot authorize an assessment-specific plan.
            </p>
          )}
          <button
            type="button"
            className="p3-btn"
            disabled={busy || loading || Boolean(verified && !safetyAvailable)}
            onClick={() => void check()}
          >
            {loading ? 'Checking server…' : verified ? 'Request approved plan' : 'Check plan availability'}
          </button>
          {error && (
            <p className="p3-callout" role="status">
              {error}
            </p>
          )}
          {currentResult && (
            <div role="status">
              <p>
                <strong>{currentResult.status.replaceAll('_', ' ')}</strong> · {currentResult.message}
              </p>
              {currentResult.reason && <p className="p4-note">{currentResult.reason.replaceAll('_', ' ')}</p>}
            </div>
          )}
          {currentResult?.status === 'available' && verified && safetyAvailable && (
            <div className="p3-plan-activities">
              <p className="p3-callout">
                Review only. A new safety recheck is required before starting practice. Stop if discomfort
                develops.
              </p>
              {currentResult.activities.map((a) => (
                <details className="p4-practice-card" key={a.id}>
                  <summary>
                    {a.name} · {a.amount}
                  </summary>
                  <p>{a.objective}</p>
                  <ol>
                    {a.instructions.map((item, i) => (
                      <li key={i}>{item}</li>
                    ))}
                  </ol>
                  <p>
                    <strong>Rest:</strong> {a.rest}
                  </p>
                  <p>
                    <strong>Progression conditions</strong>
                  </p>
                  <ul>
                    {a.progression.map((item, i) => (
                      <li key={i}>{item}</li>
                    ))}
                  </ul>
                  <p>
                    <strong>Safety restrictions</strong>
                  </p>
                  <ul>
                    {a.restrictions.map((item, i) => (
                      <li key={i}>{item}</li>
                    ))}
                  </ul>
                  <p className="p4-note">Matched findings: {a.findingCodes.join(', ')}</p>
                </details>
              ))}
            </div>
          )}
        </>
      )}
    </section>
  );
}
