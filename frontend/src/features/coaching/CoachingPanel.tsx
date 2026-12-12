import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { MessageSquare, Sparkles, Volume2 } from 'lucide-react';
import type { Movement } from '../../types/contracts.ts';
import type { TokenProvider } from '../assessment/p3Api.ts';
import type { LocalFinding } from '../assessment/p3Types.ts';
import { buildGuidanceRequest, buildLocalSessionSummary } from './p4Logic.ts';

interface AssessmentCompleteDetail {
  assessment_id?: string;
  session_id?: string;
  movement?: Movement;
}

interface BackendCoachRecommendation {
  practice_id?: string;
  details?: {
    name?: string;
    objective?: string;
    instructions?: string[];
    rest_guidance?: string;
  };
}

interface BackendCoachResponse {
  summary?: string;
  visual_safety_message?: string;
  source?: string;
  explanations?: Array<{ finding_code: string; practice_id: string; text: string }>;
  recommendations?: BackendCoachRecommendation[];
  decision?: { message?: string; status?: string };
}

export interface CoachingPanelProps {
  assessmentId: string;
  sessionId: string;
  movement: Movement;
  safetyIntake?: Record<string, unknown>;
  findings?: LocalFinding[];
  reps?: number;
  qualityPct?: number | null;
  getToken?: TokenProvider;
}

export function CoachingPanel({
  assessmentId,
  sessionId,
  movement,
  safetyIntake,
  findings,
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
  const [language, setLanguage] = useState<'en' | 'es'>('en');
  const [coaching, setCoaching] = useState<{
    title: string;
    body: string;
    safetyNote: string;
    explanations: string[];
    recommendations: Array<{ name: string; objective: string; steps: string[] }>;
  } | null>(null);
  const [statusNote, setStatusNote] = useState('');
  const [loading, setLoading] = useState(false);

  const [voiceBusy, setVoiceBusy] = useState(false);
  const [voiceText, setVoiceText] = useState('');
  const [chatQuestion, setChatQuestion] = useState('');
  const [chatSessionId, setChatSessionId] = useState<string | null>(null);
  const [chatReply, setChatReply] = useState('');
  const [chatBusy, setChatBusy] = useState(false);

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

  const fetchCoaching = useCallback(async (signal?: AbortSignal) => {
    const currentToken = getToken?.();
    if (!currentToken) {
      setCoaching(null);
      setStatusNote('');
      return;
    }

    setLoading(true);
    setCoaching(null);
    setStatusNote('');
    const headers = {
      Authorization: `Bearer ${currentToken}`,
      'Content-Type': 'application/json',
    };
    const reqSignal = signal
      ? AbortSignal.any([signal, AbortSignal.timeout(10000)])
      : AbortSignal.timeout(10000);

    const payload = buildGuidanceRequest({
      movement: activeIds.movement,
      reps,
      qualityPct,
      findings,
      safetyIntake,
      language,
    });

    try {
      let res = await fetch('/api/coach/recommend', {
        method: 'POST',
        headers,
        body: JSON.stringify(payload),
        signal: reqSignal,
      });
      if (!res.ok && res.status !== 401) {
        const { language: _lang, ...sessionPayload } = payload;
        void _lang;
        res = await fetch('/api/coach/session', {
          method: 'POST',
          headers,
          body: JSON.stringify(sessionPayload),
          signal: reqSignal,
        });
      }

      if (signal?.aborted || getToken?.() !== currentToken) return;
      if (res.ok) {
        const data = (await res.json()) as BackendCoachResponse;
        if (signal?.aborted || getToken?.() !== currentToken) return;
        setCoaching({
          title:
            data.source === 'adaption_ai'
              ? 'Adaption AI Coaching'
              : 'Coaching Guidance',
          body:
            data.summary ||
            data.decision?.message ||
            'Guidance prepared from your assessment observations.',
          safetyNote: data.visual_safety_message || '',
          explanations: (data.explanations ?? []).map((e) => e.text),
          recommendations: (data.recommendations ?? []).map((r) => ({
            name: r.details?.name || r.practice_id || 'Practice exercise',
            objective: r.details?.objective || '',
            steps: r.details?.instructions ?? [],
          })),
        });
      } else {
        setStatusNote(
          res.status === 401
            ? 'Sign in again to load personalized coaching.'
            : 'Coaching service is currently unavailable; showing on-device session summary.',
        );
      }
    } catch (error) {
      if (!signal?.aborted && getToken?.() === currentToken && (error as Error).name !== 'AbortError') {
        setStatusNote('Offline or coaching service unreachable; showing local session summary.');
      }
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }, [activeIds.movement, findings, getToken, language, qualityPct, reps, safetyIntake]);

  useEffect(() => {
    if (!token) { setCoaching(null); setLoading(false); setChatSessionId(null); setChatReply(''); setVoiceText(''); return; }
    let active = true;
    const controller = new AbortController();
    queueMicrotask(() => {
      if (active) void fetchCoaching(controller.signal);
    });
    return () => {
      active = false;
      controller.abort();
    };
  }, [token, fetchCoaching]);

  async function handleSpeak() {
    const currentToken = getToken?.();
    const fallbackText =
      coaching?.body ||
      `Completed ${activeIds.movement} assessment with ${reps ?? 0} repetitions.`;

    if (!currentToken) {
      if ('speechSynthesis' in window) {
        window.speechSynthesis.cancel();
        window.speechSynthesis.speak(new SpeechSynthesisUtterance(fallbackText));
      }
      setVoiceText(fallbackText);
      return;
    }

    setVoiceBusy(true);
    try {
      const payload = buildGuidanceRequest({
        movement: activeIds.movement,
        reps,
        qualityPct,
        findings,
        safetyIntake,
        language,
      });
      const res = await fetch('/api/voice/speak', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${currentToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          ...payload,
          category: 'assessment_summary',
        }),
        signal: AbortSignal.timeout(10000),
      });
      if (res.ok) {
        const data = (await res.json()) as {
          status?: string;
          text?: string;
          audio_base64?: string | null;
          media_type?: string | null;
        };
        if (getToken?.() !== currentToken) return;
        const spoken = data.text || fallbackText;
        setVoiceText(spoken);
        if (data.status === 'audio' && data.audio_base64 && data.media_type) {
          const audio = new Audio(`data:${data.media_type};base64,${data.audio_base64}`);
          await audio.play();
          return;
        }
        if ('speechSynthesis' in window) {
          window.speechSynthesis.cancel();
          window.speechSynthesis.speak(new SpeechSynthesisUtterance(spoken));
        } else { setStatusNote('Audio playback is unavailable on this device. The summary is shown as text.'); }
      } else { setStatusNote('Voice service is unavailable. You can still read the summary.'); }
    } catch {
      setStatusNote('Voice playback could not start. You can still read the summary.');
    } finally {
      setVoiceBusy(false);
    }
  }

  async function handleAskCoach(event: FormEvent) {
    event.preventDefault();
    const q = chatQuestion.trim();
    const currentToken = getToken?.();
    if (!q || !currentToken) return;
    setChatBusy(true);
    try {
      const { language: _l, ...context } = buildGuidanceRequest({
        movement: activeIds.movement,
        reps,
        qualityPct,
        findings,
        safetyIntake,
        language,
      });
      void _l;
      const body = chatSessionId
        ? { language, question: q, conversation_id: chatSessionId }
        : { language, question: q, context };
      const res = await fetch('/api/voice/chat', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${currentToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(8000),
      });
      if (getToken?.() !== currentToken) return;
      if (res.ok) {
        const data = (await res.json()) as { conversation_id?: string; text?: string };
        if (getToken?.() !== currentToken) return;
        if (data.conversation_id) setChatSessionId(data.conversation_id);
        setChatReply(data.text || '');
        setChatQuestion('');
      } else {
        setChatReply('Coach chat is temporarily unavailable.');
      }
    } catch {
      setChatReply('Unable to reach coach chat.');
    } finally {
      setChatBusy(false);
    }
  }

  const localSummary = buildLocalSessionSummary({
    assessmentId: activeIds.assessmentId,
    sessionId: activeIds.sessionId,
    movement: activeIds.movement,
    reps,
    qualityPct,
  });

  return (
    <div className="p3-panel p3-paper" aria-label="Coaching and voice">
      <div className="p3-viewport-head">
        <h2><Sparkles size={17} aria-hidden="true" /> Coaching &amp; Voice</h2>
        <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
          <button
            type="button"
            className="p3-btn"
            style={{ minHeight: 32, padding: '4px 10px', fontSize: 11 }}
            aria-label="Toggle coaching language"
            onClick={() => {
              setChatSessionId(null);
              setLanguage((prev) => (prev === 'en' ? 'es' : 'en'));
            }}
          >
            {language.toUpperCase()}
          </button>
          <span className="p3-pill">{token ? 'AUTHENTICATED' : 'LOCAL MODE'}</span>
        </div>
      </div>

      {!token ? (
        <div>
          <p>Sign in via Account safety and coaching to unlock Adaption AI explanations, Practice Library recommendations, and ElevenLabs voice cues.</p>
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
          <div className="p3-actions">
            <button type="button" className="p3-btn" onClick={() => { void handleSpeak(); }}>
              <Volume2 size={15} aria-hidden="true" /> Spoken Summary
            </button>
          </div>
          {voiceText && <p role="status">{voiceText}</p>}
        </div>
      ) : (
        <div>
          {loading && <p role="status">Loading coaching guidance and practice plan…</p>}
          {statusNote && <p className="p3-callout" role="status">{statusNote}</p>}

          {coaching && (
            <div className="p3-callout ok">
              <strong>{coaching.title}</strong>
              <p>{coaching.body}</p>
              {coaching.safetyNote && <p className="p3-field-note">{coaching.safetyNote}</p>}
              {coaching.explanations.length > 0 && (
                <ul className="p3-findings-list">
                  {coaching.explanations.map((item, idx) => (
                    <li key={idx}><span>{item}</span></li>
                  ))}
                </ul>
              )}
              {coaching.recommendations.length > 0 && (
                <ul className="p3-findings-list">
                  {coaching.recommendations.map((rec, idx) => (
                    <li key={idx}>
                      <span>
                        <strong>{rec.name}:</strong> {rec.objective}
                        {rec.steps[0] ? ` (${rec.steps[0]})` : ''}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}

          <div className="p3-actions">
            <button
              type="button"
              className="p3-btn"
              disabled={loading}
              onClick={() => { void fetchCoaching(); }}
            >
              Refresh coaching
            </button>
            <button
              type="button"
              className="p3-btn"
              disabled={voiceBusy}
              onClick={() => { void handleSpeak(); }}
            >
              <Volume2 size={15} aria-hidden="true" /> {voiceBusy ? 'Speaking…' : 'Listen (Voice)'}
            </button>
          </div>
          {voiceText && <p className="p3-field-note" role="status">{voiceText}</p>}

          <form onSubmit={handleAskCoach} style={{ marginTop: 12 }}>
            <label className="p3-field">
              <span>Ask Coach</span>
              <div className="p3-coach-input">
                <input
                  value={chatQuestion}
                  maxLength={200}
                  placeholder={language === 'es' ? 'Pregunta sobre tu evaluación…' : 'Ask about your movement cues…'}
                  onChange={(e) => setChatQuestion(e.target.value)}
                />
                <button type="submit" className="p3-btn primary" disabled={chatBusy || !chatQuestion.trim()}>
                  <MessageSquare size={15} aria-hidden="true" /> Ask
                </button>
              </div>
            </label>
            {chatReply && <p className="p3-callout" role="status">{chatReply}</p>}
          </form>
        </div>
      )}
    </div>
  );
}
