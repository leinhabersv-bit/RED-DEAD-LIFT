import { useCoachLanguage } from '../voice/useCoachLanguage.ts';
import { changeLanguage } from '../voice/language.ts';
import { useMemo, useCallback, useEffect, useState, useRef } from 'react';
import { Sparkles, Volume2, Square } from 'lucide-react';
import type { Movement } from '../../types/contracts.ts';
import type { TokenProvider } from '../assessment/p3Api.ts';
import type { LocalFinding } from '../assessment/p3Types.ts';
import { AssistantChatPanel } from '../voice/components/AssistantChatPanel.tsx';
import { primeVoiceSynthesis, selectCoachVoice, stopBrowserSpeech } from '../voice/voicePlayer.ts';
import { AdaptivePracticePanel } from './components/AdaptivePracticePanel.tsx';
import { parseTrustedGuidanceReference,type TrustedGuidanceReference } from './practicePlan.ts';
import type { VoiceTranscriptEntry } from '../voice/types.ts';
import '../dashboard/dashboard.css';
import { permitsGuidance, practiceCards, verifiedPracticeCards, buildGuidanceRequest, buildLocalSessionSummary } from './p4Logic.ts';
import { chatTurn, speechTurn, conversationId, recoverySafety, RECOVERY_NOTICE, type RecoveryStage } from './conversationRecovery.ts';

interface BackendCoachResponse {
  summary?: string;
  visual_safety_message?: string;
  source?: string;
  explanations?: Array<{ finding_code: string; practice_id: string; text: string }>;
  recommendations?: unknown;
  decision?: { movement?: string | null; message?: string; status?: string; reason_code?: string };
  safety?: { status?: string; allowed_movements?: string[]; restricted_movements?: string[]; escalation_message?: string | null };
  provider?: { state?: string; reason?: string };
}

export interface CoachingPanelProps {
  assessmentId: string;
  sessionId: string;
  movement: Movement;
  safetyIntake?: Record<string, unknown>;
  findings?: LocalFinding[];
  reps?: number;
  qualityPct?: number | null;
  localEvidence?: Record<'en'|'es',string>;
  trustedReference?: TrustedGuidanceReference | null;
  onTrustedHold?:(message?:string)=>void;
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
  localEvidence,
  trustedReference,
  onTrustedHold,
  getToken,
}: CoachingPanelProps) {
  const activeIds = { assessmentId, sessionId, movement };
  const language = useCoachLanguage();
  const [coaching, setCoaching] = useState<{
    title: string;
    body: string;
    safetyNote: string;
    explanations: string[];
    recommendations: ReturnType<typeof practiceCards>;
  } | null>(null);
  const [statusNote, setStatusNote] = useState('');
  const [serverSafety, setServerSafety] = useState<'unknown' | 'hold' | 'available'>('unknown');
  const [guidanceStatus, setGuidanceStatus] = useState('');
  const [responseToken, setResponseToken] = useState<string | null>(null);
  const coachingRequest = useRef<AbortController | null>(null);
  const [loading, setLoading] = useState(false);

  const [playback, setPlayback] = useState<'idle' | 'playing' | 'paused'>('idle');
  const [voiceBusy, setVoiceBusy] = useState(false);
  const [voiceText, setVoiceText] = useState('');
  const [voiceSource,setVoiceSource] = useState('');
  const [transcript, setTranscript] = useState<VoiceTranscriptEntry[]>([]);
  const [voiceOptIn, setVoiceOptIn] = useState(false);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const speechRef = useRef<SpeechSynthesisUtterance | null>(null);
  const voiceRequest = useRef<AbortController | null>(null);
  const chatRequest = useRef<AbortController | null>(null);
  const [chatSessionId, setChatSessionId] = useState<string | null>(null);
  const [chatBusy, setChatBusy] = useState(false);
  const [recovery, setRecoveryState] = useState<RecoveryStage>('idle');
  const recoveryRef = useRef<RecoveryStage>('idle');
  const recoveryRequest = useRef<AbortController | null>(null);
  const [safetyNotice, setSafetyNotice] = useState('');
  const setRecovery = useCallback((stage: RecoveryStage) => { recoveryRef.current = stage; setRecoveryState(stage); }, []);

  const token = getToken?.() || null;
  const reference = useMemo(() => parseTrustedGuidanceReference(trustedReference), [trustedReference]);
  const referenceKey = reference ? reference.session_id+':'+reference.safety_decision_id+':'+reference.analysis_id : 'local';
  const visibleCoaching = responseToken === token ? coaching : null;
  const hold = recovery !== 'idle' || responseToken !== token || serverSafety !== 'available';
  function applySafety(data: BackendCoachResponse) {
    const status = reference && permitsGuidance(data, movement) ? 'available' : data.safety?.status ? 'hold' : 'unknown';
    setServerSafety(status);
    setGuidanceStatus(data.decision?.status ?? 'unknown');
    setResponseToken(getToken?.() || null);
    const notice = data.visual_safety_message || data.safety?.escalation_message || '';
    if (notice) setSafetyNotice(notice);
    if(data.safety?.status==='consult'||data.safety?.status==='urgent'||(Array.isArray(data.safety?.restricted_movements)&&data.safety.restricted_movements.includes(movement)))onTrustedHold?.(notice || 'Current safety restricts this movement.');
    return status;
  }
  const stopVoice = useCallback(() => {
    voiceRequest.current?.abort();
    voiceRequest.current = null;
    audioRef.current?.pause();
    audioRef.current = null;
    if (speechRef.current) window.speechSynthesis.cancel();
    speechRef.current = null;
    setVoiceBusy(false); setPlayback('idle');
  }, []);
  async function togglePlayback() {
    if ((getToken?.() || null) !== token || !voiceOptIn || document.hidden) return stopVoice();
    const audio = audioRef.current;
    const speech = speechRef.current;
    if (!audio && !speech) return;
    const resume = playback === 'paused';
    try {
      if (audio) {
        if (resume) await audio.play();
        else audio.pause();
      } else if (resume) window.speechSynthesis.resume();
      else window.speechSynthesis.pause();
      if (audioRef.current === audio && speechRef.current === speech) setPlayback(resume ? 'playing' : 'paused');
    } catch {
      if (audioRef.current !== audio || speechRef.current !== speech) return;
      stopVoice();
      setStatusNote('Playback interrupted. Read the text or restart audio.');
    }
  }
  const [context, setContext] = useState({ token, language, sessionId, referenceKey });
  if (context.token !== token || context.language !== language || context.sessionId !== sessionId || context.referenceKey !== referenceKey) {
    setContext({ token, language, sessionId, referenceKey });
    setCoaching(null); setLoading(false); setStatusNote(''); setVoiceBusy(false); setPlayback('idle');
    setTranscript([]); setChatSessionId(null); setChatBusy(false); setVoiceOptIn(false);
    setVoiceText(''); setVoiceSource(''); setServerSafety('unknown'); setResponseToken(null); setGuidanceStatus('');
    setRecoveryState('idle'); setSafetyNotice('');
  }
  useEffect(() => {
    primeVoiceSynthesis();
    return () => {
      chatRequest.current?.abort();
      voiceRequest.current?.abort();
      recoveryRequest.current?.abort(); recoveryRequest.current = null;
      recoveryRef.current = 'idle';
      audioRef.current?.pause();
      audioRef.current = null;
      if (speechRef.current) window.speechSynthesis.cancel();
      speechRef.current = null;
    };
  }, [token, language, sessionId, referenceKey]);

  useEffect(() => {
    const urgent = (event: Event) => {
      if ((event as CustomEvent<{ priority?: string }>).detail?.priority !== 'urgent') return;
      stopVoice();
      chatRequest.current?.abort(); coachingRequest.current?.abort(); recoveryRequest.current?.abort(); recoveryRequest.current = null;
      setChatBusy(false); setLoading(false); setChatSessionId(null); setTranscript([]); setCoaching(null);
      setServerSafety('hold'); setVoiceText(''); setVoiceSource('');
      const notice = 'An urgent safety cue interrupted guidance. Stop exercising and review your symptoms before continuing.';
      setSafetyNotice(notice);
      onTrustedHold?.(notice);
      setRecovery('required');
    };
    window.addEventListener('safemove:voice-cue', urgent);
    window.addEventListener('safemove:voice-stop', stopVoice);
    const onHide = () => { if (document.hidden) stopVoice(); };
    document.addEventListener('visibilitychange', onHide);
    return () => { window.removeEventListener('safemove:voice-cue', urgent); window.removeEventListener('safemove:voice-stop', stopVoice); document.removeEventListener('visibilitychange', onHide); };
  }, [stopVoice, setRecovery, onTrustedHold]);

  const fetchCoaching = useCallback(async (mode: 'combined' | 'explain' | 'practice' = 'combined') => {
    if (recoveryRef.current !== 'idle') return;
    stopVoice(); chatRequest.current?.abort(); setChatBusy(false); setTranscript([]);
    const currentToken = getToken?.();
    coachingRequest.current?.abort();
    const controller = new AbortController();
    coachingRequest.current = controller;
    const current = () => !controller.signal.aborted && getToken?.() === currentToken && coachingRequest.current === controller;
    if (!currentToken) {
      setCoaching(null);
      setStatusNote('');
      return;
    }

    setLoading(true);
    setServerSafety('unknown');
    setGuidanceStatus('');
    setChatSessionId(null);
    setCoaching(null);
    setStatusNote('');
    const headers = {
      Authorization: `Bearer ${currentToken}`,
      'Content-Type': 'application/json',
    };
    const reqSignal = AbortSignal.any([controller.signal, AbortSignal.timeout(10000)]);

    const payload = buildGuidanceRequest({
      movement: activeIds.movement,
      reps,
      qualityPct,
      findings,
      safetyIntake,
      language,
      trustedReference: reference,
    });

    try {
      const endpoint = mode === 'practice' ? '/api/recommendations'
        : mode === 'explain' ? '/api/coach/explain' : '/api/coach/recommend';
      const res = await fetch(endpoint, {
        method: 'POST', headers, body: JSON.stringify(payload), signal: reqSignal,
      });
      if (!current()) return;
      if (reference && (res.status===409 || res.status===401)) { onTrustedHold?.(); return; }
      if (res.ok) {
        const data = (await res.json()) as BackendCoachResponse;
        if (!current()) return;
        const available = Boolean(reference && permitsGuidance(data, activeIds.movement));
        const practiceOnly = mode === 'practice';
        setServerSafety(available ? 'available' : data.safety?.status ? 'hold' : 'unknown');
        const notice = data.visual_safety_message || data.safety?.escalation_message || '';
        if (notice) setSafetyNotice(notice);
        if(data.safety?.status==='consult'||data.safety?.status==='urgent'||(Array.isArray(data.safety?.restricted_movements)&&data.safety.restricted_movements.includes(activeIds.movement)))onTrustedHold?.(notice || 'Current safety restricts this movement.');
        setGuidanceStatus(data.decision?.status ?? 'unknown');
        setResponseToken(currentToken);
        const trustedGuidance = available && ['safe_gate', 'deterministic_fallback', 'adaption_ai'].includes(data.source ?? '');
        setCoaching({
          title: practiceOnly ? 'Practice options' : mode === 'explain' ? 'Understanding your assessment' :
            data.source === 'adaption_ai' && trustedGuidance ? 'Adaption AI coaching' : data.source === 'deterministic_fallback' ? 'Rule-based guidance' : data.source === 'mock' ? 'Synthetic provider response' : 'Safety and evidence guidance',
          body:
            (practiceOnly ? data.decision?.message : trustedGuidance ? data.summary : data.visual_safety_message) ||
            data.decision?.message ||
            'No assessment-specific guidance is available.',
          safetyNote: data.visual_safety_message || data.safety?.escalation_message || '',
          explanations: trustedGuidance ? (data.explanations ?? []).map((e) => e.text) : [],
          recommendations: available && practiceOnly
            ? verifiedPracticeCards(data, activeIds.movement)
            : trustedGuidance ? practiceCards(data, activeIds.movement) : [],
        });
      } else {
        setStatusNote(
          res.status === 401
            ? 'Sign in again to load personalized coaching.'
            : 'Coaching service is currently unavailable; showing on-device session summary.',
        );
      }
    } catch (error) {
      if (current() && (error as Error).name !== 'AbortError') {
        setStatusNote('Offline or coaching service unreachable; showing local session summary.');
      }
    } finally {
      if (current()) setLoading(false);
    }
  }, [activeIds.movement, findings, getToken, language, qualityPct, reps, safetyIntake, reference, onTrustedHold, stopVoice]);

  useEffect(() => {
    if (!token) return;
    let active = true;
    queueMicrotask(() => { if (active) void fetchCoaching(); });
    return () => { active = false; coachingRequest.current?.abort(); };
  }, [token, fetchCoaching]);

  function requireRecovery() {
    stopVoice(); chatRequest.current?.abort(); coachingRequest.current?.abort();
    recoveryRequest.current?.abort(); recoveryRequest.current = null;
    setChatSessionId(null); setTranscript([]); setCoaching(null); setLoading(false); setChatBusy(false);
    setServerSafety('unknown'); setGuidanceStatus(''); setResponseToken(null);
    setVoiceText(''); setVoiceSource(''); setVoiceOptIn(false);
    setStatusNote(RECOVERY_NOTICE); setRecovery('required');
  }

  async function refreshRecoverySafety() {
    const currentToken = getToken?.();
    if (!currentToken || recoveryRef.current !== 'required' || recoveryRequest.current) return;
    stopVoice(); setRecovery('checking');
    const controller = new AbortController(); recoveryRequest.current = controller;
    const current = () => recoveryRequest.current === controller && !controller.signal.aborted && getToken?.() === currentToken;
    try {
      const res = await fetch('/api/safety/check', {
        method: 'POST', headers: { Authorization: 'Bearer '+currentToken, 'Content-Type': 'application/json' },
        body: JSON.stringify(safetyIntake ?? {}), signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10000)]),
      });
      if (!current()) return;
      if (!res.ok) { setStatusNote('Safety refresh unavailable. No conversation was restarted.'); setRecovery('required'); return; }
      const result = recoverySafety(await res.json(), movement);
      if (!current()) return;
      if (result.status === 'hold') { setSafetyNotice(result.message); setRecovery('required'); onTrustedHold?.(result.message); return; }
      setStatusNote(result.message); setRecovery(result.status === 'ready' ? 'ready' : 'required');
    } catch { if (current()) { setStatusNote('Safety refresh could not be confirmed. Try again or start fresh screening.'); setRecovery('required'); } }
    finally { if (recoveryRequest.current === controller) recoveryRequest.current = null; }
  }

  function readLocalEvidence() {
    if (!voiceOptIn || voiceBusy || loading || chatBusy || recoveryRef.current !== 'idle') return;
    primeVoiceSynthesis();
    stopVoice();
    const text = localEvidence?.[language] ?? (language === 'es' ? 'Registro temporal. Consulte las mediciones y las indicaciones de seguridad.' : 'Temporary capture. Review your measurements and safety guidance.');
    setVoiceText(text);
    setVoiceSource('Captured evidence · text');
    // Prefer an on-device browser voice so measured values stay local.
    if (!('speechSynthesis' in window) || !('SpeechSynthesisUtterance' in window)) {
      setVoiceSource('Captured evidence · device speech unavailable, text shown');
      return;
    }
    try {
      const voice = selectCoachVoice(language, true);
      if (!voice) { setVoiceSource('Captured evidence · text only'); return; }
      stopBrowserSpeech();
      const utterance = new SpeechSynthesisUtterance(text);
      if (voice) utterance.voice = voice;
      utterance.lang = voice?.lang || (language === 'es' ? 'es-ES' : 'en-US');
      speechRef.current = utterance; setPlayback('playing'); setVoiceBusy(true);
      setVoiceSource('Captured evidence · device voice');
      const finish = () => { if (speechRef.current === utterance) { speechRef.current = null; setVoiceBusy(false); setPlayback('idle'); } };
      utterance.onend = finish; utterance.onerror = finish;
      window.speechSynthesis.speak(utterance);
    } catch { speechRef.current = null; setVoiceBusy(false); setPlayback('idle'); setVoiceSource('Captured evidence · text only'); }
  }

  async function handleSpeak() {
    if (!voiceOptIn || voiceBusy || loading || chatBusy || recoveryRef.current !== 'idle') return;
    const currentToken = getToken?.();
    if (!currentToken) { readLocalEvidence(); return; }
    stopVoice();
    const controller = new AbortController();
    voiceRequest.current = controller;
    setVoiceSource('Account guidance · awaiting response');
    setVoiceText('');
    setVoiceBusy(true);
    try {
      const payload = buildGuidanceRequest({
        movement: activeIds.movement,
        reps,
        qualityPct,
        findings,
        safetyIntake,
        language,
        trustedReference: reference,
      });
      const { language: _l, ...speechContext } = payload;
      void _l;
      const res = await fetch('/api/voice/speak', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${currentToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(speechTurn(language, chatSessionId, speechContext, hold)),
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10000)]),
      });
      if (controller.signal.aborted || voiceRequest.current !== controller || getToken?.() !== currentToken) return;
      if (res.status === 404 && chatSessionId) { requireRecovery(); return; }
      if(res.status===409||res.status===401){stopVoice();onTrustedHold?.('Account or safety context changed. Start a fresh safety check.');return;}
      if (res.ok) {
        const data = (await res.json()) as {
          status?: string;
          text?: string;
          audio_base64?: string | null;
          media_type?: string | null;
        } & BackendCoachResponse;
        if (controller.signal.aborted || voiceRequest.current !== controller || getToken?.() !== currentToken) return;
        const safety = applySafety(data);
        if (safety !== 'available') {
          setCoaching(null);
          window.speechSynthesis?.cancel();
          if (!hold || !data.safety?.status || !data.decision?.status || !data.visual_safety_message) {
            setVoiceSource('Account safety response · text');
            setVoiceText(data.visual_safety_message || 'Guidance paused. Refresh your safety check.');
            return;
          }
          // A fresh hold is visual-only, even if the response carries audio.
          setVoiceSource('Account safety response · text');
          setVoiceText(data.visual_safety_message);
          return;
        }
        const spoken = safety === 'available' ? data.text || data.visual_safety_message || 'No approved spoken guidance was returned.' : data.visual_safety_message || 'Guidance paused.';
        setVoiceText(spoken);
        setVoiceSource('Account guidance · text');
        if (safety === 'available' && data.status === 'audio' && data.audio_base64 && data.media_type === 'audio/mpeg') {
          setVoiceSource('Account guidance · server audio');
          const audio = new Audio(`data:${data.media_type};base64,${data.audio_base64}`);
          audioRef.current = audio; setPlayback('playing');
          const finishPlayback = () => { if (audioRef.current === audio) { audioRef.current = null; setVoiceBusy(false); setPlayback('idle'); } };
          audio.onended = finishPlayback;
          audio.onerror = finishPlayback;
          await audio.play();
          return;
        }
        if ('speechSynthesis' in window && 'SpeechSynthesisUtterance' in window) {
          const localVoice = selectCoachVoice(language, true);
          if (!localVoice) { setVoiceSource('Account guidance · text only'); return; }
          stopBrowserSpeech();
          setVoiceSource('Account guidance · device speech');
          const utterance = new SpeechSynthesisUtterance(spoken);
          if (localVoice) utterance.voice = localVoice;
          utterance.lang = localVoice?.lang || (language === 'es' ? 'es-ES' : 'en-US');
          speechRef.current = utterance; setPlayback('playing');
          const finish = () => { if (speechRef.current === utterance) { speechRef.current = null; setVoiceBusy(false); setPlayback('idle'); } };
          utterance.onend = finish; utterance.onerror = finish;
          window.speechSynthesis.speak(utterance);
          return;
        }
        setStatusNote('Audio playback is unavailable on this device. The summary is shown as text.');
      } else { setVoiceSource('Account voice unavailable'); setVoiceText('The account voice service could not respond. You can read the captured evidence separately.'); setStatusNote('Voice service is unavailable. You can still read the summary.'); }
    } catch {
      if (!controller.signal.aborted && voiceRequest.current === controller && getToken?.() === currentToken) { audioRef.current?.pause(); audioRef.current = null; setVoiceSource('Audio unavailable · text shown'); setStatusNote('Voice playback could not start. You can still read the summary.'); }
    } finally {
      if (voiceRequest.current === controller && !audioRef.current && !speechRef.current) { setVoiceBusy(false); setPlayback('idle'); }
    }
  }

  async function handleAskCoach(question: string) {
    const q = question.trim().slice(0,200);
    const currentToken = getToken?.();
    if (!q || !currentToken || chatBusy || loading || recoveryRef.current === 'required' || recoveryRef.current === 'checking') return;
    stopVoice();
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
        trustedReference: reference,
      });
      void _l;
      const body = chatTurn(language, q, chatSessionId, context);
      const res = await fetch('/api/voice/chat', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${currentToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(body),
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(8000)]),
      });
      if (controller.signal.aborted || chatRequest.current !== controller || getToken?.() !== currentToken) return;
      if (res.status === 404) { requireRecovery(); return; }
      if(res.status===409||res.status===401){stopVoice();onTrustedHold?.('Account or safety context changed. Start a fresh safety check.');return;}
      if (res.ok) {
        const data = (await res.json()) as { conversation_id?: string; text?: string; status?: string } & BackendCoachResponse;
        if (controller.signal.aborted || chatRequest.current !== controller || getToken?.() !== currentToken) return;
        const id = conversationId(data.conversation_id);
        if (!id || (chatSessionId && id !== chatSessionId)) { requireRecovery(); return; }
        setChatSessionId(id); setRecovery('idle'); setStatusNote('');
        const allowed = applySafety(data) === 'available' && data.status !== 'restricted';
        if (!allowed) { setCoaching(null); stopVoice(); }
        const text = allowed ? data.text || 'No response returned.' : data.visual_safety_message || data.safety?.escalation_message || 'Personalized guidance paused. Review the current safety decision.';
        setTranscript(prev => [...prev, entry('assistant', text, allowed ? 'Account coaching' : 'Safety response')]);
      } else {
        setTranscript(prev => [...prev, entry('system', 'Coach chat is temporarily unavailable. No automatic retry was sent.', 'Service status')]);
      }
    } catch {
      if (!controller.signal.aborted && getToken?.() === currentToken) setTranscript(prev => [...prev, entry('system', 'Unable to reach coach chat.', 'Service status')]);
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
    <section id="p4-coaching" className="p3-panel p3-paper p4-dossier p4-coaching" aria-label="Coaching and voice">
      <header className="p4-masthead">
        <div><span className="p4-kicker">Your field guide</span><h2>Coaching &amp; voice</h2>
          <p>Read or listen to your session summary.</p></div>
        <Sparkles size={24} aria-hidden="true" />
        <span className="p4-status" role="status">{token ? 'Signed in' : 'On device'}</span>
      </header>
      <div className="p4-dossier-body">
        {!token ? <>
          <p className="p4-empty">Guest session · Measurements are available until you leave this review.</p>
          <dl className="p4-metrics">
            <div><dt>Movement</dt><dd>{localSummary.movement}</dd></div>
            <div><dt>Session</dt><dd>{localSummary.repsLabel}</dd></div>
            <div><dt>Frames tracked</dt><dd>{localSummary.qualityLabel}</dd></div>
          </dl>
        </> : <>
          {loading && <p className="p4-empty" role="status">Loading your coaching guidance…</p>}
          {statusNote && <p className="p3-callout" role="status">{statusNote}</p>}
          {guidanceStatus === 'insufficient_evidence' && <p className="p4-empty">No trusted assessment evidence is available for personalized exercise recommendations.</p>}
          {safetyNotice && <p className="p3-callout" role="status">{safetyNotice}</p>}
          {recovery !== 'idle' && (
            <section className="p4-section" aria-label="Conversation recovery">
              <h3>Reconnect coaching</h3>
              <p>Previous answers and audio were cleared. If your symptoms changed, stop and start a fresh screening.</p>
              {recovery === 'ready' ? (
                <p role="status">Safety refreshed. Ask a new question below. Audio stays off until you receive a new answer.</p>
              ) : (
                <button type="button" className="p3-btn" disabled={recovery === 'checking'}
                  onClick={() => void refreshRecoverySafety()}>
                  {recovery === 'checking' ? 'Checking current safety…' : 'Refresh current safety'}
                </button>
              )}
            </section>
          )}
          {hold && !loading && <p className="p4-note">Safety guidance only until the current server decision permits this movement.</p>}
          {visibleCoaching && <section className="p4-section">
            <h3>{visibleCoaching.title}</h3><p>{visibleCoaching.body}</p>
            {visibleCoaching.safetyNote && <p className="p3-callout">{visibleCoaching.safetyNote}</p>}
            {visibleCoaching.explanations.length > 0 && <ul className="p4-guidance-list">{visibleCoaching.explanations.map((item,idx) => <li key={idx}>{item}</li>)}</ul>}
            {visibleCoaching.recommendations.length > 0 && <div className="p4-recommendations">
              <h3>Practice recommendations</h3>
              {visibleCoaching.recommendations.map((rec,idx) => <details key={idx} className="p4-practice-card">
                <summary>{rec.name}</summary>
                <p>{rec.observation}</p><p><strong>Focus</strong> · {rec.focus}</p>
                <p className="p4-note">{rec.reason}</p>
              </details>)}
            </div>}
          </section>}
          <fieldset className="p4-actions p4-guidance-options" disabled={loading || chatBusy || voiceBusy || recovery !== 'idle'}>
            <legend>Coaching options</legend>
            <button type="button" className="p3-btn p4-refresh" onClick={() => void fetchCoaching()}>Refresh coaching</button>
            <button type="button" className="p3-btn" onClick={() => void fetchCoaching('explain')}>Explain my results</button>
            <button type="button" className="p3-btn" onClick={() => void fetchCoaching('practice')}>Check practice options</button>
          </fieldset>
          {chatSessionId && <p className="p4-note">Choosing another coaching option clears this conversation.</p>}
        </>}
        {token && recovery === 'idle' && <AdaptivePracticePanel movement={movement} safetyIntake={safetyIntake} language={language} getToken={getToken} reference={trustedReference} contextId={sessionId} busy={loading||chatBusy||voiceBusy} safetyAvailable={!hold} onHold={()=>{setServerSafety('hold');setCoaching(null);stopVoice();chatRequest.current?.abort();setChatBusy(false);onTrustedHold?.();}} />}
        {localEvidence && <section className="p4-section"><h3>Captured evidence</h3><p>{localEvidence[language]}</p><p className="p4-note">A factual replay summary, separate from AI recommendations or safety authorization.</p></section>}
        <section className="p4-section p4-voice" aria-label="Audio controls">
          <div className="p4-section-head"><h3><Volume2 size={18} aria-hidden="true" /> Spoken guidance</h3>
            <button type="button" className="p3-btn" aria-label="Toggle coaching language" disabled={recovery !== 'idle'} onClick={() => { setChatSessionId(null); changeLanguage(language === 'en' ? 'es' : 'en'); }}>{language === 'en' ? 'Switch to Español' : 'Cambiar a English'}</button>
          </div>
          <label className="p3-check"><input id="p4-voice-opt-in" name="voiceGuidanceEnabled" type="checkbox" checked={voiceOptIn} disabled={recovery !== 'idle'} onChange={event => { setVoiceOptIn(event.target.checked); if (!event.target.checked) stopVoice(); else primeVoiceSynthesis(); }} /> Enable spoken guidance</label>
          <div className="p4-actions">
            <button type="button" className="p3-btn primary" disabled={!voiceOptIn || voiceBusy || loading || chatBusy || recovery !== 'idle'} onClick={() => { void handleSpeak(); }}><Volume2 size={16} aria-hidden="true" /> {voiceBusy ? 'Audio in progress…' : token ? 'Listen to account guidance' : 'Read captured evidence'}</button>
            {token && localEvidence && <button type="button" className="p3-btn" disabled={!voiceOptIn || voiceBusy || loading || chatBusy || recovery !== 'idle'} onClick={readLocalEvidence}>Read captured evidence</button>}
            {playback !== 'idle' && <button type="button" className="p3-btn" onClick={togglePlayback}>
              {playback === 'paused' ? 'Resume audio' : 'Pause audio'}
            </button>}
            <button type="button" className="p3-btn" disabled={!voiceBusy} onClick={stopVoice}><Square size={14} aria-hidden="true" /> Stop audio</button>
          </div>
          <p className="p4-note">Your browser reads the replay summary aloud. {token && 'Account guidance uses server audio.'}</p>
          {voiceSource && <p className="p4-note" role="status"><strong>{voiceSource}</strong></p>}
          {voiceText && <p className="p4-note">{voiceText}</p>}
        </section>
        {token && <div className="sm-dash sm-dash--embedded p4-live-surface">
          <AssistantChatPanel transcript={transcript} conversationId={chatSessionId}
            sending={chatBusy || loading} recoveryLocked={recovery==='required'||recovery==='checking'} disabledForHold={hold} onSendPrompt={question => void handleAskCoach(question)} />
        </div>}
      </div>
    </section>
  );
}
