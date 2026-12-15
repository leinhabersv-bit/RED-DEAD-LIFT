import { useCoachLanguage } from '../voice/useCoachLanguage.ts';
import { MovementGuide } from './MovementGuide.tsx';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Download, FileText, Film, Pause, Play, Square, Video, Volume2, VolumeX } from 'lucide-react';
import { CoachingPanel } from '../coaching/CoachingPanel.tsx';
import { ProgressPanel } from '../dashboard/ProgressPanel.tsx';
import { clearQueuedSpeech, primeVoiceSynthesis, speakBrowserText, stopBrowserSpeech } from '../voice/voicePlayer.ts';
import type { TokenProvider } from './p3Api.ts';
import {
  buildGuidedReplayMoments,
  canOfferReviewGuidance,
  captureQualityPercent,
  MOVEMENTS_META,
  nearestFrameIndex,
  type GuidedReplayMoment,
} from './p3Logic.ts';
import type { CompletedAssessment } from './p3Types.ts';
import { ReferenceFormCoach } from './ReferenceFormCoach.tsx';
import type { LocalBaseline } from './localComparison.ts';
import { TrustedAssessmentPanel } from './TrustedAssessmentPanel.tsx';
import type { TrustedReceipt } from './trustedAssessment.ts';
import { reviewNextStep } from './formReview.ts';
import { captureEvidenceDigest, spanishReview, printableCaptureEvidence, spokenCaptureEvidence } from './captureEvidenceDigest.ts';

const SKELETON_LINKS: Array<[number, number]> = [
  [11, 12],
  [11, 13],
  [13, 15],
  [12, 14],
  [14, 16],
  [11, 23],
  [12, 24],
  [23, 24],
  [23, 25],
  [25, 27],
  [27, 31],
  [24, 26],
  [26, 28],
  [28, 32],
  [0, 11],
  [0, 12],
];

interface EvidenceReportProps {
  assessmentId: string;
  sessionId: string;
  result: CompletedAssessment;
  safetyIntake?: Record<string, unknown>;
  getToken?: TokenProvider;
  baseline: LocalBaseline | null;
  onKeepBaseline: (value: LocalBaseline) => void;
  onClearBaseline: () => void;
  onReviewStop: (kind: 'reported' | 'uncertain') => void;
  onReassess: () => void;
  onChangeMovement: () => void;
}

export function EvidenceReport({
  assessmentId,
  sessionId,
  result,
  safetyIntake,
  getToken,
  onClearBaseline,
  onReviewStop,
  onReassess,
  onChangeMovement,
}: EvidenceReportProps) {
  const [index, setIndex] = useState(0);
  const [postCaptureReviewed, setPostCaptureReviewed] = useState(false);
  const [trustedReceiptState, setTrustedReceiptState] = useState<{
    receipt: TrustedReceipt;
    token: string;
  } | null>(null);
  const trustedReceipt =
    trustedReceiptState?.token === getToken?.() ? trustedReceiptState?.receipt ?? null : null;
  const [trustedHold, setTrustedHold] = useState(false);
  const [holdMessage, setHoldMessage] = useState('');
  const guidanceAllowed = canOfferReviewGuidance(postCaptureReviewed, trustedHold);
  const holdGuidance = useCallback(
    (message?: string) => {
      stopBrowserSpeech();
      setTrustedHold(true);
      onClearBaseline();
      if (message) setHoldMessage(message);
    },
    [onClearBaseline],
  );
  const approvedReference =
    trustedReceipt?.status === 'measured' && !trustedReceipt.hold && !trustedHold
      ? result.trustedReference
      : null;

  const [speechRate, setSpeechRate] = useState(0.94);
  const [showExample, setShowExample] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [replaySpeed, setReplaySpeed] = useState<0.25 | 0.5 | 1>(0.5);
  const [showVideoLayer, setShowVideoLayer] = useState(Boolean(result.localVideoUrl));
  const [guidedVoice, setGuidedVoice] = useState(result.coachVoiceEnabled ?? true);
  const [voiceMessage, setVoiceMessage] = useState('');
  const [speakingSummary, setSpeakingSummary] = useState(false);
  const [narratingReplay, setNarratingReplay] = useState(false);
  const [reportUrl, setReportUrl] = useState<string | null>(null);
  const replayVideoRef = useRef<HTMLVideoElement | null>(null);
  const narratedMoments = useRef(new Set<string>());

  const { frames, movement, view, measurements } = result;
  const frame = frames[index];
  const quality = captureQualityPercent(
    result.captureQuality.observed,
    result.captureQuality.accepted,
  );
  const movementName = MOVEMENTS_META.find((m) => m.id === movement)?.title ?? movement;
  const digest = useMemo(() => captureEvidenceDigest(result), [result]);
  const language = useCoachLanguage();
  const es = language === 'es';
  const summary = spanishReview(digest);
  const report = useMemo(() => printableCaptureEvidence(digest, language), [digest, language]);
  useEffect(() => {
    const url = URL.createObjectURL(new Blob([report], { type: 'text/html;charset=utf-8' }));
    let current = true;
    queueMicrotask(() => { if (current) setReportUrl(url); });
    return () => {
      current = false;
      URL.revokeObjectURL(url);
    };
  }, [report]);

  const readout = useMemo(
    () => ({
      en: spokenCaptureEvidence(digest, 'en'),
      es: spokenCaptureEvidence(digest, 'es'),
    }),
    [digest],
  );
  const guidedMoments = useMemo(
    () => buildGuidedReplayMoments(movement, view, measurements).map(moment => {
      if (!es) return moment;
      const narration = moment.phase === 'SETUP' ? 'Esta es la posición inicial antes de bajar.'
        : moment.phase === 'STAND' ? 'Volviste a ponerte de pie y se registró la repetición.'
        : moment.phase === 'NOTE' ? summary.detail + ' ' + summary.next
        : moment.id === 'squat-deepest' ? summary.detail
        : moment.severity === 'caution' ? 'La bajada fue breve. Revisa el ritmo y prueba a bajar más despacio sin forzar.'
        : 'Observa la flexión de la rodilla en este momento. ' + summary.next;
      return { ...moment, narration };
    }),
    [measurements, movement, view, es, summary.detail, summary.next],
  );

  const minKneeNumeric = useMemo(() => {
    const valid = frames
      .map((f) => f.angle)
      .filter((a): a is number => typeof a === 'number');
    return valid.length ? Math.round(Math.min(...valid)) : null;
  }, [frames]);

  const activeMoment = useMemo<GuidedReplayMoment | null>(() => {
    if (!guidedMoments.length) return null;
    if (!frame) return guidedMoments[0];
    let best = guidedMoments[0];
    let bestDist = Math.abs(best.timestamp_ms - frame.timestamp_ms);
    for (const m of guidedMoments) {
      const dist = Math.abs(m.timestamp_ms - frame.timestamp_ms);
      if (dist < bestDist) {
        best = m;
        bestDist = dist;
      }
    }
    return best;
  }, [frame, guidedMoments]);

  const keyMomentTime = useMemo(() => {
    return digest.review.time ?? guidedMoments[0]?.timestamp_ms;
  }, [digest.review.time, guidedMoments]);

  // Clean up speech synthesis on session change or unmount
  useEffect(() => {
    narratedMoments.current.clear();
    const onHide = () => { if (document.hidden) stopBrowserSpeech(); };
    document.addEventListener('visibilitychange', onHide);
    return () => {
      document.removeEventListener('visibilitychange', onHide);
      stopBrowserSpeech();
    };
  }, [sessionId]);

  // Sync local recorded video playback position with current replay frame
  useEffect(() => {
    const video = replayVideoRef.current;
    if (!video || !frame || !showVideoLayer) return;
    const targetSec = Math.max(0, frame.timestamp_ms / 1000);
    if (Number.isFinite(video.duration) && targetSec <= video.duration) {
      if (Math.abs(video.currentTime - targetSec) > 0.14) {
        try {
          video.currentTime = targetSec;
        } catch {
          // Ignore seek errors before metadata loads.
        }
      }
    }
  }, [frame, showVideoLayer]);

  useEffect(() => {
    const video = replayVideoRef.current;
    if (!video) return;
    video.playbackRate = replaySpeed;
    if (playing && !narratingReplay && !speakingSummary && showVideoLayer) {
      video.play().catch(() => {});
    } else {
      video.pause();
    }
  }, [playing, narratingReplay, speakingSummary, replaySpeed, showVideoLayer]);

  // Hold the video on the measured frame while Mandy explains it.
  useEffect(() => {
    if (!playing || narratingReplay || speakingSummary || frames.length < 2) return;
    if (guidedVoice && guidanceAllowed) {
      const moment = guidedMoments.find(item =>
        !narratedMoments.current.has(item.id) &&
        item.timestamp_ms <= frames[index].timestamp_ms &&
        (index === 0 || item.timestamp_ms >= frames[index - 1].timestamp_ms));
      if (moment) {
        const timer = window.setTimeout(() => {
          narratedMoments.current.add(moment.id);
          setNarratingReplay(true);
          const done = () => setNarratingReplay(false);
          if (!speakBrowserText(moment.narration, { lang: language,
            preferLocalOnly: true, rate: speechRate, onEnd: done, onError: done, onCancel: done,
          })) done();
        }, 0);
        return () => window.clearTimeout(timer);
      }
    }
    if (index >= frames.length - 1) {
      const timer = window.setTimeout(() => setPlaying(false), 0);
      return () => window.clearTimeout(timer);
    }
    const frameInterval = frames[index + 1].timestamp_ms - frames[index].timestamp_ms;
    const timer = window.setTimeout(() => {
      setIndex(index + 1);
    }, Math.max(60, Math.round(frameInterval / replaySpeed)));
    return () => window.clearTimeout(timer);
  }, [playing, narratingReplay, speakingSummary, index, frames, replaySpeed, guidedVoice, guidedMoments, guidanceAllowed, speechRate, language]);

  function jumpToTimestamp(ms: number) {
    setShowExample(false);
    setPlaying(false);
    const next = nearestFrameIndex(frames, ms);
    if (next !== null) setIndex(next);
    requestAnimationFrame(() => document.getElementById('p3-replay-evidence')?.scrollIntoView({ block: 'nearest' }));
  }

  function inspectGuidedMoment(moment: GuidedReplayMoment) {
    jumpToTimestamp(moment.timestamp_ms);
    if (guidedVoice && guidanceAllowed) {
      narratedMoments.current.add(moment.id);
      primeVoiceSynthesis();
      speakBrowserText(moment.narration, { lang: language, preferLocalOnly: true, rate: speechRate });
    }
  }

  const nextStep = reviewNextStep(movement);
  const paceNote = digest.reps ? guidedMoments.find(moment =>
    moment.phase === 'BOTTOM' && moment.severity === 'caution') : undefined;
  const reviewTitle = es ? summary.title : digest.review.title;
  const observations = digest.measured.observations;
  const tips = observations.length ? observations.slice(0, 3).map(item => item.detail[language] + ' ' + item.action[language])
    : [es ? summary.detail : digest.review.detail, paceNote?.narration ?? (es ? summary.next : nextStep)];

  function toggleSummaryAudio() {
    if (!guidanceAllowed) return;
    if (speakingSummary) {
      stopBrowserSpeech();
      setSpeakingSummary(false);
      return;
    }
    primeVoiceSynthesis();
    setVoiceMessage('');
    const spoken = `${reviewTitle}. ${tips.join(' ')} ${digest.measured.limitations[language]}`;
    setSpeakingSummary(true);
    const started = speakBrowserText(spoken, {
      lang: language,
      rate: speechRate,
      preferLocalOnly: true,
      onEnd: () => setSpeakingSummary(false),
      onError: () => {
        setSpeakingSummary(false);
        setVoiceMessage('Device voice is unavailable. You can read Mandy’s review above.');
      },
      onCancel: () => setSpeakingSummary(false),
    });
    if (!started) {
      setSpeakingSummary(false);
      setVoiceMessage('Device voice is unavailable. You can read Mandy’s review above.');
    }
  }

  return (
    <section className="p3-screen p3-evidence p3-workbench" aria-label="Mandy slow-motion movement review">
      <section className="result-first" aria-label="Mandy quick summary">
        <span className="p3-cap p3-gold">Mandy&apos;s Review · {movementName}</span>
        <h1 lang={language}>{reviewTitle}</h1>
        {!guidanceAllowed && <p role="status">{trustedHold ? 'Coaching is paused. Start a fresh safety check.' : 'Check in below to open your report and coaching.'}</p>}
        {guidanceAllowed && observations.length === 0 && <ul className="result-advice-list" lang={language} aria-label={es ? "Resumen" : "Plain-English takeaways"}>
          {tips.map((tip, idx) => (
            <li key={idx}>{tip}</li>
          ))}
        </ul>}
        {guidanceAllowed && <section lang={language} aria-label={es ? 'Observaciones medidas' : 'Measured observations'}>
          <h2>{es ? 'Lo que muestra tu grabación' : 'What your recording shows'}</h2>
          {observations.length ? <ol className="result-advice-list">
            {observations.map(item => <li key={item.id}>
              <strong>{item.title[language]}</strong><p>{item.detail[language]}</p><p>{item.action[language]}</p>
              {item.timestampMs !== undefined && nearestFrameIndex(frames,item.timestampMs) !== null && <button type="button" className="p3-btn" onClick={() => jumpToTimestamp(item.timestampMs!)}>
                <Film size={15} aria-hidden="true" /> {es?'Ver momento':'Review this moment'} · {(item.timestampMs/1000).toFixed(2)}s
              </button>}
            </li>)}
          </ol> : <p>{es ? 'No hay observaciones fiables adicionales.' : 'No additional reliable observations are available.'}</p>}
          <p className="p4-note"><strong>{es?'Límites:':'What we cannot assess:'}</strong> {digest.measured.limitations[language]}</p>
        </section>}
        {guidanceAllowed && <div className="result-first-actions">
          <button type="button" className="p3-btn primary" onClick={toggleSummaryAudio} disabled={!guidanceAllowed}>
            {speakingSummary ? <Square size={15} aria-hidden="true" /> : <Volume2 size={15} aria-hidden="true" />}
            {es ? (speakingSummary ? 'Detener audio' : 'Escuchar el resumen') : speakingSummary ? 'Stop Mandy' : 'Hear Mandy’s review'}
          </button>
          {keyMomentTime !== undefined && (
            <button type="button" className="p3-btn" onClick={() => jumpToTimestamp(keyMomentTime)}>
              <Film size={16} aria-hidden="true" /> {movement === 'jump' ? 'Highest hip position' : 'Review key frame'} · {(keyMomentTime / 1000).toFixed(1)}s
            </button>
          )}
        </div>}
        {guidanceAllowed && <label className="mandy-speed">Mandy’s pace
          <select value={speechRate} onChange={event => setSpeechRate(Number(event.target.value))}>
            <option value={0.8}>Relaxed</option>
            <option value={0.94}>Natural</option>
            <option value={1.08}>Brisk</option>
          </select>
        </label>}
        {voiceMessage && <p role="status">{voiceMessage}</p>}
        {guidanceAllowed && reportUrl && (
          <div className="result-first-actions" aria-label="Assessment report">
            <a className="p3-btn primary" href={reportUrl} target="_blank" rel="noopener noreferrer">
              <FileText size={16} aria-hidden="true" /> {es ? "Abrir informe" : "Open assessment report"}
            </a>
            <a className="p3-btn" href={reportUrl} download={`red-dead-lift-${movement}-report.html`}>
              <Download size={16} aria-hidden="true" /> {es ? "Descargar informe" : "Download printable report"}
            </a>
          </div>
        )}
      </section>

      <section className="p3-panel p3-paper p3-post-capture" id="p3-post-capture" aria-label="Post-capture check-in">
        <div>
          <span className="p4-chat-kicker">Quick check-in</span>
          <h2>How do you feel after that set?</h2>
          <p className="p4-note">
            Let us know you feel good before trying another set. <strong>Stop and seek urgent medical care</strong> for chest pain, fainting, severe trouble breathing, numbness, or inability to bear weight.
          </p>
        </div>
        <div className="review-choices">
          {postCaptureReviewed ? (
            <p role="status">Great — no new discomfort reported. Not a medical diagnosis.</p>
          ) : (
            <button type="button" className="p3-btn primary" onClick={() => {
              setPostCaptureReviewed(true);
              requestAnimationFrame(() => document.querySelector('.result-first')?.scrollIntoView({block:'start'}));
            }}>
              I feel good — no new discomfort
            </button>
          )}
          <button type="button" className="p3-btn stop" onClick={() => onReviewStop('reported')}>
            Stop — I feel discomfort
          </button>
          <button type="button" className="p3-btn" onClick={() => onReviewStop('uncertain')}>
            Not sure, pause for now
          </button>
        </div>
      </section>

      {guidanceAllowed && <div className="review-switch" role="group" aria-label="Movement view">
        <button type="button" aria-pressed={!showExample} onClick={() => setShowExample(false)}>My replay</button>
        <button type="button" aria-pressed={showExample} onClick={() => {
          setPlaying(false);
          setShowExample(true);
        }}>Form guide</button>
      </div>}
      {guidanceAllowed && showExample ? (
        movement === 'squat' ? <ReferenceFormCoach result={result} minObservedKnee={minKneeNumeric} />
          : <MovementGuide movement={movement} />
      ) : (
      <div className="p3-viewport p3-paper" id="p3-replay-evidence">
        <div className="p3-viewport-head">
          <h2 className="p3-view-title">
            <Film size={18} aria-hidden="true" /> Your slow-motion replay
          </h2>
          <div className="p3-view-meta">
            <button
              type="button"
              className={`p3-voice-toggle ${guidedVoice && guidanceAllowed ? 'on' : 'off'}`}
              aria-pressed={guidedVoice && guidanceAllowed}
              disabled={!guidanceAllowed}
              onClick={() => {
                const next = !guidedVoice;
                setGuidedVoice(next);
                if (next) primeVoiceSynthesis();
                else stopBrowserSpeech();
              }}
            >
              {guidedVoice && guidanceAllowed ? <Volume2 size={14} aria-hidden="true" /> : <VolumeX size={14} aria-hidden="true" />}
              <span>{!guidanceAllowed ? 'Mandy Voice Paused' : guidedVoice ? 'Mandy Voice On' : 'Mandy Voice Off'}</span>
            </button>
            {result.localVideoUrl && (
              <button
                type="button"
                className="p3-btn"
                style={{ minHeight: 34, padding: '4px 10px', fontSize: 11 }}
                aria-pressed={showVideoLayer}
                onClick={() => setShowVideoLayer((v) => !v)}
              >
                <Video size={14} aria-hidden="true" /> {showVideoLayer ? 'Video + Skeleton' : 'Skeleton Only'}
              </button>
            )}
            <span className="p3-pill">
              {replaySpeed === 1 ? '1× NORMAL' : `${replaySpeed}× SLOW-MO`}
            </span>
          </div>
        </div>

        <div className="p3-stage p3-replay-stage">
          {result.localVideoUrl && showVideoLayer && (
            <video
              ref={replayVideoRef}
              src={result.localVideoUrl}
              muted
              playsInline
              className="p3-replay-video"
              aria-label="Your recorded movement video"
            />
          )}
          {frame && (
            <svg
              className={result.localVideoUrl && showVideoLayer ? 'p3-replay-svg-overlay' : undefined}
              viewBox={`0 0 400 ${Math.round(400 / frame.aspect)}`}
              aria-label="Movement skeleton replay"
            >
              {(!result.localVideoUrl || !showVideoLayer) && (
                <g stroke="#5A4535" opacity="0.22">
                  {Array.from({ length: 9 }, (_, i) => (
                    <line
                      key={`v-${i}`}
                      x1={i * 50}
                      y1={0}
                      x2={i * 50}
                      y2={Math.round(400 / frame.aspect)}
                    />
                  ))}
                </g>
              )}
              {SKELETON_LINKS.map(([a, b]) => {
                const pa = frame.landmarks[a];
                const pb = frame.landmarks[b];
                if (!pa || !pb || pa.visibility < 0.6 || pb.visibility < 0.6) return null;
                const h = 400 / frame.aspect;
                return (
                  <line
                    key={`${a}-${b}`}
                    x1={pa.x * 400}
                    y1={pa.y * h}
                    x2={pb.x * 400}
                    y2={pb.y * h}
                    stroke="#FFB900"
                    strokeWidth="3.2"
                    strokeLinecap="round"
                  />
                );
              })}
              {frame.landmarks.map((pt, i) =>
                pt.visibility >= 0.6 ? (
                  <circle
                    key={i}
                    cx={pt.x * 400}
                    cy={pt.y * (400 / frame.aspect)}
                    r={i === 0 ? 7 : i === 25 || i === 26 ? 5.5 : 3.5}
                    fill={i === 25 || i === 26 ? '#D40810' : '#F4EDE0'}
                    stroke="#0D0B0A"
                    strokeWidth="1.3"
                  />
                ) : null,
              )}
            </svg>
          )}
          <span className="p3-hud-tl">
            {frame
              ? `${(frame.timestamp_ms / 1000).toFixed(1)}s${frame.angle !== null ? ` · Knee ${Math.round(frame.angle)}°` : ''}`
              : '0.0s'}
          </span>
          <span className="p3-hud-br">
            {result.localVideoUrl && showVideoLayer ? 'PRIVATE · STAYS ON YOUR DEVICE' : 'SKELETON VIEW'}
          </span>
        </div>

        {guidanceAllowed && activeMoment && (
          <div className="p3-coach-banner p3-replay-callout" data-severity={activeMoment.severity} role="status" aria-live="polite">
            <div className="p3-coach-banner-head">
              <span className="p3-cap p3-gold">Mandy&apos;s note · {activeMoment.label}</span>
              {activeMoment.angle !== null && (
                <span className="p3-mono p3-coach-badge">Knee {activeMoment.angle}°</span>
              )}
            </div>
            <strong>{activeMoment.headline}</strong>
            <span>{activeMoment.narration}</span>
            {guidedMoments.length > 0 && (
              <div className="p3-moment-pills" role="group" aria-label="Jump to coached moments">
                {guidedMoments.map((m) => (
                  <button
                    key={m.id}
                    type="button"
                    className={`p3-moment-pill ${activeMoment.id === m.id ? 'active' : ''}`}
                    onClick={() => inspectGuidedMoment(m)}
                  >
                    {m.label}
                  </button>
                ))}
              </div>
            )}
          </div>
        )}

        <div className="p3-viewport-foot p3-replay-controls">
          <label className="p3-replay-scrubber">
            <span className="p3-scrubber-label">
              <span>Timeline</span>
              <span>{frame ? `${(frame.timestamp_ms / 1000).toFixed(1)}s` : '0.0s'}</span>
            </span>
            <input
              id="p3-replay-scrubber"
              name="replayFrame"
              type="range"
              min={0}
              max={Math.max(0, frames.length - 1)}
              value={index}
              disabled={frames.length < 2}
              aria-label="Scrub replay timeline"
              onChange={(e) => {
                setPlaying(false);
                setIndex(Number(e.target.value));
              }}
            />
          </label>
          <button
            type="button"
            className="p3-btn primary"
            disabled={frames.length < 2}
            onClick={() => {
              if (playing) {
                setPlaying(false);
                clearQueuedSpeech();
                return;
              }
              if (guidedVoice) primeVoiceSynthesis();
              if (index >= frames.length - 1) {
                setIndex(0);
                narratedMoments.current.clear();
              }
              setPlaying(true);
            }}
          >
            {playing ? <Pause size={15} aria-hidden="true" /> : <Play size={15} aria-hidden="true" />}
            {playing ? 'Pause' : `Play ${replaySpeed === 1 ? '1×' : `${replaySpeed}× Slow-Mo`}`}
          </button>
          <div className="p3-speed-group" role="group" aria-label="Replay speed">
            {([0.25, 0.5, 1] as const).map((speed) => (
              <button
                key={speed}
                type="button"
                className={`p3-btn ${replaySpeed === speed ? 'primary' : ''}`}
                aria-pressed={replaySpeed === speed}
                onClick={() => setReplaySpeed(speed)}
              >
                {speed}×
              </button>
            ))}
          </div>
        </div>
      </div>

      )}
      {guidanceAllowed && <div className="result-first-actions session-next">
          <button type="button" className="p3-btn" onClick={onReassess} disabled={!guidanceAllowed}>
            Try another set
          </button>
          <button type="button" className="p3-btn" onClick={onChangeMovement} disabled={!guidanceAllowed}>
            Switch exercise
          </button>
      </div>}
      {result.trustedReference && (
        <TrustedAssessmentPanel
          reference={result.trustedReference}
          movement={movement}
          reviewed={postCaptureReviewed}
          getToken={getToken}
          onReceipt={(receipt) => {
            const token = getToken?.();
            if (token) setTrustedReceiptState({ receipt, token });
          }}
          held={trustedHold}
          onHold={holdGuidance}
        />
      )}

      {(postCaptureReviewed || trustedHold) && (
        <>
          {trustedHold ? (
            <section className="p3-panel p3-paper">
              <p className="p3-callout danger" role="alert">
                {holdMessage || 'Coaching is paused based on your safety check.'}
              </p>
              <button type="button" className="p3-btn" onClick={onReassess}>
                Start fresh check
              </button>
            </section>
          ) : (
            <div className={getToken?.() ? 'p4-review-grid' : 'p4-review-grid guest'}>
              <CoachingPanel
                assessmentId={assessmentId}
                sessionId={sessionId}
                movement={movement}
                safetyIntake={safetyIntake}
                findings={result.findings}
                reps={digest.reps ?? undefined}
                qualityPct={quality}
                localEvidence={readout}
                trustedReference={approvedReference}
                onTrustedHold={holdGuidance}
                getToken={getToken}
              />
              {getToken?.() && (
                <ProgressPanel
                  key={trustedReceipt?.reportId ?? sessionId}
                  assessmentId={assessmentId}
                  sessionId={sessionId}
                  movement={movement}
                  reps={digest.reps ?? undefined}
                  qualityPct={quality}
                  getToken={getToken}
                  onSafetyHold={holdGuidance}
                />
              )}
            </div>
          )}
        </>
      )}
    </section>
  );
}
