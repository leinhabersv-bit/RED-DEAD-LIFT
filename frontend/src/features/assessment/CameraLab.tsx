import { useCallback, useEffect, useRef, useState } from 'react';
import type { PoseLandmarker } from '@mediapipe/tasks-vision';
import type { AnalysisResponse, Movement } from '../../types/contracts.ts';
import { analyzeCapturedBatch, emitVoiceCue, stopVoiceCues, type TokenProvider } from './p3Api.ts';
import {
  appendReplay,
  computeSideKneeAngle,
  generateSyntheticSquatFrame,
  inspectCapture,
  MOVEMENTS_META,
  nextCalibration,
} from './p3Logic.ts';
import type {
  CalibrationState,
  CaptureInspection,
  CompletedAssessment,
  LocalFinding,
  LocalFrame,
  LocalView,
  NormalizedPoint,
} from './p3Types.ts';
import { drawPoseOverlay, loadPoseLandmarker } from './pose.ts';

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

interface CameraLabProps {
  sessionId: string;
  allowLive: boolean;
  getToken?: TokenProvider;
  movement: Movement;
  view: LocalView;
  onPainStop: () => void;
  onComplete: (result: CompletedAssessment) => void;
}

export function CameraLab({
  sessionId,
  allowLive,
  getToken,
  movement,
  view,
  onPainStop,
  onComplete,
}: CameraLabProps) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const modelRef = useRef<PoseLandmarker | null>(null);
  const rafRef = useRef(0);
  const tokenRef = useRef(0);
  const abortRef = useRef<AbortController | null>(null);

  const [mode, setMode] = useState<'synthetic' | 'live'>('synthetic');
  const [running, setRunning] = useState(false);
  const [finishing, setFinishing] = useState(false);
  const qualityRef = useRef({ observed: 0, accepted: 0 });
  const sideRef = useRef<'left' | 'right' | null>(null);
  const canSimulate = !allowLive && movement === 'squat' && view === 'side';
  const [paused, setPaused] = useState(false);
  const pausedRef = useRef(false);
  const [facing, setFacing] = useState<'user' | 'environment'>('user');
  const [voiceEnabled, setVoiceEnabled] = useState(false);
  const voiceRef = useRef(false);

  const [calibration, setCalibration] = useState<CalibrationState>({
    since: null,
    last: null,
    ready: false,
    progress: 0,
  });
  const [inspection, setInspection] = useState<CaptureInspection>(() =>
    inspectCapture([], view),
  );
  const [syntheticPts, setSyntheticPts] = useState<NormalizedPoint[]>(() =>
    generateSyntheticSquatFrame(0),
  );
  const [kneeAngle, setKneeAngle] = useState<number | null>(null);
  const [phase, setPhase] = useState('SETUP');
  const [reps, setReps] = useState(0);
  const [elapsedSec, setElapsedSec] = useState(0);
  const [framesCount, setFramesCount] = useState(0);
  const [findings, setFindings] = useState<LocalFinding[]>([]);
  const [statusMsg, setStatusMsg] = useState(
    'Ready. Play the synthetic squat sequence to verify calibration, rep counting, and evidence replay, or enable your live camera.',
  );
  const [isError, setIsError] = useState(false);

  const framesRef = useRef<LocalFrame[]>([]);
  const findingsRef = useRef<LocalFinding[]>([]);
  const calRef = useRef<CalibrationState>({ since: null, last: null, ready: false, progress: 0 });
  const repsRef = useRef(0);
  const inBottomRef = useRef(false);
  const lastSampleAtRef = useRef(0);
  const lastCueAtRef = useRef(0);
  const backendRef = useRef<AnalysisResponse | null>(null);

  const meta = MOVEMENTS_META.find((m) => m.id === movement);

  const stopAll = useCallback(() => {
    tokenRef.current += 1;
    cancelAnimationFrame(rafRef.current);
    abortRef.current?.abort();
    abortRef.current = null;
    streamRef.current?.getTracks().forEach((t) => t.stop());
    streamRef.current = null;
    if (videoRef.current) {
      videoRef.current.pause();
      videoRef.current.srcObject = null;
    }
    modelRef.current?.close();
    modelRef.current = null;
    setRunning(false);
    setFinishing(false);
    setPaused(false);
    const canvas = canvasRef.current;
    if (canvas) canvas.getContext('2d')?.clearRect(0, 0, canvas.width, canvas.height);
    pausedRef.current = false;
    stopVoiceCues();
  }, []);

  useEffect(() => {
    const onHide = () => {
      if (document.hidden) stopAll();
    };
    document.addEventListener('visibilitychange', onHide);
    return () => {
      document.removeEventListener('visibilitychange', onHide);
      stopAll();
    };
  }, [stopAll]);

  function resetCapture() {
    framesRef.current = [];
    findingsRef.current = [];
    qualityRef.current = { observed: 0, accepted: 0 };
    sideRef.current = null;
    setInspection(inspectCapture([], view));
    calRef.current = { since: null, last: null, ready: false, progress: 0 };
    repsRef.current = 0;
    inBottomRef.current = false;
    lastSampleAtRef.current = 0;
    backendRef.current = null;
    setCalibration(calRef.current);
    setKneeAngle(null);
    setPhase('SETUP');
    setReps(0);
    setElapsedSec(0);
    setFramesCount(0);
    setFindings([]);
    setIsError(false);
  }

  function handleProcessedFrame(pts: NormalizedPoint[], elapsedMs: number, aspect: number) {
    qualityRef.current.observed += 1;
    const insp = inspectCapture(pts, view, sideRef.current);
    if (insp.usable && insp.side && sideRef.current === null) sideRef.current = insp.side;
    setInspection(insp);

    const nextCal = nextCalibration(calRef.current, performance.now(), insp.quality);
    if (!calRef.current.ready && nextCal.ready && voiceRef.current) {
      emitVoiceCue(meta?.cueId ?? 'assessment.squat.start', 'Calibration locked. Begin repetitions.');
    }
    calRef.current = nextCal;
    setCalibration(nextCal);
    setElapsedSec(Math.floor(elapsedMs / 1000));

    if (!nextCal.ready) {
      setKneeAngle(null);
      setPhase('UNKNOWN');
      inBottomRef.current = false;
      return;
    }

    qualityRef.current.accepted += 1;
    const angle = movement === 'squat' ? computeSideKneeAngle(pts, view, aspect * 100, 100, sideRef.current) : null;
    setKneeAngle(angle);

    let curPhase = 'UNKNOWN';
    if (angle !== null) {
      if (angle < 105) {
        curPhase = 'BOTTOM';
        inBottomRef.current = true;
      } else if (angle < 150) {
        curPhase = inBottomRef.current ? 'ASCENT' : 'DESCENT';
      } else {
        curPhase = 'TOP';
        if (inBottomRef.current) {
          inBottomRef.current = false;
          repsRef.current += 1;
          setReps(repsRef.current);
          const msg = `Rep ${repsRef.current}: Controlled return to standing (${angle}° knee extension).`;
          findingsRef.current = [
            ...findingsRef.current,
            { code: 'REP_COMPLETE', timestamp_ms: Math.round(elapsedMs), message: msg },
          ];
          setFindings(findingsRef.current);
          if (voiceRef.current && performance.now() - lastCueAtRef.current > 3500) {
            lastCueAtRef.current = performance.now();
            emitVoiceCue('assessment.rep', `Repetition ${repsRef.current} complete.`);
          }
        }
      }

      if (
        angle < 82 &&
        !findingsRef.current.some(
          (f) => f.code === 'DEEP_FLEXION' && Math.abs(f.timestamp_ms - elapsedMs) < 1500,
        )
      ) {
        findingsRef.current = [
          ...findingsRef.current,
          {
            code: 'DEEP_FLEXION',
            timestamp_ms: Math.round(elapsedMs),
            message: `Deep knee flexion observed (${angle}°). Monitor heel contact & trunk control.`,
          },
        ];
        setFindings(findingsRef.current);
      }
    }
    setPhase(curPhase);

    if (elapsedMs - lastSampleAtRef.current >= 80) {
      lastSampleAtRef.current = elapsedMs;
      framesRef.current = appendReplay(framesRef.current, {
        timestamp_ms: Math.round(elapsedMs),
        capturedAt: new Date().toISOString(),
        landmarks: pts,
        aspect,
        angle,
        phase: curPhase,
      });
      setFramesCount(framesRef.current.length);
    }
  }

  function startSynthetic() {
    if (!canSimulate || finishing) return;
    stopAll();
    resetCapture();
    setMode('synthetic');
    setRunning(true);
    setStatusMsg(
      'Playing synthetic 3-repetition squat sequence. All angles and findings are computed locally from generated landmarks.',
    );
    let lastTick = performance.now();
    let activeElapsed = 0;
    const tok = tokenRef.current;

    const tick = (now: number) => {
      if (tok !== tokenRef.current) return;
      const delta = now - lastTick;
      lastTick = now;
      if (!pausedRef.current) {
        activeElapsed += delta;
        const elapsed = activeElapsed;
        const pts = generateSyntheticSquatFrame(elapsed / 1000);
        setSyntheticPts(pts);
        handleProcessedFrame(pts, elapsed, 400 / 250);
        if (elapsed >= 10200) {
          stopAll();
          setStatusMsg('Synthetic capture complete. Click "Finish & View Evidence" to inspect replay.');
          return;
        }
      }
      rafRef.current = requestAnimationFrame(tick);
    };
    rafRef.current = requestAnimationFrame(tick);
  }

  async function startLiveCamera() {
    if (!allowLive || !getToken?.() || finishing) return;
    stopAll();
    resetCapture();
    setMode('live');
    setRunning(true);
    setStatusMsg('Requesting camera permission and loading MediaPipe PoseLandmarker…');
    const tok = tokenRef.current;

    try {
      if (!navigator.mediaDevices?.getUserMedia) {
        throw new Error('Camera requires HTTPS or localhost.');
      }
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: facing }, width: { ideal: 960 }, height: { ideal: 600 } },
        audio: false,
      });
      if (tok !== tokenRef.current) {
        stream.getTracks().forEach((t) => t.stop());
        return;
      }
      streamRef.current = stream;
      const v = videoRef.current!;
      v.srcObject = stream;
      await v.play();
      const detector = await loadPoseLandmarker();
      if (tok !== tokenRef.current) {
        detector.close();
        return;
      }
      modelRef.current = detector;
      setStatusMsg('Live MediaPipe tracking active. Keep full body visible inside the frame.');

      let lastTick = performance.now();
      let lastFresh = lastTick;
      let activeElapsed = 0;
      let lastVideoTime = -1;

      const tick = (now: number) => {
        if (tok !== tokenRef.current) return;
        const delta = now - lastTick;
        lastTick = now;
        if (pausedRef.current) { lastFresh = now; rafRef.current = requestAnimationFrame(tick); return; }
        activeElapsed += delta;
        if (now - lastFresh > 2000) { stopAll(); setKneeAngle(null); setPhase('UNKNOWN'); setIsError(true); setStatusMsg('Camera stopped delivering frames. Retry capture.'); return; }
        if (v.readyState >= 2 && v.currentTime !== lastVideoTime) {
          lastFresh = now;
          lastVideoTime = v.currentTime;
          const res = (() => {
            try { return detector.detectForVideo(v, now); }
            catch { stopAll(); setKneeAngle(null); setIsError(true); setStatusMsg('Pose tracking failed. Retry capture.'); return null; }
          })();
          if (!res) return;
          const rawPts = res.landmarks[0] ?? [];
          if (canvasRef.current) {
            if (rawPts.length) drawPoseOverlay(canvasRef.current, v, rawPts);
            else canvasRef.current.getContext('2d')?.clearRect(0, 0, canvasRef.current.width, canvasRef.current.height);
          }
          const normalized: NormalizedPoint[] = rawPts.map((pt) => ({
            x: pt.x,
            y: pt.y,
            z: pt.z,
            visibility: pt.visibility ?? 0,
          }));
          handleProcessedFrame(
            normalized,
            activeElapsed,
            (v.videoWidth || 640) / (v.videoHeight || 480),
          );
        }
        rafRef.current = requestAnimationFrame(tick);
      };
      rafRef.current = requestAnimationFrame(tick);
    } catch (err) {
      if (tok !== tokenRef.current) return;
      stopAll();
      setMode('synthetic');
      setIsError(true);
      setStatusMsg(
        `Live camera unavailable: ${err instanceof Error ? err.message : 'Unknown error'}. Use "Play Synthetic Squat" instead.`,
      );
    }
  }

  async function handleFinish() {
    if (finishing || framesRef.current.length < 5) return;
    const captured = [...framesRef.current];
    const localFindings = [...findingsRef.current];
    const completedReps = repsRef.current;
    stopAll();

    const ac = new AbortController();
    abortRef.current = ac;
    setFinishing(true);
    const token = tokenRef.current;
    const quality = { ...qualityRef.current };
    const backend = mode === 'live' && allowLive ? await analyzeCapturedBatch(sessionId, movement, view, captured, ac.signal, getToken).catch(() => null) : null;
    if (ac.signal.aborted || token !== tokenRef.current) return;
    setFinishing(false);

    onComplete({
      movement,
      view,
      mode,
      reps: completedReps,
      frames: captured,
      findings: localFindings,
      backendAnalysis: backend,
      captureQuality: quality,
    });
  }

  const mm = String(Math.floor(elapsedSec / 60)).padStart(2, '0');
  const ss = String(elapsedSec % 60).padStart(2, '0');

  return (
    <section className="p3-screen" aria-label="Calibration and live assessment laboratory">
      <div className="p3-screen-head">
        <div>
          <span className="p3-cap p3-gold">Chapter 03 / Calibration &amp; Live Laboratory</span>
          <h1>{meta?.title ?? 'Assessment'}</h1>
          <p>
            Ensure your entire body is framed. Calibration requires 1.2s of continuous joint
            visibility before tracking locks.
          </p>
        </div>
        <span className="p3-chapter-num" aria-hidden="true">03</span>
      </div>

      <div className="p3-lab-layout">
        <div>
          <div className="p3-viewport">
            <div className="p3-viewport-head">
              <span className="p3-cap">Camera &amp; Skeletal Viewport</span>
              <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                <span className={`p3-pill ${mode === 'live' ? 'live' : ''}`}>
                  {mode === 'live' ? 'LIVE CAMERA' : 'SYNTHETIC DEMO'}
                </span>
                <span className="p3-mono">
                  {mm}:{ss}
                </span>
              </div>
            </div>

            <div className="p3-stage">
              <video ref={videoRef} muted playsInline hidden={mode !== 'live'} />
              <canvas ref={canvasRef} hidden={mode !== 'live'} />
              {mode === 'synthetic' && (
                <svg viewBox="0 0 400 250" aria-label="Synthetic squat landmark simulation">
                  <g stroke="#5A4535" opacity="0.22">
                    {Array.from({ length: 9 }, (_, i) => (
                      <line key={`v-${i}`} x1={i * 50} y1={0} x2={i * 50} y2={250} />
                    ))}
                    {Array.from({ length: 7 }, (_, i) => (
                      <line key={`h-${i}`} x1={0} y1={(i * 250) / 6} x2={400} y2={(i * 250) / 6} />
                    ))}
                  </g>
                  {SKELETON_LINKS.map(([a, b]) => {
                    const pa = syntheticPts[a];
                    const pb = syntheticPts[b];
                    if (!pa || !pb || pa.visibility < 0.6 || pb.visibility < 0.6) return null;
                    return (
                      <line
                        key={`${a}-${b}`}
                        x1={pa.x * 400}
                        y1={pa.y * 250}
                        x2={pb.x * 400}
                        y2={pb.y * 250}
                        stroke="#FFB900"
                        strokeWidth="3.2"
                        strokeLinecap="round"
                      />
                    );
                  })}
                  {syntheticPts.map((pt, i) =>
                    pt.visibility >= 0.6 ? (
                      <circle
                        key={i}
                        cx={pt.x * 400}
                        cy={pt.y * 250}
                        r={i === 0 ? 7 : 3.5}
                        fill="#F4EDE0"
                        stroke="#0D0B0A"
                        strokeWidth="1.2"
                      />
                    ) : null,
                  )}
                </svg>
              )}
              <span className="p3-hud-tl">
                MODE: {mode.toUpperCase()} · {view.toUpperCase()} VIEW
              </span>
              <span className="p3-hud-br">
                {calibration.ready ? 'CALIBRATION: LOCKED' : `CALIBRATING ${calibration.progress}%`}
              </span>
            </div>

            <div className="p3-viewport-foot">
              <select
                aria-label="Camera selection"
                value={facing}
                disabled={running}
                onChange={(e) =>
                  setFacing(e.target.value === 'environment' ? 'environment' : 'user')
                }
                style={{ width: 'auto', minWidth: 145, minHeight: 44 }}
              >
                <option value="user">Front / Webcam</option>
                <option value="environment">Rear Camera</option>
              </select>
              <button
                type="button"
                className="p3-btn primary"
                disabled={running || finishing || !canSimulate}
                onClick={startSynthetic}
              >
                Play Synthetic Squat
              </button>
              <button
                type="button"
                className="p3-btn"
                disabled={running || finishing || !allowLive}
                onClick={startLiveCamera}
              >
                Enable Live Camera
              </button>
              <button
                type="button"
                className="p3-btn"
                disabled={!running}
                onClick={() => {
                  const next = !paused;
                  pausedRef.current = next;
                  calRef.current = { since: null, last: null, ready: false, progress: 0 };
                  setCalibration(calRef.current);
                  inBottomRef.current = false;
                  setKneeAngle(null);
                  setPaused(next);
                }}
              >
                {paused ? 'Resume' : 'Pause'}
              </button>
              <button type="button" className="p3-btn" disabled={!running} onClick={stopAll}>
                Stop
              </button>
              <button
                type="button"
                className="p3-btn stop"
                onClick={() => {
                  stopAll();
                  resetCapture();
                  onPainStop();
                }}
              >
                Discomfort Stop
              </button>
            </div>
          </div>

          <div className={`p3-callout ${isError ? 'danger' : ''}`} role="status">
            {!allowLive ? 'Synthetic-only mode: live testing requires authenticated screening. ' : ''}{statusMsg}
          </div>
        </div>

        <aside style={{ display: 'grid', gap: 14 }}>
          <div className="p3-panel">
            <span className="p3-cap p3-gold">Reliability Engine</span>
            <div
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                marginTop: 6,
              }}
            >
              <strong style={{ fontSize: 13 }}>
                {calibration.ready
                  ? 'Calibrated · Tracking Locked'
                  : inspection.usable
                    ? 'Hold steady to calibrate…'
                    : 'Reposition camera — joints clipped'}
              </strong>
              <span className="p3-mono">{calibration.progress}%</span>
            </div>
            <div className="p3-cal-bar">
              <div
                className={`p3-cal-fill ${calibration.ready ? 'ready' : ''}`}
                style={{ width: `${calibration.progress}%` }}
              />
            </div>

            <div className="p3-metrics-grid">
              <div className="p3-metric-box">
                <span>Projected Knee</span>
                <strong>{kneeAngle === null ? '—' : `${kneeAngle}°`}</strong>
              </div>
              <div className="p3-metric-box">
                <span>Repetitions</span>
                <strong>{reps}</strong>
              </div>
              <div className="p3-metric-box">
                <span>Phase</span>
                <strong style={{ fontSize: 18 }}>{phase}</strong>
              </div>
              <div className="p3-metric-box">
                <span>Frames</span>
                <strong>{framesCount}</strong>
              </div>
            </div>

            <span className="p3-cap">Joint Visibility</span>
            <div className="p3-joint-list">
              {inspection.joints.map((j) => (
                <div key={j.id} className={`p3-joint-pill ${j.visible ? 'ok' : 'bad'}`}>
                  {j.visible ? '✓' : '○'} {j.label}
                </div>
              ))}
            </div>
          </div>

          <div className="p3-panel">
            <h3>Live Observations</h3>
            <div style={{ fontSize: 12, color: 'var(--muted)', margin: '8px 0' }}>
              {findings.length === 0
                ? 'No observations yet. Start capture to analyze motion.'
                : findings.slice(-3).map((f, idx) => (
                    <div
                      key={idx}
                      style={{ padding: '6px 0', borderBottom: '1px solid var(--line)' }}
                    >
                      <span className="p3-gold p3-mono">
                        {(f.timestamp_ms / 1000).toFixed(1)}s
                      </span>{' '}
                      · {f.message}
                    </div>
                  ))}
            </div>
            <label className="p3-check" style={{ marginTop: 10 }}>
              <input
                type="checkbox"
                checked={voiceEnabled}
                onChange={(e) => {
                  voiceRef.current = e.target.checked;
                  setVoiceEnabled(e.target.checked);
                  if (!e.target.checked) stopVoiceCues();
                }}
              />
              <span>Emit throttled voice coaching cues (P4)</span>
            </label>
            <button
              type="button"
              className="p3-btn primary"
              disabled={finishing || framesCount < 5}
              onClick={handleFinish}
              style={{ width: '100%', marginTop: 8 }}
            >
              Finish &amp; View Evidence →
            </button>
          </div>
        </aside>
      </div>
    </section>
  );
}
