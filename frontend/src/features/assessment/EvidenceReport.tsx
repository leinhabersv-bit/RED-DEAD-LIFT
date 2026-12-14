import { FrameInspector } from './FrameInspector.tsx';
import { PhaseReplay } from './PhaseReplay.tsx';
import { summarizeMotion } from './motionMeasurements.ts';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Download, Film, Pause, Play, Square, Video, Volume2, VolumeX } from 'lucide-react';
import { CoachingPanel } from '../coaching/CoachingPanel.tsx';
import { ProgressPanel } from '../dashboard/ProgressPanel.tsx';
import { primeVoiceSynthesis, speakBrowserText, stopBrowserSpeech } from '../voice/voicePlayer.ts';
import {
  reviewCapturedReplay,
  type TokenProvider,
} from './p3Api.ts';
import type { ReplayReview } from '../../types/contracts.ts';
import {
  buildGuidedReplayMoments,
  captureQualityPercent,
  MOVEMENTS_META,
  nearestFrameIndex,
  type GuidedReplayMoment,
} from './p3Logic.ts';
import type { CompletedAssessment } from './p3Types.ts';
import { ReferenceFormCoach } from './ReferenceFormCoach.tsx';
import { RepetitionEvidence } from './RepetitionEvidence.tsx';
import { LocalGhostComparison } from '../coaching/components/LocalGhostComparison.tsx';
import type { LocalBaseline } from './localComparison.ts';
import { MetricEvidenceExplorer } from './MetricEvidenceExplorer.tsx';
import { TrustedAssessmentPanel } from './TrustedAssessmentPanel.tsx';
import type { TrustedReceipt } from './trustedAssessment.ts';
import { captureEvidenceDigest, printableCaptureEvidence, spokenCaptureEvidence } from './captureEvidenceDigest.ts';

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
  onReviewStop: (kind:'reported'|'uncertain')=>void;
  onReassess: () => void;
  onChangeMovement: () => void;
}

export function EvidenceReport({
  assessmentId,
  sessionId,
  result,
  safetyIntake,
  getToken,
  baseline,
  onKeepBaseline,
  onClearBaseline,
  onReviewStop,
  onReassess,
  onChangeMovement,
}: EvidenceReportProps) {
  const [index, setIndex] = useState(0);
  const [postCaptureReviewed,setPostCaptureReviewed]=useState(false);
  const [trustedReceiptState,setTrustedReceiptState]=useState<{receipt:TrustedReceipt;token:string}|null>(null);
  const trustedReceipt=trustedReceiptState?.token===getToken?.()?trustedReceiptState?.receipt??null:null;
  const [trustedHold,setTrustedHold]=useState(false);
  const [holdMessage,setHoldMessage]=useState('');
  const holdGuidance = useCallback((message?:string) => {
    setTrustedHold(true);
    onClearBaseline();
    if(message)setHoldMessage(message);
  }, [onClearBaseline]);
  const approvedReference=trustedReceipt?.status==='measured'&&!trustedReceipt.hold&&!trustedHold?result.trustedReference:null;
  const [playing, setPlaying] = useState(false);
  const [replaySpeed, setReplaySpeed] = useState<0.25 | 0.5 | 1>(0.5);
  const [showVideoLayer, setShowVideoLayer] = useState(Boolean(result.localVideoUrl));
  const [guidedVoice, setGuidedVoice] = useState(true);
  const [speakingSummary, setSpeakingSummary] = useState(false);
  const [replayNotice, setReplayNotice] = useState('');
  const [handoffNotice, setHandoffNotice] = useState('');
  const [replayReview, setReplayReview] = useState<ReplayReview | null>(null);
  const replayVideoRef = useRef<HTMLVideoElement | null>(null);
  const lastNarratedMomentRef = useRef<string | null>(null);
  const quality = captureQualityPercent(result.captureQuality.observed, result.captureQuality.accepted);

  const validAngles = useMemo(
    () => result.frames.map((f) => f.angle).filter((a): a is number => typeof a === 'number' && Number.isFinite(a)),
    [result.frames],
  );
  const minKneeNumeric = validAngles.length ? Math.min(...validAngles) : null;

  useEffect(() => {
    const controller = new AbortController();
    void reviewCapturedReplay(result.measurements.samples, controller.signal).then((review) => {
      if (!controller.signal.aborted && review) setReplayReview(review);
    });
    return () => controller.abort();
  }, [result.measurements.samples]);


  const { frames, movement, view, measurements } = result;
  const guidedMoments = useMemo(
    () => buildGuidedReplayMoments(movement, view, measurements),
    [movement, view, measurements],
  );
  const digest = useMemo(() => captureEvidenceDigest(result), [result]);
  const { review } = digest;
  const readout = useMemo(() => ({ en: spokenCaptureEvidence(digest,'en'), es: spokenCaptureEvidence(digest,'es') }),[digest]);
  const ranges = useMemo(() => summarizeMotion(measurements.samples), [measurements]);
  const motion = movement === 'running' || movement === 'jump' || (movement === 'lunge' && view === 'front') ? ranges : null;
  const frame = frames[Math.min(index, Math.max(0, frames.length - 1))];

  const activeMoment: GuidedReplayMoment | null = useMemo(() => {
    if (!guidedMoments.length || !frame) return guidedMoments[0] ?? null;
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
  }, [guidedMoments, frame]);

  // Sync local recorded video element position & playback speed with frame scrubber.
  useEffect(() => {
    const vid = replayVideoRef.current;
    if (!vid || !result.localVideoUrl || !showVideoLayer) return;
    vid.playbackRate = replaySpeed;
    if (playing) {
      if (vid.paused) void vid.play().catch(() => {});
    } else {
      if (!vid.paused) vid.pause();
      if (frame) {
        const targetSec = frame.timestamp_ms / 1000;
        if (Math.abs(vid.currentTime - targetSec) > 0.09) {
          try {
            vid.currentTime = targetSec;
          } catch {
            // Ignore seek before metadata loaded.
          }
        }
      }
    }
  }, [playing, replaySpeed, frame, result.localVideoUrl, showVideoLayer]);

  useEffect(() => {
    primeVoiceSynthesis();
    const onHide = () => {
      if (document.hidden) {
        setPlaying(false);
        stopBrowserSpeech();
        setSpeakingSummary(false);
      }
    };
    document.addEventListener('visibilitychange', onHide);
    return () => {
      document.removeEventListener('visibilitychange', onHide);
      stopBrowserSpeech();
    };
  }, []);

  useEffect(() => {
    if (!playing) return;
    const current = frames[index];
    const next = frames[index + 1];
    if (!current || !next) return;
    const scaledDelay = Math.max(24, Math.round((next.timestamp_ms - current.timestamp_ms) / replaySpeed));
    const timer = window.setTimeout(() => {
      const nextIdx = index + 1;
      setIndex(nextIdx);
      const nextFrame = frames[nextIdx];
      if (guidedVoice && nextFrame) {
        const hit = guidedMoments.find(
          (m) =>
            m.id !== lastNarratedMomentRef.current &&
            Math.abs(m.timestamp_ms - nextFrame.timestamp_ms) <= 130,
        );
        if (hit) {
          lastNarratedMomentRef.current = hit.id;
          speakBrowserText(hit.narration, { lang: 'en', rate: 0.94, interrupt: false });
        }
      }
      if (nextIdx === frames.length - 1) setPlaying(false);
    }, scaledDelay);
    return () => window.clearTimeout(timer);
  }, [playing, frames, index, replaySpeed, guidedVoice, guidedMoments]);

  function inspectGuidedMoment(moment: GuidedReplayMoment) {
    const best = nearestFrameIndex(frames, moment.timestamp_ms, 450);
    setPlaying(false);
    if (best !== null) setIndex(best);
    lastNarratedMomentRef.current = moment.id;
    const replay = document.querySelector<HTMLDetailsElement>('#review-replay');
    if (replay) replay.open = true;
    if (guidedVoice) {
      primeVoiceSynthesis();
      speakBrowserText(moment.narration, { lang: 'en', rate: 0.94, interrupt: true });
    }
  }

  const movementName = MOVEMENTS_META.find(m => m.id === movement)?.title;

  const minKnee = minKneeNumeric !== null ? `${minKneeNumeric}°` : '—';

  const chartStep = Math.max(1, Math.ceil(frames.length / 64));
  const chartBars = useMemo(() => frames.map((f, i) => ({ f, i })).filter(({ i }) => i % chartStep === 0), [frames, chartStep]);

  function jumpToTimestamp(ts: number) {
    if (!frames.length) return;
    const best = nearestFrameIndex(frames, ts, 0);
    setPlaying(false);
    if (best === null) { setReplayNotice('Evidence for this timestamp is no longer retained.'); return; }
    setReplayNotice('');
    setIndex(best);
    const replay = document.querySelector<HTMLDetailsElement>('#review-replay');
    if (replay) replay.open = true;
    document.getElementById('p3-replay-evidence')?.scrollIntoView({ behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth', block: 'start' });
  }

  function downloadReadableReport() {
    const url = URL.createObjectURL(new Blob([printableCaptureEvidence(digest)], {type:'text/html;charset=utf-8'}));
    const link = document.createElement('a');
    link.href = url; link.download = `red-dead-lift-${movement}-evidence.html`;
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 3000);
  }

  function handleExport() {
    const payload = {
      schema_version: 1,
      data_mode: 'real',
      product: 'RED DEAD Lift',
      assessment_id: assessmentId,
      session_id: sessionId,
      mode: 'local_replay',
      account_saved: false,
      movement: result.movement,
      view: result.view,
      repetitions: digest.reps,
      findings: result.findings,
      frames: result.frames,
      backend_analysis: measurements,
      capture_quality: result.captureQuality,
      ...(motion && { projected_measurements: motion }),
      disclaimer: 'Experimental preventive screening record. Not medical diagnosis or clearance.',
    };
    const url = URL.createObjectURL(
      new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' }),
    );
    const a = document.createElement('a');
    a.href = url;
    a.download = `red-dead-lift-${result.movement}.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  const adviceNotes = useMemo(() => {
    const notes: string[] = [];
    if (movement === 'squat' && view === 'side') {
      if ((digest.reps ?? 0) > 0) {
        notes.push(
          `Observed ${digest.reps} full standing-descent-return cycle${digest.reps === 1 ? '' : 's'}${minKneeNumeric !== null ? ` with minimum projected knee angle ${minKneeNumeric}°` : ''}.`,
        );
        notes.push('Inspect the Setup, Bottom, and Stand markers below to compare posture and pacing across the repetition.');
      } else {
        notes.push('Pause upright for half a second before squatting, lower within a comfortable range, pause briefly at the bottom, and stand all the way back up.');
        if (minKneeNumeric !== null && minKneeNumeric > 105) {
          notes.push(`Deepest recorded knee angle was ${minKneeNumeric}° (side counter looks for 105° or less — never force depth if uncomfortable).`);
        }
      }
    } else if (movement === 'jump') {
      notes.push('Scrub from highest hip height through landing to inspect knee alignment and balance.');
    } else if (movement === 'running') {
      notes.push('Jump to the most bent stride frame to inspect knee tracking from the side.');
    } else {
      notes.push('Use the frame scrubber below to inspect stance alignment and movement control.');
    }
    if (quality !== null && quality < 80) {
      notes.push(`Tracking accepted ${quality}% of frames. Brighter front lighting and keeping head-to-feet inside the frame improves tracking.`);
    }
    return notes;
  }, [digest.reps, minKneeNumeric, movement, quality, view]);

  function toggleSummaryAudio() {
    if (speakingSummary) {
      stopBrowserSpeech();
      setSpeakingSummary(false);
      return;
    }
    primeVoiceSynthesis();
    const spoken = `${review.title}. ${review.detail} ${readout.en}`;
    setSpeakingSummary(true);
    const started = speakBrowserText(spoken, {
      lang: 'en',
      onEnd: () => setSpeakingSummary(false),
      onError: () => setSpeakingSummary(false),
    });
    if (!started) setSpeakingSummary(false);
  }

  return (
    <section className="p3-screen p3-evidence p3-workbench" aria-label="Assessment report and landmark replay">
      <section className="result-first" aria-label="Form review">
        <span className="p3-cap p3-gold">Your results · {movementName} · {view} view</span>
        <h1>{review.title}</h1>
        <div className="result-ranges">
          {digest.metrics.map(metric => (
            <div key={metric.key}>
              <span>{metric.en}</span>
              <strong>{+metric.minimum.toFixed(1)}–{+metric.maximum.toFixed(1)}{metric.unit === '°' ? '°' : '%'}</strong>
              {metric.unit !== '°' && <small>{metric.unit.slice(2)}</small>}
            </div>
          ))}
        </div>
        <p>{review.detail}</p>
        {adviceNotes.length > 0 && (
          <ul className="result-advice-list" aria-label="Movement notes and next steps">
            {adviceNotes.map((note, idx) => (
              <li key={idx}>{note}</li>
            ))}
          </ul>
        )}
        <div className="result-first-actions">
          <button
            type="button"
            className="p3-btn primary"
            onClick={toggleSummaryAudio}
          >
            {speakingSummary ? <Square size={15} aria-hidden="true" /> : <Volume2 size={15} aria-hidden="true" />}
            {speakingSummary ? 'Stop audio' : 'Read results & advice aloud'}
          </button>
          {review.time !== undefined && <button type="button" className="p3-btn" onClick={() => jumpToTimestamp(review.time!)}>
            <Film size={16} aria-hidden="true"/> {movement === 'jump' ? 'See highest hips' : 'See deepest bend'} · {(review.time/1000).toFixed(1)}s
          </button>}
        </div>
        <FrameInspector key={sessionId} result={result} digest={digest} jump={jumpToTimestamp} />
        {movement !== 'squat' && digest.metrics.length > 0 && (
          <details className="frame-links">
            <summary>Replay each measurement</summary>
            {digest.metrics.map(metric => {
              const range = ranges[metric.key];
              if (!range) return null;
              return <div key={metric.key}>
                <strong>{metric.en}</strong>
                {(['min','max'] as const).map(bound => {
                  const point = range[bound];
                  const label = bound === 'min' ? 'Low' : 'High';
                  return <button key={bound} type="button" className="p3-btn"
                    aria-label={metric.en + ' ' + label + ' at ' + point.timestamp_ms + ' milliseconds'}
                    onClick={() => jumpToTimestamp(point.timestamp_ms)}>
                    {label} · {(point.timestamp_ms / 1000).toFixed(2)}s
                  </button>;
                })}
              </div>;
            })}
          </details>
        )}
        {'cycles' in measurements && <PhaseReplay report={measurements} jump={jumpToTimestamp} />}
      </section>

      <section className="p3-panel p3-paper p3-post-capture" id="p3-post-capture" aria-label="Post-capture symptom check">
        <div>
          <span className="p4-chat-kicker">Safety check</span>
          <h2>Any new or worse symptoms?</h2>

          <p className="p4-note">Confirm how you feel to unlock Coaching, Spoken Guidance, and Repeat Assessment. <strong>Stop and seek urgent medical care</strong> for chest pain, fainting, severe trouble breathing, new numbness or weakness, or inability to bear weight.</p>
        </div>
        <div className="review-choices">
          {postCaptureReviewed
            ? <p role="status">No new symptoms reported. This is not medical clearance.</p>
            : <button type="button" className="p3-btn primary" onClick={() => setPostCaptureReviewed(true)}>No new or worsening symptoms</button>}
          <button type="button" className="p3-btn stop" onClick={() => onReviewStop('reported')}>Yes, stop and review safety</button>
          <button type="button" className="p3-btn" onClick={() => onReviewStop('uncertain')}>Not sure, pause screening</button>
          {getToken?.() && <small>Reporting symptoms requests a safety hold. Unsure pauses this session only.</small>}
        </div>
      </section>
      <details className="review-section" id="review-replay" open onToggle={event => { if (!event.currentTarget.open) setPlaying(false); }}>
        <summary>Slow-motion replay &amp; guided form breakdown</summary>
      <div className="p3-lab-layout">
        <div className="p3-viewport p3-paper" id="p3-replay-evidence">
          <div className="p3-viewport-head">
            <h2 className="p3-view-title"><Film size={18} aria-hidden="true" /> Slow-mo movement replay</h2>
            <div className="p3-view-meta">
              <button
                type="button"
                className={`p3-voice-toggle ${guidedVoice ? 'on' : 'off'}`}
                aria-pressed={guidedVoice}
                onClick={() => {
                  const next = !guidedVoice;
                  setGuidedVoice(next);
                  if (next) primeVoiceSynthesis();
                  else stopBrowserSpeech();
                }}
              >
                {guidedVoice ? <Volume2 size={14} aria-hidden="true" /> : <VolumeX size={14} aria-hidden="true" />}
                <span>{guidedVoice ? 'Coach Voice On' : 'Coach Voice Off'}</span>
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
                aria-label="On-device recorded movement video"
              />
            )}
            {frame && (
              <svg
                className={result.localVideoUrl && showVideoLayer ? 'p3-replay-svg-overlay' : undefined}
                viewBox={`0 0 400 ${Math.round(400 / frame.aspect)}`}
                aria-label="Recorded landmark replay"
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
              {frame ? `${(frame.timestamp_ms / 1000).toFixed(2)}s · ${frame.phase}${frame.angle !== null ? ` · KNEE ${Math.round(frame.angle)}°` : ''}` : '0.00s'}
            </span>
            <span className="p3-hud-br">
              {result.localVideoUrl && showVideoLayer ? 'ON-DEVICE VIDEO · NEVER UPLOADED' : 'LANDMARKS ONLY · NO RAW VIDEO'}
            </span>
          </div>

          {activeMoment && (
            <div className="p3-coach-banner p3-replay-callout" data-severity={activeMoment.severity} role="status" aria-live="polite">
              <div className="p3-coach-banner-head">
                <span className="p3-cap p3-gold">Slow-mo coach breakdown · {activeMoment.label}</span>
                {activeMoment.angle !== null && (
                  <span className="p3-mono p3-coach-badge">Measured knee {activeMoment.angle}°</span>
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
                <span>Replay position</span>
                <span>{frames.length ? `${index + 1} / ${frames.length}` : '0 / 0'}</span>
              </span>
              <input
                id="p3-replay-scrubber"
                name="replayFrame"
                type="range"
                min={0}
                max={Math.max(0, frames.length - 1)}
                value={index}
                disabled={frames.length < 2}
                aria-label="Scrub replay frame"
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
                  stopBrowserSpeech();
                  return;
                }
                if (guidedVoice) primeVoiceSynthesis();
                if (index >= frames.length - 1) {
                  setIndex(0);
                  lastNarratedMomentRef.current = null;
                }
                setPlaying(true);
              }}
            >
              {playing ? <Pause size={15} aria-hidden="true" /> : <Play size={15} aria-hidden="true" />}
              {playing ? 'Pause Replay' : `Play ${replaySpeed === 1 ? '1×' : `${replaySpeed}× Slow-Mo`}`}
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
            <div className="p3-frame-controls">
              <button type="button" className="p3-btn" aria-label="Previous frame" disabled={frames.length < 2 || index === 0} onClick={() => {
                setPlaying(false);
                setIndex(index - 1);
              }}>←</button>
              <button type="button" className="p3-btn" aria-label="Next frame" disabled={frames.length < 2 || index >= frames.length - 1} onClick={() => {
                setPlaying(false);
                setIndex(index + 1);
              }}>→</button>
            </div>
          </div>
        </div>

        <aside className="p3-workbench-aside" aria-label="Replay details">
          {motion && <div className="p3-panel p3-paper">
            <h2>{movement === 'running' ? 'Running measurements' : movement === 'jump' ? 'Jump measurements' : 'Lunge measurements'}</h2>
            <p>RED DEAD Lift calculated these measurements from the visible joints in retained camera frames. Select a timestamp to inspect the corresponding pose.</p>
            <ul className="p3-findings-list">
              {(view === 'side' || movement === 'lunge') && ([['Left knee', motion.left_knee_degrees], ['Right knee', motion.right_knee_degrees]] as const).map(([label, range]) => (
                <li key={label}>
                  <span>{label} · {range ? `${range.min.value}°–${range.max.value}° across ${range.samples} frames` : 'Too few visible frames'}</span>
                  {range && <button type="button" className="p3-btn" onClick={() => jumpToTimestamp(range.min.timestamp_ms)}>{movement === 'lunge' ? 'Smallest projected angle' : 'Most bent'} · {(range.min.timestamp_ms / 1000).toFixed(1)}s</button>}
                </li>
              ))}
              {motion.hip_height_pct && <li>
                <span>Vertical hip travel · {(motion.hip_height_pct.max.value - motion.hip_height_pct.min.value).toFixed(1)}% of frame height</span>
                <button type="button" className="p3-btn" onClick={() => jumpToTimestamp(motion.hip_height_pct!.max.timestamp_ms)}>Highest hips · {(motion.hip_height_pct.max.timestamp_ms / 1000).toFixed(1)}s</button>
              </li>}
              {motion.knee_spacing_pct && <li>
                <span>Knee spacing · {motion.knee_spacing_pct.min.value.toFixed(1)}%–{motion.knee_spacing_pct.max.value.toFixed(1)}% of frame width</span>
                <button type="button" className="p3-btn" onClick={() => jumpToTimestamp(motion.knee_spacing_pct!.min.timestamp_ms)}>Closest knees · {(motion.knee_spacing_pct.min.timestamp_ms / 1000).toFixed(1)}s</button>
              </li>}
            </ul>
            {movement === 'lunge' && <p>Front-view angles show the projected hip, knee, and ankle alignment in the image.</p>}
            {movement === 'running' && <p>{view === 'side'
              ? 'Review the most bent knee frames during the stride. If a knee has too few samples, repeat from the side with that leg visible.'
              : 'Record from the side to measure knee bend during the stride.'}</p>}
            {movement === 'jump' && <p>{motion.hip_height_pct
              ? 'Use the highest-hip frame to find the rise, then step forward to review landing. Hip travel is an image measurement and can include crouching before the jump.'
              : 'Keep both hips visible through takeoff and landing to measure vertical hip travel.'}</p>}
            <p>{quality === null ? 'Tracking quality unavailable' : `${quality}% of observed frames accepted`}</p>
          </div>}
          {!motion && <div className="p3-panel p3-paper">
            <h2>Joint measurements</h2>
            <div className="p3-metrics-grid">
              <div className="p3-metric-box">
                <span>Selected Knee</span>
                <strong>{frame?.angle == null ? '—' : `${frame.angle}°`}</strong>
              </div>
              <div className="p3-metric-box">
                <span>Min Knee Angle</span>
                <strong>{minKnee}</strong>
              </div>
              {movement === 'squat' && view === 'side' && <div className="p3-metric-box">
                <span>Estimated squat reps</span>
                <strong>{digest.reps ?? '—'}</strong>
              </div>}
              <div className="p3-metric-box">
                <span>Frames tracked</span>
                <strong>{quality === null ? '—' : `${quality}%`}</strong>
              </div>
            </div>

            <p>{result.captureQuality.accepted} accepted · {result.captureQuality.observed - result.captureQuality.accepted} excluded during calibration or tracking loss</p>
            {replayReview && (
              <p className="p3-field-note">
                Server replay audit: {(replayReview.duration_ms / 1000).toFixed(1)}s duration · max frame gap {replayReview.longest_gap_ms}ms
              </p>
            )}
            <span className="p3-cap">Joint-angle trace</span>
            {!validAngles.length && <p>Projected angles are unavailable for this movement or camera view.</p>}
            <div className="p3-chart">
              {chartBars.map(({ f, i }) => (
                <button
                  type="button"
                  key={i}
                  aria-label={'Jump to ' + (f.timestamp_ms / 1000).toFixed(2) + ' seconds'}
                  aria-pressed={index >= i && index < i + chartStep}
                  style={{
                    height: f.angle === null ? '4px' : `${Math.max(8, (f.angle / 180) * 100)}%`,
                  }}
                  onClick={() => {
                    setPlaying(false);
                    setIndex(i);
                  }}
                />
              ))}
            </div>
          </div>}

          <div className="p3-panel p3-paper p3-dossier">
            <h2>Findings</h2>
            <ul className="p3-findings-list">
              {movement !== 'squat' && !result.findings.length ? <li><span>Exercise-specific findings are not available from this replay. Review the measured ranges and limitations above.</span></li> : result.findings.length === 0 ? (
                <li>
                  <span>{view==='side'?review.detail:'Repetition detection is unavailable for this camera view.'}</span>
                </li>
              ) : (
                result.findings.map((f, idx) => (
                  <li key={idx}>
                    <span>{f.message}</span>
                    <button
                      type="button"
                      className="p3-btn"
                      style={{ minHeight: 30, padding: '4px 10px', fontSize: 11 }}
                      onClick={() => jumpToTimestamp(f.timestamp_ms)}
                    >
                      {(f.timestamp_ms / 1000).toFixed(1)}s ↗
                    </button>
                  </li>
                ))
              )}
            </ul>
            {replayNotice && <p role="status">{replayNotice}</p>}
            <p style={{ fontSize: 12, marginTop: 8 }}>
              <strong>Limitations:</strong> 2D projected image geometry depends on camera
              alignment. Not a clinical or load-bearing measurement.
            </p>
          </div>

        </aside>
      </div>
      </details>
      <ReferenceFormCoach movement={movement} result={result} minObservedKnee={minKneeNumeric} />
      <details className="review-section">
        <summary>Angle charts &amp; measurements</summary>
      <div id="session-trace"><MetricEvidenceExplorer samples={measurements.samples} activeMs={frame?.timestamp_ms} onJump={jumpToTimestamp}/></div>
      {movement === 'squat' && view === 'side' && <div className="p3-live-evidence-grid">
        <RepetitionEvidence result={result} onJump={jumpToTimestamp} />
        {postCaptureReviewed && !trustedHold ? <LocalGhostComparison key={sessionId} result={result} baseline={baseline} onBaseline={onKeepBaseline} onClear={onClearBaseline} onJump={jumpToTimestamp} /> : <section className="p3-panel p3-paper"><h2>Ghost-Fit comparison</h2><p>{trustedHold ? 'Comparison paused by the current safety decision. The retained baseline has been cleared.' : 'Complete the post-capture symptom check before comparing or retaining a baseline.'}</p>{trustedHold ? <button type="button" className="p3-btn" onClick={onReassess}>Start fresh screening</button> : <button type="button" className="p3-btn" onClick={()=>document.getElementById('p3-post-capture')?.scrollIntoView({block:'start'})}>Review symptoms</button>}</section>}
      </div>}
      </details>
          <div id="session-download" className="p3-panel p3-paper">
            <h2>Save your results</h2>
            <p>Download the report before leaving this tab. The optional JSON file includes body landmarks.</p>
            <div className="p3-actions">
              <button type="button" className="p3-btn primary" onClick={downloadReadableReport}><Download size={16} aria-hidden="true"/> Download printable report</button>
              <button type="button" className="p3-btn" onClick={handleExport}>
                <Download size={16} aria-hidden="true" /> Download raw data (JSON)
              </button>
            </div>
            {postCaptureReviewed && <h3>What’s next?</h3>}
            <div className="p3-actions">
              <button
                type="button"
                className="p3-btn"
                disabled={!postCaptureReviewed || trustedHold} hidden={!postCaptureReviewed || trustedHold}
                onClick={() => {
                  setHandoffNotice('Your replay is still available in this tab.');
                  document.getElementById('p4-coaching')?.scrollIntoView({ behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth', block: 'start' });
                }}
              >
                Coaching &amp; audio
              </button>
              <button type="button" className="p3-btn" disabled={!postCaptureReviewed} hidden={!postCaptureReviewed} onClick={onReassess}>
                Repeat assessment
              </button>
              <button type="button" className="p3-btn" disabled={!postCaptureReviewed} onClick={onChangeMovement}>Choose another exercise</button>
            </div>
            {handoffNotice && <p className="p3-callout ok" role="status">{handoffNotice}</p>}
          </div>

      {result.trustedReference && <TrustedAssessmentPanel reference={result.trustedReference} movement={movement} reviewed={postCaptureReviewed} getToken={getToken} onReceipt={receipt=>{const token=getToken?.();if(token)setTrustedReceiptState({receipt,token});}} held={trustedHold} onHold={holdGuidance}/>}
      {(postCaptureReviewed || trustedHold) && <>
      {getToken?.() && <div className="p4-review-heading">
        <span className="p3-cap">After the assessment</span>
        <h2>Coaching &amp; progress</h2>
        <p>Review your session or listen to a summary. Personalized plans require a verified account assessment.</p>
      </div>}
      {trustedHold ? <section className="p3-panel p3-paper"><p className="p3-callout danger" role="alert">{holdMessage || 'Server safety or evidence context changed. Coaching and practice are paused.'}</p><button type="button" className="p3-btn" onClick={onReassess}>Start fresh screening</button></section> : <div className={getToken?.() ? "p4-review-grid" : "p4-review-grid guest"}>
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

          {getToken?.() && <ProgressPanel
            key={trustedReceipt?.reportId??sessionId}
            assessmentId={assessmentId}
            sessionId={sessionId}
            movement={movement}
            reps={digest.reps ?? undefined}
            qualityPct={quality}
            getToken={getToken}
            onSafetyHold={holdGuidance}
          />}
      </div>}
      </>}
    </section>
  );
}
