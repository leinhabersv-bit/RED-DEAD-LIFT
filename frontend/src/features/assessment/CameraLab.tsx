import { useCallback, useEffect, useRef, useState } from 'react';
import { ArrowRight, ScanLine, VideoOff } from 'lucide-react';
import type { PoseLandmarker } from '@mediapipe/tasks-vision';
import type { Movement } from '../../types/contracts.ts';
import { measureCapturedBatch, emitVoiceCue, stopVoiceCues, type TokenProvider } from './p3Api.ts';
import {
  appendReplay,
  CAPTURE_LIMIT_MS,
  captureIsReviewable,
  captureQualityPercent,
  estimateKneeAnglePreview,
  inspectCapture,
  inspectPosition,
  MOVEMENTS_META,
  nextCalibration,
  smoothVisibleLandmarks,
} from './p3Logic.ts';
import type {
  CalibrationState,
  CaptureInspection,
  CompletedAssessment,
  LocalFrame,
  LocalView,
  NormalizedPoint,
} from './p3Types.ts';
import { drawPoseOverlay, loadPoseLandmarker } from './pose.ts';

interface CameraLabProps {
  allowLive: boolean;
  requiresSession?: boolean;
  onChangeMovement?: () => void;
  onContinueToScreening?: () => void;
  diagnostic?: boolean;
  getToken?: TokenProvider;
  movement: Movement;
  view: LocalView;
  onPainStop: () => void;
  onComplete: (result: CompletedAssessment) => void;
}

export function CameraLab({
  allowLive,
  requiresSession = false,
  onChangeMovement,
  onContinueToScreening,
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
  const [cameraReady, setCameraReady] = useState(false);
  const [demoActive, setDemoActive] = useState(false);
  const demoActiveRef = useRef(false);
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
  const [elapsedSec, setElapsedSec] = useState(0);
  const [framesCount, setFramesCount] = useState(0);
  const [captureQuality, setCaptureQuality] = useState<number | null>(null);
  const [reviewable, setReviewable] = useState(false);
  const [previewAngle, setPreviewAngle] = useState<number | null>(null);
  const [perfTelemetry, setPerfTelemetry] = useState<{ fps: number; inferMs: number } | null>(null);
  const [statusMsg, setStatusMsg] = useState(
    diagnostic ? 'Grant consent to check your camera and landmark visibility.' : 'Enable the camera when you are ready to calibrate.',
  );
  const [isError, setIsError] = useState(false);

  const startupTimer = useRef<number | undefined>(undefined);
  const framesRef = useRef<LocalFrame[]>([]);
  const calRef = useRef<CalibrationState>({ since: null, last: null, ready: false, progress: 0 });
  const lastSampleAtRef = useRef(0);
  const lastHudSyncRef = useRef(0);
  const perfStatsRef = useRef({ lastFrameMs: 0, emaDeltaMs: 0, emaInferMs: 0 });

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
    setDemoActive(false);
    demoActiveRef.current = false;
    captureStartRef.current = null;
    setCapturing(false);
    setFinishing(false);
    setPaused(false);
    const canvas = canvasRef.current;
    if (canvas) canvas.getContext('2d')?.clearRect(0, 0, canvas.width, canvas.height);
    pausedRef.current = false;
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
    qualityRef.current = { observed: 0, accepted: 0 };
    sideRef.current = null;
    setInspection(inspectCapture([], view));
    calRef.current = { since: null, last: null, ready: false, progress: 0 };
    lastSampleAtRef.current = 0;
    setGuidance('');
    setOrientation('unknown');
    setCalibration(calRef.current);
    setElapsedSec(0);
    setFramesCount(0);
    setCaptureQuality(null);
    setReviewable(false);
    setPreviewAngle(null);
    setPerfTelemetry(null);
    lastHudSyncRef.current = 0;
    perfStatsRef.current = { lastFrameMs: 0, emaDeltaMs: 0, emaInferMs: 0 };
    setIsError(false);
  }

  function handleProcessedFrame(
    pts: NormalizedPoint[],
    elapsedMs: number,
    aspect: number,
    dim: boolean,
    inferMs = 0,
  ) {
    const nowWall = performance.now();
    const ps = perfStatsRef.current;
    if (ps.lastFrameMs > 0) {
      const dt = Math.max(8, nowWall - ps.lastFrameMs);
      ps.emaDeltaMs = ps.emaDeltaMs ? ps.emaDeltaMs * 0.8 + dt * 0.2 : dt;
    }
    ps.lastFrameMs = nowWall;
    if (inferMs > 0) {
      ps.emaInferMs = ps.emaInferMs ? ps.emaInferMs * 0.8 + inferMs * 0.2 : inferMs;
    }

    const dynamicCapture = movement === 'running' || movement === 'jump';
    const insp = inspectCapture(pts, view, dynamicCapture ? null : sideRef.current);
    const position = inspectPosition(pts, view, aspect);
    const issue = dim ? 'Too dark for reliable tracking. Light yourself from the camera side.' : position.guidance;
    const captureStart = captureStartRef.current;
    const prevReady = calRef.current.ready;
    const nextCal = dynamicCapture && captureStart !== null && calRef.current.ready
      ? calRef.current
      : nextCalibration(calRef.current, elapsedMs, issue ? 0 : insp.quality);
    const accepted = nextCal.ready && !issue && insp.usable;
    if (nextCal.ready && insp.side && sideRef.current === null) sideRef.current = insp.side;
    calRef.current = nextCal;

    let nextReviewable = false;
    let captureElapsed = 0;
    if (!diagnostic && captureStart !== null) {
      qualityRef.current.observed += 1;
      captureElapsed = elapsedMs - captureStart;
      if (accepted) qualityRef.current.accepted += 1;
      if (accepted && captureElapsed - lastSampleAtRef.current >= 80) {
        lastSampleAtRef.current = captureElapsed;
        framesRef.current = appendReplay(framesRef.current, {
          timestamp_ms: Math.round(captureElapsed),
          capturedAt: new Date().toISOString(),
          landmarks: pts,
          aspect,
          angle: null,
          phase: 'UNKNOWN',
        });
      }
      nextReviewable = captureIsReviewable(framesRef.current, qualityRef.current);
    }

    // Throttle React HUD state updates to ~5 Hz unless calibration/reviewable state transitions
    const stateTransitioned = prevReady !== nextCal.ready || nextReviewable !== reviewable;
    if (!stateTransitioned && nowWall - lastHudSyncRef.current < 200) {
      return;
    }
    lastHudSyncRef.current = nowWall;

    setInspection(insp);
    setGuidance(issue ?? (!insp.usable ? 'Keep every listed joint fully visible and inside the frame.' : ''));
    setOrientation(position.orientation);
    setCalibration(nextCal);
    setPreviewAngle(
      nextCal.ready && !issue
        ? estimateKneeAnglePreview(pts, view, aspect, sideRef.current)
        : null,
    );
    if (ps.emaDeltaMs > 0) {
      setPerfTelemetry({
        fps: Math.min(60, Math.round(1000 / ps.emaDeltaMs)),
        inferMs: Math.round(ps.emaInferMs),
      });
    }
    if (diagnostic || captureStart === null) return;

    setElapsedSec(Math.floor(captureElapsed / 1000));
    setFramesCount(framesRef.current.length);
    setCaptureQuality(captureQualityPercent(qualityRef.current.observed, qualityRef.current.accepted));
    setReviewable(nextReviewable);
  }

  async function startLiveCamera() {
    if (finishing || (diagnostic ? !consent : !allowLive || (requiresSession && !getToken?.()))) return;
    stopAll();
    resetCapture();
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
              const t0 = performance.now();
              const out = detector.detectForVideo(v, now);
              return { out, inferMs: performance.now() - t0 };
            }
            catch { stopAll(); resetCapture(); setIsError(true); setStatusMsg('Pose tracking failed. Retry capture.'); return null; }
          })();
          if (!res) return;
          lastFresh = performance.now();
          const rawPts = res.out.landmarks[0] ?? [];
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
            dim,
            res.inferMs,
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

  function startSyntheticDemo() {
    if (finishing) return;
    stopAll();
    resetCapture();
    setDemoActive(true);
    demoActiveRef.current = true;
    setRunning(true);
    setCameraReady(true);
    setStatusMsg('SYNTHETIC DEMO: Simulating 2 controlled squat repetitions for pipeline verification.');
    const tok = tokenRef.current;
    const startMs = performance.now();
    let lastDraw = 0;

    const samplePose = (tSec: number): NormalizedPoint[] => {
      const cycle = (1 - Math.cos(((tSec % 3) * 2 * Math.PI) / 3)) / 2;
      const pts: NormalizedPoint[] = Array.from({ length: 33 }, () => ({ x: 0, y: 0, z: 0, visibility: 0 }));
      const set = (i: number, x: number, y: number) => { pts[i] = { x: x / 400, y: y / 250, z: 0, visibility: 0.96 }; };
      const hx = 194 - 44 * cycle, hy = 122 + 44 * cycle;
      const kx = 207 + 38 * cycle, ky = 178 + 10 * cycle;
      const coords: Array<[number, number, number]> = [
        [0, hx + 22 * cycle, hy - 88 + 14 * cycle],
        [11, hx + 14 * cycle, hy - 62], [12, hx + 22 * cycle, hy - 60],
        [13, hx + 44 * cycle, hy - 48], [14, hx + 50 * cycle, hy - 46],
        [15, hx + 80 * cycle, hy - 42], [16, hx + 86 * cycle, hy - 40],
        [23, hx, hy], [24, hx + 8, hy + 2],
        [25, kx, ky], [26, kx + 8, ky + 2],
        [27, 206, 226], [28, 214, 226],
        [31, 231, 230], [32, 239, 230],
      ];
      coords.forEach(([i, x, y]) => set(i, x, y));
      return pts;
    };

    const links: Array<[number, number]> = [[11,12],[11,13],[13,15],[12,14],[14,16],[11,23],[12,24],[23,24],[23,25],[25,27],[27,31],[24,26],[26,28],[28,32],[0,11],[0,12]];

    const tick = (now: number) => {
      if (tok !== tokenRef.current) return;
      if (!pausedRef.current && now - lastDraw >= 60) {
        lastDraw = now;
        const elapsed = now - startMs;
        const pts = samplePose(elapsed / 1000);
        const canvas = canvasRef.current;
        if (canvas) {
          if (canvas.width !== 640 || canvas.height !== 400) { canvas.width = 640; canvas.height = 400; }
          const ctx = canvas.getContext('2d');
          if (ctx) {
            ctx.clearRect(0, 0, canvas.width, canvas.height);
            ctx.strokeStyle = '#FFB900';
            ctx.lineWidth = 3;
            for (const [a, b] of links) {
              if (pts[a]?.visibility >= 0.6 && pts[b]?.visibility >= 0.6) {
                ctx.beginPath();
                ctx.moveTo(pts[a].x * canvas.width, pts[a].y * canvas.height);
                ctx.lineTo(pts[b].x * canvas.width, pts[b].y * canvas.height);
                ctx.stroke();
              }
            }
            ctx.fillStyle = '#F4EDE0';
            for (const pt of pts) {
              if (pt.visibility >= 0.6) {
                ctx.beginPath();
                ctx.arc(pt.x * canvas.width, pt.y * canvas.height, 4, 0, Math.PI * 2);
                ctx.fill();
              }
            }
          }
        }
        handleProcessedFrame(pts, elapsed, 400 / 250, false);
        if (calRef.current.ready && captureStartRef.current === null) {
          captureStartRef.current = elapsed;
          setCapturing(true);
        }
        if (elapsed >= 7500) {
          stopAll();
          setStatusMsg('Synthetic squat demo complete. Select Finish & View Evidence.');
          return;
        }
      }
      rafRef.current = requestAnimationFrame(tick);
    };
    rafRef.current = requestAnimationFrame(tick);
  }

  async function handleFinish() {
    if (diagnostic || finishing || abortRef.current || !captureIsReviewable(framesRef.current, qualityRef.current)) return;
    if (!demoActiveRef.current && (!allowLive || (requiresSession && !getToken?.()))) {
      stopAll();
      resetCapture();
      setStatusMsg('Your authenticated session ended. Return to screening before retrying.');
      return;
    }
    const captured = [...framesRef.current];
    stopAll();
    const request = new AbortController();
    abortRef.current = request;
    setFinishing(true);
    setIsError(false);
    setStatusMsg('Sending the captured joint coordinates to calculate your measurements.');
    try {
      const measurements = await measureCapturedBatch(movement, view, captured, request.signal);
      if (request.signal.aborted) return;
      onComplete({
        movement,
        view,
        reps: measurements.repetition_timestamps_ms.length,
        frames: captured.map((frame, index) => ({ ...frame, angle: measurements.samples[index].values.knee_angle })),
        findings: measurements.repetition_timestamps_ms.map((timestamp_ms, index) => ({
          timestamp_ms, code: 'REP_COMPLETE', message: `Squat ${index + 1}: return to standing observed.`,
        })),
        measurements,
        captureQuality: { ...qualityRef.current },
      });
    } catch {
      if (!request.signal.aborted) {
        setIsError(true);
        setStatusMsg('The server could not calculate measurements. Your capture is still available. Retry analysis.');
      }
    } finally {
      if (abortRef.current === request) {
        abortRef.current = null;
        setFinishing(false);
      }
    }
  }

  const mm = String(Math.floor(elapsedSec / 60)).padStart(2, '0');
  const ss = String(elapsedSec % 60).padStart(2, '0');
  const captureHint = reviewable
    ? 'Ready for server analysis. Select Finish & View Evidence when you are done.'
    : capturing || framesCount > 0
      ? `${framesCount} of at least 12 usable frames${captureQuality === null ? '' : ` · ${captureQuality}% tracking accepted`}. Keep your whole body visible for at least one second. Analysis requires at least 65% accepted tracking.`
      : running
        ? 'Stand in the recommended view until calibration locks. Then select Start Capture.'
        : 'Enable the camera to begin calibration.';

  const modeKind = diagnostic ? 'setup' : demoActive ? 'demo' : 'live';
  const framingLabel = calibration.ready
    ? 'Locked'
    : running
      ? inspection.usable
        ? 'Hold steady'
        : 'Adjust'
      : 'Standby';
  const activeSideLabel = running && inspection.usable && inspection.side ? inspection.side.toUpperCase() : '—';
  const retainedFramesLabel = diagnostic ? 'N/A' : String(framesCount);
  const qualityLabel = diagnostic
    ? 'N/A'
    : captureQuality !== null
      ? `${captureQuality}%`
      : running
        ? `${Math.round(inspection.quality * 100)}%`
        : '—';

  return (
    <section className="p3-screen p3-workbench" aria-label="Calibration and live assessment laboratory">
      <div className="p3-screen-head">
        <div>
          <span className="p3-cap p3-gold">{diagnostic ? 'Camera diagnostics' : 'Camera lab'}</span>
          <h1>{diagnostic ? 'Check your camera' : meta?.title ?? 'Assessment'}</h1>
          <p>
            {diagnostic
              ? 'Check that the preview follows you. When you’re ready, continue to safety screening to start an assessment.'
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
          <div className="p3-viewport p3-paper" data-mode={modeKind}>
            <div className="p3-viewport-head">
              <h2 className="p3-view-title"><ScanLine size={18} aria-hidden="true" /> {diagnostic ? 'Camera preview' : 'Movement preview'}</h2>
              <div className="p3-view-meta">
                <span className={`p3-pill ${modeKind}`}>
                  {diagnostic ? 'SETUP CHECK' : demoActive ? 'SYNTHETIC DEMO' : 'LIVE CAMERA'}
                </span>
                <span className="p3-mono p3-timer-pill">
                  {mm}:{ss}
                </span>
              </div>
            </div>

            <div className="p3-stage">
              <video ref={videoRef} muted playsInline />
              <canvas ref={canvasRef} />
              {running && <div className="p3-framing-guide" aria-hidden="true" />}
              {!running && (
                <div className="p3-camera-idle">
                  <VideoOff size={28} aria-hidden="true" />
                  <span>Camera is off</span>
                </div>
              )}
              <span className="p3-hud-tl">
                {diagnostic ? 'CHECK' : demoActive ? 'DEMO' : running ? 'LIVE' : 'STANDBY'} · {view.toUpperCase()} VIEW
                {perfTelemetry ? ` · ${perfTelemetry.fps} FPS` : ''}
                {perfTelemetry && perfTelemetry.inferMs > 0 ? ` (${perfTelemetry.inferMs}ms)` : ''}
              </span>
              <span className="p3-hud-br">
                {calibration.ready ? 'CALIBRATION: LOCKED' : running ? `CALIBRATING ${calibration.progress}%` : 'AWAITING CAPTURE'}
              </span>
            </div>

            <div className="p3-telemetry-bar" data-mode={modeKind} aria-label="Live capture telemetry">
              <div className="p3-telemetry-cell">
                <span className="p3-cap">Framing</span>
                <strong>{framingLabel}</strong>
              </div>
              <div className="p3-telemetry-cell">
                <span className="p3-cap">Active Side</span>
                <strong>{activeSideLabel}</strong>
              </div>
              <div className="p3-telemetry-cell">
                <span className="p3-cap">{view === 'side' ? 'Live Knee Preview' : 'Retained Frames'}</span>
                <strong className="p3-mono">
                  {view === 'side'
                    ? (previewAngle !== null ? `${previewAngle}°` : retainedFramesLabel)
                    : retainedFramesLabel}
                </strong>
              </div>
              <div className="p3-telemetry-cell">
                <span className="p3-cap">Quality / Frames</span>
                <strong className="p3-mono">{qualityLabel} · {retainedFramesLabel}</strong>
              </div>
            </div>

            <div className="p3-viewport-foot p3-camera-controls">
              <div className="p3-controls-group">
                {!running && (allowLive || diagnostic) && (
                  <select
                    aria-label="Camera selection"
                    value={facing}
                    disabled={finishing}
                    onChange={(e) =>
                      setFacing(e.target.value === 'environment' ? 'environment' : 'user')
                    }
                    className="p3-camera-select"
                  >
                    <option value="user">Front / Webcam</option>
                    <option value="environment">Rear Camera</option>
                  </select>
                )}
                {!running && (allowLive || diagnostic) && (
                  <button
                    type="button"
                    className="p3-btn primary"
                    disabled={finishing || (diagnostic && !consent)}
                    onClick={startLiveCamera}
                  >
                    {framesCount > 0 && !reviewable ? 'Retry capture' : isError ? 'Retry Camera' : 'Enable Live Camera'}
                  </button>
                )}
                {!running && (!diagnostic || consent) && (
                  <button
                    type="button"
                    className="p3-btn"
                    disabled={finishing}
                    onClick={startSyntheticDemo}
                  >
                    {diagnostic ? 'Test Synthetic Framing' : 'Run Synthetic Squat Demo'}
                  </button>
                )}
                {running && allowLive && !capturing && (
                  <button
                    type="button"
                    className="p3-btn primary"
                    disabled={!calibration.ready || paused}
                    onClick={() => {
                      if (!calRef.current.ready || (requiresSession && !getToken?.())) return;
                      captureStartRef.current = liveClockRef.current;
                      setCapturing(true);
                      setStatusMsg('Capture started. Stop immediately if you experience discomfort.');
                      if (voiceRef.current) emitVoiceCue(meta?.cueId ?? 'assessment.squat.start', 'Capture started.');
                    }}
                  >
                    Start Capture
                  </button>
                )}
                {running && cameraReady && (
                  <button
                    type="button"
                    className="p3-btn"
                    onClick={() => {
                      const next = !paused;
                      pausedRef.current = next;
                      calRef.current = { since: null, last: null, ready: false, progress: 0 };
                      setCalibration(calRef.current);
                      stopVoiceCues();
                      setPaused(next);
                    }}
                  >
                    {paused ? 'Resume' : 'Pause'}
                  </button>
                )}
                {running && (
                  <button
                    type="button"
                    className="p3-btn"
                    onClick={() => {
                      stopAll();
                      setStatusMsg(diagnostic ? 'Camera preview stopped.' : reviewable ? 'Capture stopped. Your evidence is ready.' : 'Capture stopped before enough usable frames were retained. Retry capture when you are ready.');
                    }}
                  >
                    {!cameraReady ? 'Cancel startup' : 'Stop'}
                  </button>
                )}
              </div>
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
              {!diagnostic && !finishing && !isError && <p>{captureHint}</p>}
            </div>
            {diagnostic && onContinueToScreening && (
              <button type="button" className="p3-btn primary" onClick={() => {
                stopAll();
                onContinueToScreening();
              }}>
                Continue to safety screening <ArrowRight size={16} aria-hidden="true" />
              </button>
            )}
            {!diagnostic && (
              <button type="button" className="p3-btn primary" disabled={finishing || !reviewable} onClick={handleFinish}>
                {finishing ? 'Analyzing captured landmarks…' : isError ? 'Retry analysis' : 'Finish & View Evidence'} <ArrowRight size={16} aria-hidden="true" />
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
                  : running && !cameraReady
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
                style={{ transform: `scaleX(${calibration.progress / 100})` }}
              />
            </div>

            <p className="p3-position">{view === 'side' ? 'Side view. Place the camera at hip height and face across the frame.' : 'Front view. Face the lens with both legs fully visible.'}</p>
            {(movement === 'running' || movement === 'jump') && <p>{meta?.preparation}</p>}
            <p>Orientation estimate: {orientation}.</p>
            {!diagnostic && <p>{framesCount} frames retained. Measurements appear after server analysis.</p>}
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
            <h2>Capture cues</h2>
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
