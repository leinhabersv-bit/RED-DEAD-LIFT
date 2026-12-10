import { measureMotion } from './motionMeasurements.ts';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ArrowRight, ScanLine, VideoOff } from 'lucide-react';
import type { PoseLandmarker } from '@mediapipe/tasks-vision';
import type { Movement } from '../../types/contracts.ts';
import { analyzeCapturedBatch, emitVoiceCue, stopVoiceCues, type TokenProvider } from './p3Api.ts';
import {
  appendReplay,
  CAPTURE_LIMIT_MS,
  captureIsReviewable,
  captureQualityPercent,
  computeSideKneeAngle,
  generateSyntheticSquatFrame,
  inspectCapture,
  inspectPosition,
  MOVEMENTS_META,
  nextCalibration,
  nextSquatCycle,
  smoothAngle,
  smoothVisibleLandmarks,
  type SquatCycle,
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
  requiresSession?: boolean;
  onChangeMovement?: () => void;
  diagnostic?: boolean;
  getToken?: TokenProvider;
  movement: Movement;
  view: LocalView;
  onPainStop: () => void;
  onComplete: (result: CompletedAssessment) => void;
}

export function CameraLab({
  sessionId,
  allowLive,
  requiresSession = false,
  onChangeMovement,
  diagnostic = false,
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
  const videoFrameRef = useRef<number | null>(null);
  const tokenRef = useRef(0);
  const abortRef = useRef<AbortController | null>(null);

  const [mode, setMode] = useState<'synthetic' | 'live'>(allowLive || diagnostic ? 'live' : 'synthetic');
  const [consent, setConsent] = useState(false);
  const [guidance, setGuidance] = useState('');
  const [orientation, setOrientation] = useState('unknown');
  const [running, setRunning] = useState(false);
  const [capturing, setCapturing] = useState(false);
  const captureStartRef = useRef<number | null>(null);
  const liveClockRef = useRef(0);
  const [finishing, setFinishing] = useState(false);
  const qualityRef = useRef({ observed: 0, accepted: 0 });
  const sideRef = useRef<'left' | 'right' | null>(null);
  const canSimulate = !diagnostic && !allowLive && movement === 'squat' && view === 'side';
  const [cameraReady, setCameraReady] = useState(false);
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
  const [liveMotion, setLiveMotion] = useState<ReturnType<typeof measureMotion> | null>(null);
  const [kneeAngle, setKneeAngle] = useState<number | null>(null);
  const [phase, setPhase] = useState('SETUP');
  const [reps, setReps] = useState(0);
  const [elapsedSec, setElapsedSec] = useState(0);
  const [framesCount, setFramesCount] = useState(0);
  const [captureQuality, setCaptureQuality] = useState<number | null>(null);
  const [reviewable, setReviewable] = useState(false);
  const [findings, setFindings] = useState<LocalFinding[]>([]);
  const [statusMsg, setStatusMsg] = useState(
    diagnostic ? 'Grant consent to check your camera and landmark visibility.' : allowLive ? 'Enable the camera when you are ready to calibrate.' : 'Play the synthetic sequence to preview tracking and evidence replay.',
  );
  const [isError, setIsError] = useState(false);

  const startupTimer = useRef<number | undefined>(undefined);
  const framesRef = useRef<LocalFrame[]>([]);
  const findingsRef = useRef<LocalFinding[]>([]);
  const calRef = useRef<CalibrationState>({ since: null, last: null, ready: false, progress: 0 });
  const repsRef = useRef(0);
  const cycleRef = useRef<SquatCycle | null>(null);
  const filterRef = useRef<{ value: number | null; at: number }>({ value: null, at: 0 });
  const lastSampleAtRef = useRef(0);
  const lastCueAtRef = useRef(0);


  const meta = MOVEMENTS_META.find((m) => m.id === movement);

  const stopAll = useCallback(() => {
    tokenRef.current += 1;
    window.clearTimeout(startupTimer.current);
    cancelAnimationFrame(rafRef.current);
    abortRef.current?.abort();
    abortRef.current = null;
    streamRef.current?.getTracks().forEach((t) => t.stop());
    streamRef.current = null;
    if (videoRef.current) {
      if (videoFrameRef.current !== null) videoRef.current.cancelVideoFrameCallback?.(videoFrameRef.current);
      videoRef.current.pause();
      videoRef.current.srcObject = null;
    }
    videoFrameRef.current = null;
    modelRef.current?.close();
    modelRef.current = null;
    setRunning(false);
    setCameraReady(false);
    captureStartRef.current = null;
    setCapturing(false);
    setFinishing(false);
    setPaused(false);
    const canvas = canvasRef.current;
    if (canvas) canvas.getContext('2d')?.clearRect(0, 0, canvas.width, canvas.height);
    pausedRef.current = false;
    setKneeAngle(null);
    setLiveMotion(null);
    setPhase('SETUP');
    stopVoiceCues();
  }, []);

  useEffect(() => {
    const onHide = () => {
      if (document.hidden) {
        stopAll();
        setStatusMsg('Capture stopped when this tab went into the background.');
      }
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
    cycleRef.current = null;
    filterRef.current = { value: null, at: 0 };
    lastSampleAtRef.current = 0;
    setGuidance('');
    setOrientation('unknown');
    setCalibration(calRef.current);
    setKneeAngle(null);
    setLiveMotion(null);
    setPhase('SETUP');
    setReps(0);
    setElapsedSec(0);
    setFramesCount(0);
    setCaptureQuality(null);
    setReviewable(false);
    setFindings([]);
    setIsError(false);
  }

  function handleProcessedFrame(pts: NormalizedPoint[], elapsedMs: number, aspect: number, live = false, dim = false) {
    const dynamicCapture = movement === 'running' || movement === 'jump';
    const insp = inspectCapture(pts, view, dynamicCapture ? null : sideRef.current);
    setInspection(insp);
    const position = live ? inspectPosition(pts, view, aspect) : null;
    const issue = dim ? 'Too dark for reliable tracking. Light yourself from the camera side.' : position?.guidance;
    setGuidance(issue ?? (!insp.usable ? 'Keep every listed joint fully visible and inside the frame.' : ''));
    setOrientation(position?.orientation ?? 'unknown');
    // Once capture starts, a brief gap in tracking should exclude those frames without requiring another standing calibration.
    const nextCal = dynamicCapture && captureStartRef.current !== null && calRef.current.ready
      ? calRef.current
      : nextCalibration(calRef.current, elapsedMs, issue ? 0 : insp.quality);
    const accepted = nextCal.ready && !issue && insp.usable;
    if (nextCal.ready && insp.side && sideRef.current === null) sideRef.current = insp.side;
    if (!live && nextCal.ready && captureStartRef.current === null) {
      captureStartRef.current = elapsedMs;
      setCapturing(true);
    }
    const recording = !diagnostic && captureStartRef.current !== null;
    if (recording && !live && captureStartRef.current === elapsedMs) {
      setStatusMsg('Synthetic capture running. Evidence is generated from simulated landmarks.');
    }
    if (recording && !calRef.current.ready && nextCal.ready && voiceRef.current) {
      emitVoiceCue(meta?.cueId ?? 'assessment.squat.start', 'Calibration locked. Begin repetitions.');
    }
    calRef.current = nextCal;
    setCalibration(nextCal);
    if (!recording) return;
    qualityRef.current.observed += 1;
    const captureElapsed = elapsedMs - (captureStartRef.current ?? elapsedMs);
    setElapsedSec(Math.floor(captureElapsed / 1000));

    if (accepted) qualityRef.current.accepted += 1;
    setCaptureQuality(captureQualityPercent(qualityRef.current.observed, qualityRef.current.accepted));
    setReviewable(captureIsReviewable(framesRef.current, qualityRef.current));

    if (!accepted) {
      setLiveMotion(null);
      setKneeAngle(null);
      setPhase('UNKNOWN');
      cycleRef.current = null;
      filterRef.current = { value: null, at: 0 };
      return;
    }

    if (movement === 'running' || movement === 'jump') {
      setLiveMotion(measureMotion(movement, view, { landmarks: pts, aspect }));
    }
    const measured = movement === 'squat' ? computeSideKneeAngle(pts, view, aspect * 100, 100, sideRef.current) : null;
    const filtered = smoothAngle(filterRef.current.value, measured, captureElapsed - filterRef.current.at);
    filterRef.current = { value: filtered, at: captureElapsed };
    const angle = filtered === null ? null : Math.round(filtered);
    setKneeAngle(angle);

    let curPhase = 'UNKNOWN';
    if (angle !== null) {
      const cycle = nextSquatCycle(cycleRef.current, angle, captureElapsed);
      cycleRef.current = cycle;
      curPhase = cycle.phase;
      if (cycle.completed) {
        repsRef.current += 1;
        setReps(repsRef.current);
        const msg = `Rep ${repsRef.current}: Return to standing observed (${angle}° projected knee angle).`;
        findingsRef.current = [
          ...findingsRef.current,
          { code: 'REP_COMPLETE', timestamp_ms: Math.round(captureElapsed), message: msg },
        ];
        setFindings(findingsRef.current);
        if (voiceRef.current && performance.now() - lastCueAtRef.current > 3500) {
          lastCueAtRef.current = performance.now();
          emitVoiceCue('assessment.rep', `Repetition ${repsRef.current} complete.`);
        }
      }

      if (
        angle < 82 &&
        !findingsRef.current.some(
          (f) => f.code === 'DEEP_FLEXION' && Math.abs(f.timestamp_ms - captureElapsed) < 1500,
        )
      ) {
        findingsRef.current = [
          ...findingsRef.current,
          {
            code: 'DEEP_FLEXION',
            timestamp_ms: Math.round(captureElapsed),
            message: `Deep knee flexion observed in the camera plane (${angle}°).`,
          },
        ];
        setFindings(findingsRef.current);
      }
    }
    setPhase(curPhase);

    if (captureElapsed - lastSampleAtRef.current >= 80) {
      lastSampleAtRef.current = captureElapsed;
      framesRef.current = appendReplay(framesRef.current, {
        timestamp_ms: Math.round(captureElapsed),
        capturedAt: new Date().toISOString(),
        landmarks: pts,
        aspect,
        angle,
        phase: curPhase,
      });
      setFramesCount(framesRef.current.length);
      setReviewable(captureIsReviewable(framesRef.current, qualityRef.current));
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
    let generatedAt = -40;
    const tok = tokenRef.current;

    const tick = (now: number) => {
      if (tok !== tokenRef.current) return;
      const delta = now - lastTick;
      lastTick = now;
      if (!pausedRef.current) {
        activeElapsed = Math.min(11200, activeElapsed + delta);
        let latest: NormalizedPoint[] | null = null;
        // Generate along the demo timeline even if presentation briefly stalls.
        while (generatedAt + 40 <= activeElapsed) {
          generatedAt += 40;
          latest = generateSyntheticSquatFrame(Math.max(0, generatedAt - 1500) / 1000);
          handleProcessedFrame(latest, generatedAt, 400 / 250);
        }
        if (latest) setSyntheticPts(latest);
        if (activeElapsed >= 11200) {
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
    if (finishing || (diagnostic ? !consent : !allowLive || (requiresSession && !getToken?.()))) return;
    stopAll();
    resetCapture();
    setMode('live');
    if (!navigator.mediaDevices?.getUserMedia) {
      setIsError(true);
      setStatusMsg('Camera access requires HTTPS and a browser that supports video capture.');
      return;
    }
    setRunning(true);
    liveClockRef.current = 0;
    setStatusMsg('Waiting for camera permission…');
    const tok = tokenRef.current;

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: facing }, width: { ideal: 960 }, height: { ideal: 600 } },
        audio: false,
      });
      if (tok !== tokenRef.current) {
        stream.getTracks().forEach((t) => t.stop());
        return;
      }
      streamRef.current = stream;
      const track = stream.getVideoTracks()[0];
      if (!track || track.readyState === 'ended') {
        throw new DOMException('Video track unavailable', 'NotReadableError');
      }
      track.addEventListener('ended', () => {
        if (tok !== tokenRef.current) return;
        stopAll();
        setIsError(true);
        setStatusMsg('The camera disconnected. Check your device or camera permissions, then retry.');
      }, { once: true });
      startupTimer.current = window.setTimeout(() => {
        stopAll();
        setIsError(true);
        setStatusMsg('The camera or pose tracker took too long to start. Check your connection and retry.');
      }, 25000);
      setStatusMsg('Camera connected. Loading the pose tracker…');
      const v = videoRef.current!;
      v.srcObject = stream;
      await v.play();
      if (tok !== tokenRef.current) return;
      const detector = await loadPoseLandmarker();
      if (tok !== tokenRef.current) {
        detector.close();
        return;
      }
      window.clearTimeout(startupTimer.current);
      modelRef.current = detector;
      setCameraReady(true);
      setStatusMsg(diagnostic
        ? 'MediaPipe active. Stand still for this local setup check.'
        : 'MediaPipe active. Stand still until calibration locks, then select Start Capture.');
      const sampler = document.createElement('canvas');
      sampler.width = 24;
      sampler.height = 16;
      const sampleContext = sampler.getContext('2d', { willReadFrequently: true });

      let lastTick = performance.now();
      let lastFresh = lastTick;
      let activeElapsed = 0;
      const hasVideoFrameCallback = typeof v.requestVideoFrameCallback === 'function';
      let presentedFrames = 0;
      let processedFrame = -1;
      if (hasVideoFrameCallback) {
        const observeVideoFrame = (_now: number, metadata: VideoFrameCallbackMetadata) => {
          if (tok !== tokenRef.current) return;
          presentedFrames = metadata.presentedFrames;
          videoFrameRef.current = v.requestVideoFrameCallback(observeVideoFrame);
        };
        videoFrameRef.current = v.requestVideoFrameCallback(observeVideoFrame);
      }
      let lastLightAt = -Infinity;
      let dim = false;
      let overlayPoints: NormalizedPoint[] = [];
      let overlayTime = -Infinity;

      const tick = (now: number) => {
        if (tok !== tokenRef.current) return;
        const delta = now - lastTick;
        lastTick = now;
        if (requiresSession && !getToken?.()) {
          stopAll();
          resetCapture();
          setIsError(true);
          setStatusMsg('Your authenticated session ended. Return to screening before retrying.');
          return;
        }
        if (pausedRef.current) { lastFresh = now; rafRef.current = requestAnimationFrame(tick); return; }
        activeElapsed += delta;
        liveClockRef.current = activeElapsed;
        const captureStart = captureStartRef.current;
        if (captureStart === null ? activeElapsed >= 30000 : activeElapsed - captureStart >= CAPTURE_LIMIT_MS) {
          stopAll();
          setStatusMsg(captureStart === null ? 'Camera setup window ended. Reopen the camera to continue.' : 'Capture window ended. Review eligible evidence or retry.');
          return;
        }
        const frameId = hasVideoFrameCallback ? presentedFrames : v.currentTime;
        if (v.readyState >= 2 && frameId !== processedFrame) {
          processedFrame = frameId;
          const res = (() => {
            try {
              if (sampleContext && now - lastLightAt >= 500) {
                lastLightAt = now;
                sampleContext.drawImage(v, 0, 0, sampler.width, sampler.height);
                const pixels = sampleContext.getImageData(0, 0, sampler.width, sampler.height).data;
                let luminance = 0;
                for (let i = 0; i < pixels.length; i += 4) {
                  luminance += 0.2126 * pixels[i] + 0.7152 * pixels[i + 1] + 0.0722 * pixels[i + 2];
                }
                dim = luminance / (pixels.length / 4) < 40;
              }
              return detector.detectForVideo(v, now);
            }
            catch { stopAll(); resetCapture(); setIsError(true); setStatusMsg('Pose tracking failed. Retry capture.'); return null; }
          })();
          if (!res) return;
          lastFresh = performance.now();
          const rawPts = res.landmarks[0] ?? [];
          const normalized: NormalizedPoint[] = rawPts.map((pt) => ({
            x: pt.x,
            y: pt.y,
            z: pt.z,
            visibility: pt.visibility ?? 0,
          }));
          overlayPoints = smoothVisibleLandmarks(overlayPoints, normalized, now - overlayTime);
          overlayTime = now;
          if (canvasRef.current) drawPoseOverlay(canvasRef.current, v, overlayPoints);
          handleProcessedFrame(
            normalized,
            activeElapsed,
            (v.videoWidth || 640) / (v.videoHeight || 480),
            true,
            dim,
          );
        } else if (now - lastFresh > 2000) {
          stopAll();
          resetCapture();
          setIsError(true);
          setStatusMsg('Camera stopped delivering frames. Check the connection and retry capture.');
          return;
        }
        rafRef.current = requestAnimationFrame(tick);
      };
      rafRef.current = requestAnimationFrame(tick);
    } catch (err) {
      if (tok !== tokenRef.current) return;
      stopAll();
      setIsError(true);
      switch (err instanceof DOMException ? err.name : '') {
        case 'NotAllowedError':
          setStatusMsg('Camera permission denied. Allow camera access in browser site settings, then retry.');
          break;
        case 'NotFoundError':
          setStatusMsg('No camera found. Connect a webcam or check that your device camera is available, then retry.');
          break;
        case 'NotReadableError':
          setStatusMsg('The camera could not start. Close other apps using it, check the connection, then retry.');
          break;
        default:
          setStatusMsg('The camera or pose tracker could not start. Check your connection and retry.');
      }
    }
  }

  async function handleFinish() {
    if (diagnostic || finishing || !captureIsReviewable(framesRef.current, qualityRef.current)) return;
    if (mode === 'live' && (!allowLive || (requiresSession && !getToken?.()))) {
      stopAll();
      resetCapture();
      setStatusMsg('Your authenticated session ended. Return to screening before retrying.');
      return;
    }
    const captured = [...framesRef.current];
    const localFindings = [...findingsRef.current];
    const completedReps = repsRef.current;
    stopAll();

    const ac = new AbortController();
    abortRef.current = ac;
    setFinishing(true);
    const token = tokenRef.current;
    const quality = { ...qualityRef.current };
    const backend = mode === 'live' && requiresSession ? await analyzeCapturedBatch(sessionId, movement, view, captured, ac.signal, getToken).catch(() => null) : null;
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
    <section className="p3-screen p3-workbench" aria-label="Calibration and live assessment laboratory">
      <div className="p3-screen-head">
        <div>
          <span className="p3-cap p3-gold">{diagnostic ? 'Camera diagnostics' : 'Camera lab'}</span>
          <h1>{diagnostic ? 'Check your camera' : meta?.title ?? 'Assessment'}</h1>
          <p>
            {diagnostic
              ? 'Stand still. This local check displays landmarks and framing only. It creates no assessment record.'
              : movement === 'running' || movement === 'jump'
                ? 'Fit your full movement area in frame. Stand still to calibrate, then start capture before moving.'
                : 'Keep your entire body in frame. Tracking locks after 1.2 seconds of usable frames.'}
          </p>
        </div>
        {onChangeMovement && <button type="button" className="p3-btn" onClick={onChangeMovement}>← Change exercise</button>}
      </div>

      {diagnostic && (
        <label className="p3-check p3-panel p3-paper p3-camera-consent">
          <input type="checkbox" checked={consent} onChange={e => { stopAll(); resetCapture(); setConsent(e.target.checked); }} />
          <span>I consent to a camera setup check. Video and landmarks stay on this device.</span>
        </label>
      )}
      <div className="p3-lab-layout">
        <div className="p3-workbench-main">
          <div className="p3-viewport p3-paper">
            <div className="p3-viewport-head">
              <h2 className="p3-view-title"><ScanLine size={18} aria-hidden="true" /> {diagnostic ? 'Camera preview' : 'Movement preview'}</h2>
              <div className="p3-view-meta">
                <span className={`p3-pill ${mode === 'live' ? 'live' : ''}`}>
                  {mode === 'live' ? diagnostic ? 'SETUP CHECK' : 'LIVE CAMERA' : 'SYNTHETIC DEMO'}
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
              {mode === 'live' && running && <div className="p3-framing-guide" aria-hidden="true" />}
              {mode === 'live' && !running && (
                <div className="p3-camera-idle">
                  <VideoOff size={28} aria-hidden="true" />
                  <span>Camera is off</span>
                </div>
              )}
              <span className="p3-hud-tl">
                MODE: {mode.toUpperCase()} · {view.toUpperCase()} VIEW
              </span>
              <span className="p3-hud-br">
                {calibration.ready ? 'CALIBRATION: LOCKED' : running ? `CALIBRATING ${calibration.progress}%` : 'AWAITING CAPTURE'}
              </span>
            </div>

            <div className="p3-viewport-foot p3-camera-controls">
              {(allowLive || diagnostic) && <select
                aria-label="Camera selection"
                value={facing}
                disabled={running}
                onChange={(e) =>
                  setFacing(e.target.value === 'environment' ? 'environment' : 'user')
                }
                className="p3-camera-select"
              >
                <option value="user">Front / Webcam</option>
                <option value="environment">Rear Camera</option>
              </select>}
              {canSimulate && <button
                type="button"
                className="p3-btn primary"
                disabled={running || finishing}
                onClick={startSynthetic}
              >
                {framesCount ? 'Retry Synthetic Squat' : 'Play Synthetic Squat'}
              </button>}
              {(allowLive || diagnostic) && <button
                type="button"
                className="p3-btn primary"
                disabled={running || finishing || (diagnostic && !consent)}
                onClick={startLiveCamera}
              >
                {isError ? 'Retry Camera' : 'Enable Live Camera'}
              </button>}
              {allowLive && running && !capturing && (
                <button type="button" className="p3-btn primary" disabled={!calibration.ready || paused} onClick={() => {
                  if (!calRef.current.ready || (requiresSession && !getToken?.())) return;
                  captureStartRef.current = liveClockRef.current;
                  setCapturing(true);
                  setStatusMsg('Capture started. Stop immediately if you experience discomfort.');
                  if (voiceRef.current) emitVoiceCue(meta?.cueId ?? 'assessment.squat.start', 'Capture started.');
                }}>
                  Start Capture
                </button>
              )}
              <button
                type="button"
                className="p3-btn"
                disabled={!running || (mode === 'live' && !cameraReady)}
                onClick={() => {
                  const next = !paused;
                  pausedRef.current = next;
                  calRef.current = { since: null, last: null, ready: false, progress: 0 };
                  setCalibration(calRef.current);
                  cycleRef.current = null;
                  filterRef.current = { value: null, at: 0 };
                  stopVoiceCues();
                  setKneeAngle(null);
                  setLiveMotion(null);
                  setPaused(next);
                }}
              >
                {paused ? 'Resume' : 'Pause'}
              </button>
              <button type="button" className="p3-btn" disabled={!running} onClick={() => {
                stopAll();
                setStatusMsg('Capture stopped. Review eligible evidence or retry.');
              }}>
                {mode === 'live' && !cameraReady ? 'Cancel camera startup' : 'Stop'}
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
                {diagnostic ? 'Exit Camera Check' : 'Discomfort Stop'}
              </button>
            </div>
          </div>

          <div className="p3-panel p3-paper p3-capture-summary" data-error={isError}>
            <div role="status">
              <h2>Capture status</h2>
              <p>{statusMsg}</p>
              {framesCount > 0 && !reviewable && <p>Evidence requires at least one second of retained frames and 65% accepted tracking.</p>}
            </div>
            {!diagnostic && (
              <button type="button" className="p3-btn primary" disabled={finishing || !reviewable} onClick={handleFinish}>
                {finishing ? 'Analyzing captured landmarks…' : 'Finish & View Evidence'} <ArrowRight size={16} aria-hidden="true" />
              </button>
            )}
          </div>
        </div>

        <aside className="p3-workbench-aside" aria-label="Capture details">
          <div className="p3-panel p3-paper">
            <h2>Framing and tracking</h2>
            <div className="p3-calibration-label">
              <strong>
                {guidance || (calibration.ready
                  ? 'Calibrated · Tracking Locked'
                  : mode === 'live' && running && !cameraReady
                    ? 'Starting camera…'
                    : (inspection.usable
                    ? 'Hold steady to calibrate…'
                    : running ? 'Reposition camera — joints clipped' : 'Waiting for capture'))}
              </strong>
              <span className="p3-mono">{calibration.progress}%</span>
            </div>
            <div className="p3-cal-bar" role="progressbar" aria-label="Camera calibration" aria-valuenow={calibration.progress} aria-valuemin={0} aria-valuemax={100}>
              <div
                className={`p3-cal-fill ${calibration.ready ? 'ready' : ''}`}
                style={{ width: `${calibration.progress}%` }}
              />
            </div>

            <p className="p3-position">{view === 'side' ? 'Side view. Place the camera at hip height and face across the frame.' : 'Front view. Face the lens with both legs fully visible.'}</p>
            {(movement === 'running' || movement === 'jump') && <p>{meta?.preparation}</p>}
            {mode === 'live' && <p>Orientation estimate: {orientation}.</p>}
            {!diagnostic && (movement === 'running' || movement === 'jump') && (
              <div className="p3-metrics-grid">
                {view === 'side' && <>
                  <div className="p3-metric-box"><span>Left knee angle</span><strong>{liveMotion?.left_knee_degrees == null ? '—' : `${liveMotion.left_knee_degrees}°`}</strong></div>
                  <div className="p3-metric-box"><span>Right knee angle</span><strong>{liveMotion?.right_knee_degrees == null ? '—' : `${liveMotion.right_knee_degrees}°`}</strong></div>
                </>}
                {movement === 'jump' && <div className="p3-metric-box">
                  <span>Hip position from bottom of frame</span><strong>{liveMotion?.hip_height_pct == null ? '—' : `${liveMotion.hip_height_pct.toFixed(1)}%`}</strong>
                </div>}
                {movement === 'jump' && view === 'front' && <div className="p3-metric-box">
                  <span>Knee spacing in frame</span><strong>{liveMotion?.knee_spacing_pct == null ? '—' : `${liveMotion.knee_spacing_pct.toFixed(1)}%`}</strong>
                </div>}
                <div className="p3-metric-box"><span>Frames</span><strong>{framesCount}</strong></div>
              </div>
            )}
            {!diagnostic && movement !== 'running' && movement !== 'jump' && <div className="p3-metrics-grid">
              <div className="p3-metric-box">
                <span>Projected Knee</span>
                <strong>{kneeAngle === null ? '—' : `${kneeAngle}°`}</strong>
              </div>
              <div className="p3-metric-box">
                <span>Repetitions</span>
                <strong>{movement === 'squat' && view === 'side' ? reps : '—'}</strong>
              </div>
              <div className="p3-metric-box">
                <span>Phase</span>
                <strong style={{ fontSize: 18 }}>{phase}</strong>
              </div>
              <div className="p3-metric-box">
                <span>Frames</span>
                <strong>{framesCount}</strong>
              </div>
            </div>}
            {!diagnostic && captureQuality !== null && <p>{captureQuality}% of observed frames accepted</p>}
            <span className="p3-cap">Joint Visibility</span>
            <div className="p3-joint-list">
              {inspection.joints.map((j) => (
                <div key={j.id} className={`p3-joint-pill ${j.visible ? 'ok' : 'bad'}`}>
                  {j.visible ? '✓' : '○'} {j.label} · {Math.round(j.quality * 100)}%
                </div>
              ))}
            </div>
          </div>

          {!diagnostic && <div className="p3-panel p3-paper">
            <h2>Observations</h2>
            <div className="p3-observation-list">
              {findings.length === 0
                ? movement === 'running' || movement === 'jump'
                  ? 'Finish capture to review the measurements and their timestamps.'
                  : 'No observations yet. Start capture to analyze motion.'
                : findings.slice(-3).map((f, idx) => (
                    <div key={idx}>
                      <span className="p3-gold p3-mono">
                        {(f.timestamp_ms / 1000).toFixed(1)}s
                      </span>{' '}
                      · {f.message}
                    </div>
                  ))}
            </div>
            {allowLive && <label className="p3-check" style={{ marginTop: 10 }}>
              <input
                type="checkbox"
                checked={voiceEnabled}
                onChange={(e) => {
                  voiceRef.current = e.target.checked;
                  setVoiceEnabled(e.target.checked);
                  if (!e.target.checked) stopVoiceCues();
                }}
              />
              <span>Enable spoken coaching cues</span>
            </label>}
          </div>}
        </aside>
      </div>
    </section>
  );
}
