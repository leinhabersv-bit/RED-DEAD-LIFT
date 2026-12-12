import { useCallback, useEffect, useState, useRef } from 'react';
import { Sparkles, Volume2, Square } from 'lucide-react';
import type { Movement } from '../../types/contracts.ts';
import type { TokenProvider } from '../assessment/p3Api.ts';
import type { LocalFinding } from '../assessment/p3Types.ts';
import { AssistantChatPanel } from '../voice/components/AssistantChatPanel.tsx';
import type { VoiceTranscriptEntry } from '../voice/types.ts';
import '../dashboard/dashboard.css';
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
  const [transcript, setTranscript] = useState<VoiceTranscriptEntry[]>([]);
  const [voiceOptIn, setVoiceOptIn] = useState(false);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const voiceRequest = useRef<AbortController | null>(null);
  const chatRequest = useRef<AbortController | null>(null);
  const [chatSessionId, setChatSessionId] = useState<string | null>(null);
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
  const stopVoice = useCallback(() => {
    voiceRequest.current?.abort();
    audioRef.current?.pause();
    audioRef.current = null;
    if ('speechSynthesis' in window) window.speechSynthesis.cancel();
    setVoiceBusy(false);
  }, []);
  useEffect(() => {
    setTranscript([]); setChatSessionId(null); setChatBusy(false); setVoiceOptIn(false);
    stopVoice();
    return () => { chatRequest.current?.abort(); voiceRequest.current?.abort(); audioRef.current?.pause(); if ('speechSynthesis' in window) window.speechSynthesis.cancel(); };
  }, [token, language, stopVoice]);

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
    if (!token) { setCoaching(null); setLoading(false); setChatSessionId(null); setVoiceText(''); return; }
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
    if (!voiceOptIn || voiceBusy) return;
    stopVoice();
    const controller = new AbortController();
    voiceRequest.current = controller;
    const currentToken = getToken?.();
    const fallbackText =
      coaching?.body ||
      `Completed ${activeIds.movement} capture. Review your measurements and safety guidance.`;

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
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10000)]),
      });
      if (res.ok) {
        const data = (await res.json()) as {
          status?: string;
          text?: string;
          audio_base64?: string | null;
          media_type?: string | null;
        };
        if (controller.signal.aborted || getToken?.() !== currentToken) return;
        const spoken = data.text || fallbackText;
        setVoiceText(spoken);
        if (data.status === 'audio' && data.audio_base64 && data.media_type) {
          const audio = new Audio(`data:${data.media_type};base64,${data.audio_base64}`);
          audioRef.current = audio;
          await audio.play();
          return;
        }
        if ('speechSynthesis' in window) {
          window.speechSynthesis.cancel();
          window.speechSynthesis.speak(new SpeechSynthesisUtterance(spoken));
        } else { setStatusNote('Audio playback is unavailable on this device. The summary is shown as text.'); }
      } else { setStatusNote('Voice service is unavailable. You can still read the summary.'); }
    } catch {
      if (!controller.signal.aborted) setStatusNote('Voice playback could not start. You can still read the summary.');
    } finally {
      if (voiceRequest.current === controller) setVoiceBusy(false);
    }
  }

  async function handleAskCoach(question: string) {
    const q = question.trim().slice(0,200);
    const currentToken = getToken?.();
    if (!q || !currentToken || chatBusy) return;
    chatRequest.current?.abort();
    const controller = new AbortController();
    chatRequest.current = controller;
    const entry = (role: VoiceTranscriptEntry['role'], text: string, provenanceLabel: string): VoiceTranscriptEntry => ({ id: crypto.randomUUID(), role, text, priority: 'routine', playbackMode: 'text_only', provenanceLabel, timestamp: new Date().toISOString() });
    setTranscript(prev => [...prev, entry('user', q, 'You')]);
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
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(8000)]),
      });
      if (controller.signal.aborted || getToken?.() !== currentToken) return;
      if (res.ok) {
        const data = (await res.json()) as { conversation_id?: string; text?: string };
        if (controller.signal.aborted || getToken?.() !== currentToken) return;
        if (data.conversation_id) setChatSessionId(data.conversation_id);
        setTranscript(prev => [...prev, entry('assistant', data.text || 'No response returned.', 'Account coaching')]);
      } else {
        setTranscript(prev => [...prev, entry('system', 'Coach chat is temporarily unavailable.', 'Service status')]);
      }
    } catch {
      if (!controller.signal.aborted) setTranscript(prev => [...prev, entry('system', 'Unable to reach coach chat.', 'Service status')]);
    } finally {
      if (chatRequest.current === controller) setChatBusy(false);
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

      <label className="p3-check"><input type="checkbox" checked={voiceOptIn} onChange={event => { setVoiceOptIn(event.target.checked); if (!event.target.checked) stopVoice(); }} /> Enable spoken coaching</label>
      <button type="button" className="p3-btn" onClick={stopVoice}><Square size={14} aria-hidden="true" /> Stop audio</button>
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
            <button type="button" className="p3-btn" disabled={!voiceOptIn || voiceBusy} onClick={() => { void handleSpeak(); }}>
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
              disabled={!voiceOptIn || voiceBusy}
              onClick={() => { void handleSpeak(); }}
            >
              <Volume2 size={15} aria-hidden="true" /> {voiceBusy ? 'Speaking…' : 'Listen (Voice)'}
            </button>
          </div>
          {voiceText && <p className="p3-field-note" role="status">{voiceText}</p>}

          <div className="sm-dash sm-dash--embedded p4-live-surface">
            <AssistantChatPanel transcript={transcript} conversationId={chatSessionId}
              sending={chatBusy} disabledForHold={false} onSendPrompt={question => void handleAskCoach(question)} />
          </div>
        </div>
      )}
    </div>
  );
}
