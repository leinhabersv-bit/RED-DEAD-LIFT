import { useCallback, useEffect, useRef, useState } from 'react';
import { ArrowRight, Loader2, ScanLine, VideoOff, Volume2, VolumeX } from 'lucide-react';
import type { PoseLandmarker } from '@mediapipe/tasks-vision';
import type { Movement } from '../../types/contracts.ts';
import {
  getPreferredVoiceName,
  isVoiceSpeaking,
  listCoachVoices,
  primeVoiceSynthesis,
  setPreferredVoiceName,
} from '../voice/voicePlayer.ts';
import { measureCapturedBatch, emitVoiceCue, stopVoiceCues, type TokenProvider } from './p3Api.ts';
import {
  appendReplay,
  assignSquatFramePhases,
  buildRepCoachCue,
  CAPTURE_LIMIT_MS,
  captureIsReviewable,
  captureCountdown,
  captureBoundary,
  detectApproachingCamera,
  estimateStandingHeight,
  isActiveFrameAcceptable,
  liveSquatStage,
  returnedToStart,
  reviewBlocker,
  motionCue,
  captureQualityPercent,
  estimateKneeAnglePreview,
  inspectCapture,
  inspectPosition,
  MOVEMENTS_META,
  nextCalibration,
  smoothVisibleLandmarks,
  trimTrailingApproachFrames,
  type LiveSquatProgress,
} from './p3Logic.ts';
import type {
  CalibrationState,
  CaptureInspection,
  CompletedAssessment,
  LocalFrame,
  LocalView,
  NormalizedPoint,
} from './p3Types.ts';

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

export function CameraLab(props: CameraLabProps) {
  // Unmount the capture and release its evidence as soon as permission is lost.
  if (!props.diagnostic && !props.allowLive) {
    return <section className="p3-panel p3-paper">
      <p role="alert">Camera access ended. Return to screening or restore your signed-in session.</p>
      <button type="button" className="p3-btn" onClick={props.onChangeMovement}>Return to exercises</button>
    </section>;
  }
  return <CameraCapture {...props} />;
}

function CameraCapture({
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
  const armedRef = useRef<{ since: number | null; requestedAt: number | null } | null>(null);
  const [armed, setArmed] = useState(false);
  const [countdown, setCountdown] = useState<number | null>(null);

  function cancelStart() {
    armedRef.current = null;
    setArmed(false);
    setCountdown(null);
  }
  const [finishing, setFinishing] = useState(false);
  const qualityRef = useRef({ observed: 0, accepted: 0 });
  const sideRef = useRef<'left' | 'right' | null>(null);
  const [cameraReady, setCameraReady] = useState(false);
  const [paused, setPaused] = useState(false);
  const [autoPaused, setAutoPaused] = useState(false);
  const pausedRef = useRef(false);
  const [facing, setFacing] = useState<'user' | 'environment'>('user');
  const [voiceEnabled, setVoiceEnabled] = useState(true);
  const voiceRef = useRef(true);
  const autoEndRef = useRef(false);
  const lastCountdownSpokenRef = useRef<number | null>(null);
  const lastGuidanceSpokenRef = useRef<{ text: string; at: number }>({ text: '', at: 0 });
  const lastSquatStageSpokenRef = useRef<string>('');
  const lastRepCountSpokenRef = useRef(0);
  const lastRepActivityAtRef = useRef(0);
  const idleNudgeSpokenForRepRef = useRef(-1);
  const squatCompleteAtRef = useRef<number | null>(null);
  const [availableVoices, setAvailableVoices] = useState<string[]>([]);
  const [selectedVoice, setSelectedVoice] = useState<string>(() => getPreferredVoiceName() ?? '');

  useEffect(() => {
    primeVoiceSynthesis();
    const syncVoices = () => {
      const names = listCoachVoices('en').slice(0, 12).map((v) => v.name);
      setAvailableVoices(names);
    };
    syncVoices();
    if (typeof window !== 'undefined' && 'speechSynthesis' in window && 'addEventListener' in window.speechSynthesis) {
      window.speechSynthesis.addEventListener('voiceschanged', syncVoices);
      return () => window.speechSynthesis.removeEventListener('voiceschanged', syncVoices);
    }
    return undefined;
  }, []);
  const countdownGraceUntilRef = useRef<number | null>(null);
  const standingHeightRef = useRef<number | null>(null);
  const approachSinceRef = useRef<number | null>(null);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const recordedChunksRef = useRef<Blob[]>([]);
  const [squatProgress, setSquatProgress] = useState<LiveSquatProgress | null>(null);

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
  const [progressHint, setProgressHint] = useState('');
  const [motion, setMotion] = useState('');
  const [reviewable, setReviewable] = useState(false);
  const gapRef = useRef<{ since: number; missed: number } | null>(null);
  const [autoEnd, setAutoEnd] = useState(false);
  const reviewableRef = useRef(false);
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

  const discardLocalRecorder = useCallback(() => {
    const rec = recorderRef.current;
    recorderRef.current = null;
    if (rec && rec.state !== 'inactive') {
      try {
        rec.ondataavailable = null;
        rec.onstop = null;
        rec.stop();
      } catch {
        // Ignore recorder shutdown errors.
      }
    }
    recordedChunksRef.current = [];
  }, []);

  const startLocalRecorder = useCallback(() => {
    discardLocalRecorder();
    const stream = streamRef.current;
    if (!stream || typeof MediaRecorder === 'undefined') return;
    try {
      const mimeTypes = ['video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm', 'video/mp4'];
      const mimeType = mimeTypes.find((type) => MediaRecorder.isTypeSupported?.(type));
      const recorder = mimeType ? new MediaRecorder(stream, { mimeType }) : new MediaRecorder(stream);
      recordedChunksRef.current = [];
      recorder.ondataavailable = (event) => {
        if (event.data && event.data.size > 0) recordedChunksRef.current.push(event.data);
      };
      recorder.start(250);
      recorderRef.current = recorder;
    } catch {
      recorderRef.current = null;
      recordedChunksRef.current = [];
    }
  }, [discardLocalRecorder]);

  const finalizeLocalVideoUrl = useCallback(async (): Promise<string | null> => {
    const rec = recorderRef.current;
    recorderRef.current = null;
    if (rec && rec.state !== 'inactive') {
      await new Promise<void>((resolve) => {
        const timer = window.setTimeout(resolve, 600);
        rec.onstop = () => {
          window.clearTimeout(timer);
          resolve();
        };
        try {
          if (rec.state === 'paused') rec.resume();
          rec.stop();
        } catch {
          window.clearTimeout(timer);
          resolve();
        }
      });
    }
    const chunks = recordedChunksRef.current;
    recordedChunksRef.current = [];
    if (!chunks.length || typeof URL.createObjectURL !== 'function') return null;
    try {
      const blob = new Blob(chunks, { type: chunks[0]?.type || 'video/webm' });
      return blob.size > 0 ? URL.createObjectURL(blob) : null;
    } catch {
      return null;
    }
  }, []);

  const stopAll = useCallback((preserveRecorder = false) => {
    tokenRef.current += 1;
    window.clearTimeout(startupTimer.current);
    cancelAnimationFrame(rafRef.current);
    abortRef.current?.abort();
    abortRef.current = null;
    if (!preserveRecorder) discardLocalRecorder();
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
    cancelStart();
    captureStartRef.current = null;
    gapRef.current = null;
    standingHeightRef.current = null;
    approachSinceRef.current = null;
    setCapturing(false);
    setFinishing(false);
    setPaused(false);
    setAutoPaused(false);
    calRef.current = { since: null, last: null, ready: false, progress: 0 };
    setCalibration(calRef.current);
    setPreviewAngle(null);
    setPerfTelemetry(null);
    setSquatProgress(null);
    lastCountdownSpokenRef.current = null;
    lastGuidanceSpokenRef.current = { text: '', at: 0 };
    lastSquatStageSpokenRef.current = '';
    lastRepCountSpokenRef.current = 0;
    squatCompleteAtRef.current = null;
    countdownGraceUntilRef.current = null;
    const eligible = captureIsReviewable(framesRef.current, qualityRef.current);
    reviewableRef.current = eligible;
    setReviewable(eligible);
    setFramesCount(framesRef.current.length);
    setCaptureQuality(captureQualityPercent(qualityRef.current.observed, qualityRef.current.accepted));
    const canvas = canvasRef.current;
    if (canvas) canvas.getContext('2d')?.clearRect(0, 0, canvas.width, canvas.height);
    pausedRef.current = false;
    stopVoiceCues();
  }, [discardLocalRecorder]);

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
      framesRef.current = [];
      qualityRef.current = { observed: 0, accepted: 0 };
      stopAll();
    };
  }, [stopAll]);

  function pauseActiveCapture(statusText: string, spokenText: string, byApproach: boolean) {
    pausedRef.current = true;
    approachSinceRef.current = null;
    gapRef.current = null;
    if (recorderRef.current?.state === 'recording') {
      try {
        recorderRef.current.pause();
      } catch {
        // Ignore recorder pause error.
      }
    }
    if (byApproach && framesRef.current.length > 14) {
      framesRef.current = trimTrailingApproachFrames(framesRef.current, 650);
    }
    const eligible = captureIsReviewable(framesRef.current, qualityRef.current);
    reviewableRef.current = eligible;
    setReviewable(eligible);
    setFramesCount(framesRef.current.length);
    setCaptureQuality(captureQualityPercent(qualityRef.current.observed, qualityRef.current.accepted));
    setPaused(true);
    setAutoPaused(byApproach);
    setStatusMsg(statusText);
    if (voiceRef.current) {
      emitVoiceCue(byApproach ? 'assessment.approach.pause' : 'assessment.manual.pause', spokenText);
    }
  }

  function resumeActiveCapture() {
    approachSinceRef.current = null;
    gapRef.current = null;
    if (!capturing) {
      calRef.current = { since: null, last: null, ready: false, progress: 0 };
      setCalibration(calRef.current);
    } else if (recorderRef.current?.state === 'paused') {
      try {
        recorderRef.current.resume();
      } catch {
        // Ignore recorder resume error.
      }
    }
    pausedRef.current = false;
    setPaused(false);
    setAutoPaused(false);
    setStatusMsg(
      capturing
        ? 'Capture resumed. Step back into view to continue your repetitions.'
        : 'Tracking resumed. Hold steady to recalibrate.',
    );
    if (voiceRef.current) {
      emitVoiceCue(
        'assessment.resume',
        capturing
          ? 'Resumed. Step back into view to continue squatting.'
          : 'Tracking resumed. Hold steady.',
      );
    }
  }

  function resetCapture() {
    discardLocalRecorder();
    framesRef.current = [];
    qualityRef.current = { observed: 0, accepted: 0 };
    sideRef.current = null;
    standingHeightRef.current = null;
    approachSinceRef.current = null;
    setAutoPaused(false);
    setInspection(inspectCapture([], view));
    calRef.current = { since: null, last: null, ready: false, progress: 0 };
    lastSampleAtRef.current = 0;
    setGuidance('');
    setOrientation('unknown');
    setCalibration(calRef.current);
    setElapsedSec(0);
    setFramesCount(0);
    setProgressHint('');
    setMotion('');
    setCaptureQuality(null);
    reviewableRef.current = false;
    setReviewable(false);
    setPreviewAngle(null);
    setPerfTelemetry(null);
    setSquatProgress(null);
    lastCountdownSpokenRef.current = null;
    lastGuidanceSpokenRef.current = { text: '', at: 0 };
    lastSquatStageSpokenRef.current = '';
    lastRepCountSpokenRef.current = 0;
    squatCompleteAtRef.current = null;
    countdownGraceUntilRef.current = null;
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
    const captureStart = captureStartRef.current;
    const activeRecording = !diagnostic && captureStart !== null;
    const issue = dim
      ? 'Too dark for reliable tracking. Light yourself from the camera side.'
      : activeRecording
        ? null
        : position.guidance;
    const prevReady = calRef.current.ready;
    // Once recording, validate each frame without charging a second
    // calibration period for a brief occlusion or natural squat lean/height change.
    const nextCal = captureStart !== null && calRef.current.ready
      ? calRef.current
      : nextCalibration(calRef.current, elapsedMs, issue ? 0 : insp.quality);
    const accepted = activeRecording
      ? nextCal.ready && isActiveFrameAcceptable(pts, view, movement, sideRef.current, dim)
      : nextCal.ready && !issue && insp.usable;
    if (nextCal.ready && insp.side && sideRef.current === null) sideRef.current = insp.side;
    calRef.current = nextCal;

    // Step-by-step adaptive voice coaching during pre-capture framing & calibration (paused during countdown).
    const countdownActive = Boolean(armedRef.current && armedRef.current.since !== null);
    if (!diagnostic && !activeRecording && !countdownActive && voiceRef.current) {
      let framingPrompt: string | null = null;
      if (dim) {
        framingPrompt = 'It looks a bit dim in here. Try facing toward your room light so I can track you clearly.';
      } else if (position.guidance?.includes('head and feet')) {
        framingPrompt = 'Take a small step back so both your head and feet are clearly visible.';
      } else if (position.guidance?.includes('Move closer')) {
        framingPrompt = 'Come a little closer so your full body fills the frame nicely.';
      } else if (position.guidance?.includes('side-on')) {
        framingPrompt = 'Great, I can see your head and feet. Now turn sideways to the camera.';
      } else if (position.guidance?.includes('face the camera')) {
        framingPrompt = 'Great, I can see your head and feet. Now turn to face the camera.';
      } else if (!insp.usable) {
        framingPrompt = 'Step back slightly so your full body from head to feet fits inside the frame.';
      } else if (!prevReady && nextCal.ready && !armedRef.current) {
        framingPrompt = 'Looking good — position locked. Tap Start Capture whenever you are ready.';
      } else if (!prevReady && !nextCal.ready && nextCal.progress >= 25 && lastGuidanceSpokenRef.current.text !== 'Awesome, hold steady right there.') {
        framingPrompt = 'Awesome, hold steady right there.';
      }
      if (
        framingPrompt &&
        (framingPrompt !== lastGuidanceSpokenRef.current.text ||
          nowWall - lastGuidanceSpokenRef.current.at >= 7000)
      ) {
        lastGuidanceSpokenRef.current = { text: framingPrompt, at: nowWall };
        emitVoiceCue('assessment.framing.guide', framingPrompt);
      }
    }

    const pending = armedRef.current;
    if (pending && captureStart === null && !diagnostic && allowLive) {
      // Allow a brief 350ms grace window for single-frame webcam jitter once countdown has started.
      let countdownAccepted = accepted;
      if (accepted) {
        countdownGraceUntilRef.current = elapsedMs + 350;
      } else if (
        pending.since !== null &&
        countdownGraceUntilRef.current !== null &&
        elapsedMs <= countdownGraceUntilRef.current &&
        !dim
      ) {
        countdownAccepted = true;
      } else {
        countdownGraceUntilRef.current = null;
      }
      const timer = captureCountdown(pending.since, elapsedMs, countdownAccepted);
      pending.since = timer.since;
      setCountdown(timer.seconds);
      if (!countdownAccepted) {
        sideRef.current = null;
        lastCountdownSpokenRef.current = null;
      } else if (timer.seconds !== null && timer.seconds > 0 && lastCountdownSpokenRef.current !== timer.seconds) {
        lastCountdownSpokenRef.current = timer.seconds;
        if (voiceRef.current) {
          emitVoiceCue(`assessment.countdown.${timer.seconds}`, String(timer.seconds));
        }
      }
      if (timer.seconds === 0) {
        cancelStart();
        countdownGraceUntilRef.current = null;
        lastCountdownSpokenRef.current = null;
        lastSquatStageSpokenRef.current = '';
        lastRepCountSpokenRef.current = 0;
        lastRepActivityAtRef.current = nowWall;
        idleNudgeSpokenForRepRef.current = -1;
        squatCompleteAtRef.current = null;
        approachSinceRef.current = null;
        standingHeightRef.current = estimateStandingHeight(pts);
        captureStartRef.current = elapsedMs;
        setCapturing(true);
        startLocalRecorder();
        const startText = movement === 'squat' && view === 'side'
          ? autoEndRef.current
            ? 'You may start now. Stand tall for a moment, lower into a smooth squat, and come right back up.'
            : 'You may start now. Take your time and squat smoothly at your own pace — I will count every rep with you.'
          : movement === 'deadlift'
            ? 'You may start now. Hinge smoothly at the hips, then stand tall. Walk toward the camera when you want to pause.'
            : movement === 'lunge'
              ? 'You may start now. Step into a controlled lunge and return to standing. Walk toward the camera to pause.'
              : movement === 'jump'
                ? 'You may start now. Stand tall, jump comfortably, and land softly.'
                : 'You may start now. Move steadily across the frame.';
        setStatusMsg(startText);
        if (voiceRef.current) emitVoiceCue(meta?.cueId ?? 'assessment.squat.start', startText);
      }
    }

    let nextReviewable = false;
    let captureElapsed = 0;
    let nextSquatProgress: LiveSquatProgress | null = null;
    if (!diagnostic && captureStart !== null) {
      captureElapsed = elapsedMs - captureStart;
      if (standingHeightRef.current === null) {
        standingHeightRef.current = estimateStandingHeight(pts);
      }

      // Auto-pause (never discard/abort) when user walks toward the camera after recording usable frames.
      if (reviewableRef.current && detectApproachingCamera(pts, standingHeightRef.current)) {
        approachSinceRef.current ??= elapsedMs;
        if (elapsedMs - approachSinceRef.current >= 320) {
          pauseActiveCapture(
            'Paused automatically as you approached the camera. Tap Finish & Review for your slow-motion breakdown, or step back and Resume.',
            'All set — I have paused your capture. Tap Finish and Review to watch your slow-motion replay, or step back and resume.',
            true,
          );
          return;
        }
      } else {
        approachSinceRef.current = null;
      }

      if (reviewableRef.current) {
        const boundary = captureBoundary(gapRef.current, elapsedMs, accepted, qualityRef.current);
        if (boundary.stop) {
          if (autoEndRef.current) {
            endTake('Tracking ended. Your usable take is ready for review.');
          } else {
            pauseActiveCapture(
              'Paused automatically when you stepped out of frame. Tap Finish & Review to analyze, or step back and Resume.',
              'Capture paused. Tap Finish and Review to inspect your squats, or step back and Resume.',
              true,
            );
          }
          return;
        }
        if (accepted) qualityRef.current.observed += gapRef.current?.missed ?? 0;
        gapRef.current = boundary.gap;
      }
      if (!gapRef.current) qualityRef.current.observed += 1;
      if (accepted) qualityRef.current.accepted += 1;
      if (accepted && captureElapsed - lastSampleAtRef.current >= 110) {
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

      if (movement === 'squat' && view === 'side') {
        nextSquatProgress = liveSquatStage(framesRef.current, view, sideRef.current);
        if (voiceRef.current) {
          if (nextSquatProgress.repsObserved > lastRepCountSpokenRef.current) {
            lastRepCountSpokenRef.current = nextSquatProgress.repsObserved;
            lastSquatStageSpokenRef.current = 'completed';
            lastRepActivityAtRef.current = nowWall;
            emitVoiceCue(
              `assessment.squat.rep.${nextSquatProgress.repsObserved}`,
              buildRepCoachCue(
                nextSquatProgress.repsObserved,
                nextSquatProgress.minAngle,
                autoEndRef.current,
              ),
            );
          } else if (
            nextSquatProgress.stage === 'bottom_reached' &&
            lastSquatStageSpokenRef.current !== 'bottom_reached'
          ) {
            lastSquatStageSpokenRef.current = 'bottom_reached';
            lastRepActivityAtRef.current = nowWall;
            // Only speak bottom cue if coach isn't mid-sentence so rep counts never get cut off.
            if (!isVoiceSpeaking()) {
              const depthCue =
                nextSquatProgress.minAngle !== null && nextSquatProgress.minAngle <= 102
                  ? 'Nice depth — drive smoothly back up.'
                  : 'Good control — push through your heels and stand tall.';
              emitVoiceCue('assessment.squat.bottom', depthCue);
            }
          } else if (nextSquatProgress.stage === 'descending') {
            lastRepActivityAtRef.current = nowWall;
            if (lastSquatStageSpokenRef.current === 'completed') {
              lastSquatStageSpokenRef.current = 'descending';
            }
          } else if (
            !autoEndRef.current &&
            !isVoiceSpeaking() &&
            idleNudgeSpokenForRepRef.current !== lastRepCountSpokenRef.current &&
            nowWall - lastRepActivityAtRef.current >= 7500
          ) {
            idleNudgeSpokenForRepRef.current = lastRepCountSpokenRef.current;
            emitVoiceCue(
              `assessment.squat.nudge.${lastRepCountSpokenRef.current}`,
              lastRepCountSpokenRef.current === 0
                ? 'Whenever you are ready, lower smoothly into your first squat.'
                : 'Take a breath if you need one. Go for another rep when ready, or walk toward the camera to pause and review.',
            );
          }
        }
        if (nextSquatProgress.repsObserved >= 1 && nextSquatProgress.stage === 'completed') {
          squatCompleteAtRef.current ??= captureElapsed;
          if (autoEndRef.current && nextReviewable && accepted && captureElapsed - squatCompleteAtRef.current >= 700) {
            endTake('Full squat recorded. Analyzing your movement…');
            return;
          }
        } else {
          squatCompleteAtRef.current = null;
        }
      } else if (autoEndRef.current && nextReviewable && accepted && returnedToStart(framesRef.current, movement)) {
        endTake('Camera stopped automatically.');
        return;
      }
    }

    // Throttle React HUD state updates to ~5 Hz unless calibration/reviewable state transitions
    const stateTransitioned = prevReady !== nextCal.ready || nextReviewable !== reviewableRef.current;
    reviewableRef.current = nextReviewable;
    if (!stateTransitioned && nowWall - lastHudSyncRef.current < 200) {
      return;
    }
    lastHudSyncRef.current = nowWall;

    setInspection(insp);
    setGuidance(
      issue ??
        (activeRecording
          ? (!accepted ? 'Keep your near hip, knee, and ankle clearly visible in frame.' : '')
          : (!insp.usable ? 'Keep every listed joint fully visible and inside the frame.' : '')),
    );
    setOrientation(position.orientation);
    setCalibration(nextCal);
    setSquatProgress(nextSquatProgress);
    setPreviewAngle(
      nextCal.ready && !dim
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
    const frames = framesRef.current;
    const latest = frames.at(-1);
    setProgressHint(reviewBlocker(frames, qualityRef.current) ?? '');
    setMotion(accepted && latest
      ? motionCue(frames.findLast(f => latest.timestamp_ms - f.timestamp_ms >= 200), latest, movement)
      : '');
  }

  async function startLiveCamera(automatic = false) {
    if (finishing || (diagnostic ? !consent : !allowLive || (requiresSession && !getToken?.()))) return;
    stopAll();
    resetCapture();
    if (!navigator.mediaDevices?.getUserMedia) {
      setIsError(true);
      setStatusMsg('Camera access requires HTTPS and a browser that supports video capture.');
      return;
    }
    setRunning(true);
    if (!diagnostic && voiceRef.current) {
      primeVoiceSynthesis();
      emitVoiceCue(
        'assessment.opening',
        'Hey, welcome to Red Dead Lift. I am opening your camera now — step back so I can see both your head and feet.',
      );
    }

    setStatusMsg('Waiting for camera permission…');
    const tok = tokenRef.current;

    startupTimer.current = window.setTimeout(() => {
      if (tok !== tokenRef.current) return;
      stopAll();
      setIsError(true);
      setStatusMsg('Camera permission timed out. Check browser permissions, then retry.');
    }, 30000);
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
        if (reviewableRef.current) { setStatusMsg('Camera disconnected. Your take is ready for review.'); return; }
        setIsError(true);
        setStatusMsg('The camera disconnected. Check your device or camera permissions, then retry.');
      }, { once: true });
      window.clearTimeout(startupTimer.current);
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
      const { drawPoseOverlay, loadPoseLandmarker } = await import('./pose.ts');
      if (tok !== tokenRef.current) return;
      const detector = await loadPoseLandmarker();
      if (tok !== tokenRef.current) {
        detector.close();
        return;
      }
      window.clearTimeout(startupTimer.current);
      modelRef.current = detector;
      setCameraReady(true);
      if (automatic && !diagnostic) {
        armedRef.current = { since: null, requestedAt: null };
        setArmed(true);
        document.querySelector('.p3-viewport[data-mode="live"]')?.scrollIntoView({ block: 'start' });
      }
      setStatusMsg(diagnostic
        ? 'MediaPipe active. Stand still for this local setup check.'
        : automatic ? 'Step back into view. Recording starts automatically after the 3-second countdown.'
        : 'MediaPipe active. Tap Start Capture, then step back into view.');
      if (!diagnostic && voiceRef.current) {
        emitVoiceCue(
          'assessment.camera.ready',
          automatic
            ? `Camera is ready. Step back so both your head and feet are in frame, then ${view === 'side' ? 'turn sideways to the camera' : 'face the camera'}.`
            : `Camera is ready. Show both your head and feet, then tap Start Capture and ${view === 'side' ? 'turn sideways' : 'face the camera'}.`,
        );
      }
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
      let lastInferenceAt = -Infinity;
      let lastDetectTs = 0;
      // Bound stationary inference work; running and landing retain the full available cadence.
      const minInferenceInterval = movement === 'running' || movement === 'jump' ? 0 : 1000 / 24;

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
        if (armedRef.current) armedRef.current.requestedAt ??= activeElapsed;
        const captureStart = captureStartRef.current;
        if (captureStart === null ? activeElapsed - (armedRef.current?.requestedAt ?? 0) >= 90000 : activeElapsed - captureStart >= CAPTURE_LIMIT_MS) {
          endTake(captureStart === null ? 'Camera setup window ended. Reopen the camera to continue.' : 'Capture window ended. Review eligible evidence or retry.');
          return;
        }
        const frameId = hasVideoFrameCallback ? presentedFrames : v.currentTime;
        if (v.readyState >= 2 && frameId !== processedFrame && now - lastInferenceAt >= minInferenceInterval) {
          lastInferenceAt = now;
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
              const detectTs = Math.max(lastDetectTs + 1, Math.round(now));
              lastDetectTs = detectTs;
              const out = detector.detectForVideo(v, detectTs);
              return { out, inferMs: performance.now() - t0 };
            }
            catch {
              stopAll();
              if (!reviewableRef.current) {
                resetCapture();
                setIsError(true);
              }
              setStatusMsg(reviewableRef.current ? 'Tracking stopped. Your take is ready for review.' : 'Pose tracking failed. Retry capture.');
              return null;
            }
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
          if (reviewableRef.current) { setStatusMsg('Camera stopped. Your take is ready for review.'); return; }
          resetCapture();
          setIsError(true);
          setStatusMsg('Camera stopped delivering frames. Check the connection and retry capture.');
          return;
        }
        if (tok === tokenRef.current) rafRef.current = requestAnimationFrame(tick);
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


  function endTake(message: string) {
    if (!diagnostic && captureStartRef.current !== null &&
        captureIsReviewable(framesRef.current, qualityRef.current)) {
      void handleFinish();
      return;
    }
    stopAll();
    setStatusMsg(message);
  }

  async function handleFinish() {
    if (diagnostic || finishing || abortRef.current || !captureIsReviewable(framesRef.current, qualityRef.current)) return;
    if ((!allowLive || (requiresSession && !getToken?.()))) {
      stopAll();
      resetCapture();
      setStatusMsg('Your authenticated session ended. Return to screening before retrying.');
      return;
    }
    const rawCaptured = [...framesRef.current];
    const baseTs = rawCaptured[0]?.timestamp_ms ?? 0;
    const captured = baseTs > 0 || (rawCaptured.at(-1)?.timestamp_ms ?? 0) > 30000
      ? rawCaptured.map((f) => ({ ...f, timestamp_ms: Math.max(0, f.timestamp_ms - baseTs) }))
      : rawCaptured;
    const measurementToken = getToken?.() ?? null;
    const captureQuality = {...qualityRef.current};
    const shouldAnnounce = voiceRef.current;
    const localVideoUrl = await finalizeLocalVideoUrl();
    stopAll();
    if (shouldAnnounce) {
      emitVoiceCue('assessment.analyzing', 'Capture complete. Analyzing your repetitions and preparing slow-motion replay.');
    }
    const request = new AbortController();
    abortRef.current = request;
    setFinishing(true);
    setIsError(false);
    setStatusMsg('Calculating joint angles and movement phases from your captured frames…');
    try {
      const measurements = await measureCapturedBatch(movement, view, captured, request.signal);
      if (request.signal.aborted) {
        if (localVideoUrl) URL.revokeObjectURL(localVideoUrl);
        return;
      }
      if ((getToken?.() ?? null) !== measurementToken || (requiresSession && !measurementToken)) {
        if (localVideoUrl) URL.revokeObjectURL(localVideoUrl);
        resetCapture();
        setStatusMsg('Account session changed while measuring. Return to safety screening before a new capture.');
        return;
      }
      const labeledFrames = assignSquatFramePhases(captured, measurements);
      onComplete({
        movement,
        view,
        localVideoUrl,
        reps: measurements.repetition_timestamps_ms.length,
        frames: labeledFrames,
        findings: measurements.repetition_timestamps_ms.map((timestamp_ms, index) => ({
          timestamp_ms, code: 'REP_COMPLETE', message: `Squat ${index + 1}: complete standing-descent-return cycle observed.`,
        })),
        measurements,
        captureQuality,
      });
    } catch {
      if (localVideoUrl) URL.revokeObjectURL(localVideoUrl);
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
  const activeStageIndex = finishing ? 4 : capturing ? 3 : armed && countdown !== null ? 2 : running && cameraReady && !calibration.ready ? 1 : running && cameraReady ? 2 : 0;
  const liveHint = finishing
    ? 'Analyzing your captured movement…'
    : paused ? 'Tracking paused. Resume to check your framing.'
    : armed && countdown !== null ? `Hold steady · Starting in ${countdown}`
    : guidance || (!calibration.ready ? `Hold steady · Calibrating ${calibration.progress}%`
      : diagnostic ? 'Framing looks good. Continue to screening to record an assessment.'
      : !capturing ? 'Framing locked. Tap Start Capture, then step back into view.'
      : squatProgress ? squatProgress.cue
      : motion || 'Tracking your movement');
  const nextStep = diagnostic ? 'Setup only · No recording or review here.'
    : finishing ? 'Computing projected angles and phase markers on the server.'
    : reviewable && !running ? 'Take saved in this tab · Select Finish & Review.'
    : capturing && squatProgress?.stage === 'completed' && autoEnd ? 'Full squat detected · Hold upright briefly to finish automatically.'
    : capturing && squatProgress ? (squatProgress.repsObserved > 0 ? `${squatProgress.repsObserved} squat${squatProgress.repsObserved === 1 ? '' : 's'} detected · Tap Finish & Review when done.` : 'Stand tall briefly, squat smoothly to a comfortable depth, then stand back up.')
    : reviewable && autoEnd && movement !== 'running' ? 'Take ready · Pause upright to finish automatically, or tap Finish & Review.'
    : reviewable ? 'Take ready · Tap Finish & Review or step out of frame.'
    : capturing ? progressHint || 'Collecting usable frames · 0/12'
    : armed ? 'Hands-free countdown · Stand tall with head and feet visible.'
    : running ? 'Tap Start Capture now, then step back into view.'
    : '';

  const modeKind = diagnostic ? 'setup' : 'live';
  const framingLabel = paused ? 'Paused' : cameraReady && guidance ? 'Adjust' : calibration.ready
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
          <h1>{diagnostic ? `Camera setup: ${meta?.title ?? 'selected exercise'}` : meta?.title ?? 'Assessment'}</h1>
          <p>
            {diagnostic
              ? 'Check framing and tracking while standing still. This is a preview, not a movement test. Complete safety screening before performing the exercise.'
              : <>Set your camera at hip height. {view === 'side' ? 'Stand sideways' : 'Face the camera'} with your head and feet in view. {movement === 'squat' && view === 'side'
                ? 'After the countdown, stand still briefly. Move at a comfortable pace and pause again when upright.'
                : 'Wait for the countdown, then move.'}</>}
          </p>
        </div>
        {onChangeMovement && <button type="button" className="p3-btn" onClick={onChangeMovement}>← Change exercise</button>}
      </div>

      {diagnostic && (
        <div className="p3-panel p3-paper p3-setup-check">
          <h2>Before you enable the camera</h2>
          <p><strong>Recommended angle: {view === 'side' ? 'Side view' : 'Front view'}.</strong> {meta?.preparation}</p>
          <ol>
            <li>Secure the device at hip height on a stable surface.</li>
            <li>Keep your head and feet visible with even lighting and a clear floor.</li>
            <li>Stand still for calibration. Do not perform repetitions during this preview.</li>
          </ol>
          <label className="p3-check p3-camera-consent">
            <input id="p3-diag-consent" name="cameraDiagnosticConsent" type="checkbox" checked={consent} onChange={e => { stopAll(); resetCapture(); setConsent(e.target.checked); }} />
            <span>I consent to a camera setup check. Video and landmarks stay on this device.</span>
          </label>
        </div>
      )}
      <div className="p3-lab-layout">
        <div className="p3-workbench-main">
          <div className="p3-viewport p3-paper" data-mode={modeKind} data-idle={!running && !reviewable}>
            <div className="p3-viewport-head">
              <h2 className="p3-view-title"><ScanLine size={18} aria-hidden="true" /> {diagnostic ? 'Camera preview' : 'Movement preview'}</h2>
              <div className="p3-view-meta">
                {!diagnostic && allowLive && (
                  <button
                    type="button"
                    className={`p3-voice-toggle ${voiceEnabled ? 'on' : 'off'}`}
                    aria-pressed={voiceEnabled}
                    onClick={() => {
                      const next = !voiceEnabled;
                      voiceRef.current = next;
                      setVoiceEnabled(next);
                      if (next) {
                        primeVoiceSynthesis();
                        emitVoiceCue('assessment.voice.on', 'Voice coach enabled.');
                      } else {
                        stopVoiceCues();
                      }
                    }}
                  >
                    {voiceEnabled ? <Volume2 size={15} aria-hidden="true" /> : <VolumeX size={15} aria-hidden="true" />}
                    <span>{voiceEnabled ? 'Voice On' : 'Voice Off'}</span>
                  </button>
                )}
                <span className={`p3-pill ${running && cameraReady && !paused ? modeKind : 'standby'}`}>
                  {finishing ? 'ANALYZING' : paused ? 'PAUSED' : !running ? 'CAMERA OFF' : !cameraReady ? 'STARTING' : diagnostic ? 'SETUP CHECK' : capturing ? 'CAPTURING' : 'LIVE PREVIEW'}
                </span>
                <span className="p3-mono p3-timer-pill">
                  {mm}:{ss}
                </span>
              </div>
            </div>

            {!diagnostic && (
              <ol className="p3-capture-steps" aria-label="Capture progress">
                {['Frame', 'Calibrate', 'Countdown', 'Perform', 'Results'].map((step, idx) => (
                  <li
                    key={step}
                    data-state={idx < activeStageIndex ? 'done' : idx === activeStageIndex ? 'active' : 'pending'}
                  >
                    <b>{idx + 1}</b>
                    <span>{step}</span>
                  </li>
                ))}
              </ol>
            )}

            <div className="p3-stage" data-camera-state={finishing ? 'analyzing' : paused ? 'paused' : running ? 'active' : 'off'}>
              <video ref={videoRef} muted playsInline />
              <canvas ref={canvasRef} aria-hidden="true" />
              {running && cameraReady && !paused && <div className="p3-framing-guide" aria-hidden="true" />}
              {paused && (
                <div className="p3-camera-paused" role="status" aria-live="polite">
                  <strong>{autoPaused ? 'Paused — you approached the camera' : 'Capture paused'}</strong>
                  <span>
                    {reviewable && !diagnostic
                      ? 'Your repetitions are saved. Tap Finish & Review for your slow-motion coaching replay, or step back and Resume.'
                      : 'Camera remains on. Resume or stop when ready.'}
                  </span>
                  {!diagnostic && (
                    <div className="p3-paused-actions">
                      {reviewable && allowLive && (
                        <button type="button" className="p3-btn primary" onClick={() => void handleFinish()}>
                          Finish &amp; Review <ArrowRight size={16} aria-hidden="true" />
                        </button>
                      )}
                      <button type="button" className="p3-btn" onClick={resumeActiveCapture}>
                        {capturing ? 'Resume capture' : 'Resume tracking'}
                      </button>
                    </div>
                  )}
                </div>
              )}
              {finishing && (
                <div className="p3-camera-analyzing" role="status" aria-live="polite">
                  <Loader2 size={32} className="p3-spin" aria-hidden="true" />
                  <strong>Analyzing movement</strong>
                  <span>Computing joint angles and phase markers…</span>
                </div>
              )}
              {!running && !finishing && (
                <div className="p3-camera-idle">
                  <VideoOff size={28} aria-hidden="true" />
                  <span>Camera is off</span>
                </div>
              )}
              {armed && countdown !== null && (
                <strong className="p3-countdown" aria-hidden="true">{countdown}</strong>
              )}
              {capturing && <strong className="p3-recording">● Recording</strong>}
              <span className="p3-hud-tl">
                {paused ? 'PAUSED' : !running ? 'STANDBY' : diagnostic ? 'CHECK' : 'LIVE'} · {view.toUpperCase()} VIEW
                {perfTelemetry ? ` · ${perfTelemetry.fps} FPS` : ''}
                {perfTelemetry && perfTelemetry.inferMs > 0 ? ` (${perfTelemetry.inferMs}ms)` : ''}
              </span>
              <span className="p3-hud-br">
                {paused ? 'TRACKING PAUSED' : !running ? 'AWAITING CAPTURE' : guidance ? 'ADJUST FRAMING' : calibration.ready ? 'CALIBRATION: LOCKED' : `CALIBRATING ${calibration.progress}%`}
              </span>
            </div>

            <div hidden={!running && !reviewable}><div className="p3-telemetry-bar" data-mode={running && cameraReady && !paused ? modeKind : 'standby'} aria-label="Live capture telemetry">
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
                    ? (previewAngle !== null ? `${previewAngle}°` : '—')
                    : retainedFramesLabel}
                </strong>
              </div>
              <div className="p3-telemetry-cell">
                <span className="p3-cap">Tracking / Frames</span>
                <strong className="p3-mono">{qualityLabel} · {retainedFramesLabel}</strong>
              </div>
            </div>

            </div>
            {(cameraReady || reviewable || diagnostic || finishing) && (
              <div className="p3-live-feedback p3-coach-banner" data-ready={reviewable && !isError} data-phase={squatProgress?.stage ?? (capturing ? 'capturing' : finishing ? 'analyzing' : 'ready')}>
                <div className="p3-coach-banner-head">
                  <span className="p3-cap p3-gold">{finishing ? 'Processing' : capturing ? 'Live movement coach' : armed ? 'Get ready' : 'Camera framing'}</span>
                  {capturing && squatProgress && (
                    <span className="p3-mono p3-coach-badge">
                      {squatProgress.repsObserved > 0
                        ? `${squatProgress.repsObserved} rep${squatProgress.repsObserved === 1 ? '' : 's'} detected`
                        : previewAngle !== null
                          ? `Knee ${previewAngle}°`
                          : 'Tracking leg'}
                    </span>
                  )}
                </div>
                {(cameraReady || finishing) && <strong>{liveHint}</strong>}
                <span role="status">{finishing ? 'Calculating measurements…' : isError && reviewable ? 'Analysis failed. Retry with the same capture.' : nextStep}</span>
                {capturing && <small>Live cues track framing and knee movement. Official counts and angles are calculated when capture ends.</small>}
              </div>
            )}
            {!diagnostic && !running && !reviewable && movement !== 'running' && (
              <label className="p3-check p3-auto-end">
                <input id="p3-auto-end" name="autoEndCapture" type="checkbox" checked={autoEnd} onChange={event => { autoEndRef.current = event.target.checked; setAutoEnd(event.target.checked); }} />
                <span><strong>Auto-stop after one complete movement</strong><br />
                  Off by default — keeps analyzing every repetition until you walk toward the camera to pause and review.
                </span>
              </label>
            )}
            {!diagnostic && !running && !reviewable && allowLive && (
              <div className="p3-quick-start">
                <button type="button" className="p3-btn primary" onClick={() => void startLiveCamera(true)}>
                  {isError ? 'Try hands-free again' : 'Start hands-free'} <ArrowRight size={18} aria-hidden="true" />
                </button>
                <p>{autoEnd && movement !== 'running' ? 'Voice assistant guides your setup and auto-stops after one rep.' : 'Voice assistant starts immediately, guides your framing, counts every rep, and auto-pauses when you approach the camera.'} Video stays on your device.</p>
              </div>
            )}
            <div className="p3-viewport-foot p3-camera-controls">
              <div className="p3-controls-group">
                {diagnostic && onContinueToScreening && (
                  <button type="button" className="p3-btn primary" onClick={() => {
                    stopAll();
                    onContinueToScreening();
                  }}>
                    Continue to safety screening <ArrowRight size={16} aria-hidden="true" />
                  </button>
                )}
                {!diagnostic && (capturing || reviewable || finishing) && (
                  <button type="button" className="p3-btn primary p3-finish" disabled={finishing || !reviewable || !allowLive} onClick={handleFinish}>
                    {finishing ? 'Analyzing…' : isError ? 'Retry analysis' : 'Finish & Review'} <ArrowRight size={16} aria-hidden="true" />
                  </button>
                )}
                {!running && (allowLive || diagnostic) && (
                  <select
                    id="p3-camera-facing"
                    name="cameraFacing"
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
                    className={diagnostic ? "p3-btn primary" : "p3-btn"}
                    disabled={finishing || (diagnostic && !consent)}
                    onClick={() => void startLiveCamera()}
                  >
                    {reviewable ? 'Discard & start again' : framesCount > 0 ? 'Retry capture' : isError ? 'Retry camera' : diagnostic ? 'Enable live camera' : 'Manual camera preview'}
                  </button>
                )}
                {running && allowLive && !capturing && (
                  <button
                    type="button"
                    className="p3-btn primary"
                    disabled={!cameraReady || paused}
                    onClick={() => {
                      if (armedRef.current) {
                        cancelStart();
                        setStatusMsg('Start cancelled. Camera preview is still on.');
                        return;
                      }
                      if (captureStartRef.current !== null || (requiresSession && !getToken?.())) return;
                      if (voiceRef.current) primeVoiceSynthesis();
                      armedRef.current = { since: null, requestedAt: null };
                      setArmed(true);
                      setStatusMsg('Step into frame. Recording starts after three seconds of steady tracking.');
                      if (voiceRef.current) {
                        emitVoiceCue('assessment.armed', 'Step back into frame and hold tall for the countdown.');
                      }
                    }}
                  >
                    {armed ? 'Cancel start' : 'Start Capture'}
                  </button>
                )}
                {running && cameraReady && (
                  <button
                    type="button"
                    className="p3-btn"
                    onClick={() => {
                      cancelStart();
                      if (!paused) {
                        pauseActiveCapture(
                          capturing
                            ? 'Capture paused. Tap Finish & Review or Resume capture.'
                            : 'Tracking paused. The camera remains on until you stop.',
                          capturing ? 'Capture paused.' : 'Tracking paused.',
                          false,
                        );
                      } else {
                        resumeActiveCapture();
                      }
                    }}
                  >
                    {paused ? (capturing ? 'Resume capture' : 'Resume tracking') : (capturing ? 'Pause capture' : 'Pause tracking')}
                  </button>
                )}
                {running && !reviewable && (
                  <button
                    type="button"
                    className="p3-btn"
                    onClick={() => {
                      stopAll();
                      setStatusMsg(diagnostic ? 'Camera preview stopped.'
                        : !capturing ? 'Preview stopped. Enable the camera and select Start Capture to record.'
                        : 'Insufficient tracking. Retry and keep your whole body visible for at least one second.');
                    }}
                  >
                    {!cameraReady ? 'Cancel startup' : diagnostic ? 'Stop preview' : 'Stop'}
                  </button>
                )}
              </div>
              <button
                type="button"
                className="p3-btn stop"
                onClick={() => {
                  const shouldSpeak = !diagnostic && voiceRef.current;
                  stopAll();
                  resetCapture();
                  if (shouldSpeak) {
                    emitVoiceCue('assessment.discomfort.stop', 'Assessment stopped. Rest and check how you feel.', 'urgent');
                  }
                  onPainStop();
                }}
              >
                {diagnostic ? 'Exit Camera Check' : 'Discomfort Stop'}
              </button>
            </div>
          </div>

          {(diagnostic || running || reviewable || isError || framesCount > 0) && <div className="p3-panel p3-paper p3-capture-summary" data-error={isError}>
            <div role="status">
              <h2>Capture status</h2>
              <p>{!diagnostic && !allowLive ? 'Camera access is unavailable. Return to safety screening or restore your signed-in session.' : statusMsg}</p>
            </div>
          </div>}
        </div>

        <aside className="p3-workbench-aside" aria-label="Capture details">
          <div className="p3-panel p3-paper">
            <h2>Framing and tracking</h2>
            <div className="p3-calibration-label">
              <strong>
                {!running ? 'Camera off' : paused ? 'Tracking paused' : guidance || (calibration.ready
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

            {!meta?.preparation && <p className="p3-position">{view === 'side' ? 'Side view. Place the camera at hip height and face across the frame.' : 'Front view. Face the lens with both legs fully visible.'}</p>}
            {meta?.preparation && <p>{meta.preparation}</p>}
            <details className="p3-tracking-info">
              <summary>Tracking details</summary>
            <p>Orientation estimate: {running && !paused ? orientation : 'unavailable'}.</p>
            {!diagnostic && <p>{framesCount} frames retained. Measurements appear after server analysis.</p>}
            {!diagnostic && captureQuality !== null && <p>{captureQuality}% of observed frames accepted</p>}
            <span className="p3-cap">Joint Visibility</span>
            <div className="p3-joint-list">
              {inspection.joints.map((j) => (
                <div key={j.id} className={`p3-joint-pill ${!running || paused ? 'idle' : j.visible ? 'ok' : 'bad'}`}>
                  {running && !paused ? `${j.visible ? '✓' : '○'} ${j.label} · ${Math.round(j.quality * 100)}%` : `${j.label} · —`}
                </div>
              ))}
            </div>
            </details>
          </div>

          {!diagnostic && <div className="p3-panel p3-paper">
            <h2>Voice coach</h2>
            <p className="p3-field-note">
              Adaptive spoken greeting, framing, rep counting, and replay guidance using your browser&apos;s best natural voice (server ElevenLabs audio activates when signed-in account voice is enabled).
            </p>
            {allowLive && <label className="p3-check" style={{ marginTop: 10 }}>
              <input
                id="p3-voice-coach-opt"
                name="voiceCoachEnabled"
                type="checkbox"
                checked={voiceEnabled}
                onChange={(e) => {
                  voiceRef.current = e.target.checked;
                  setVoiceEnabled(e.target.checked);
                  if (e.target.checked) {
                    primeVoiceSynthesis();
                    emitVoiceCue('assessment.voice.on', 'Voice coach is ready. I will guide you through your set.');
                  } else {
                    stopVoiceCues();
                  }
                }}
              />
              <span>Enable spoken coaching cues</span>
            </label>}
            {allowLive && voiceEnabled && availableVoices.length > 1 && (
              <div style={{ marginTop: 10 }}>
                <label className="p3-field-note" htmlFor="p3-coach-voice-select" style={{ display: 'block', marginBottom: 4 }}>
                  Coach voice
                </label>
                <select
                  id="p3-coach-voice-select"
                  name="coachVoice"
                  value={selectedVoice}
                  onChange={(e) => {
                    const next = e.target.value;
                    setSelectedVoice(next);
                    setPreferredVoiceName(next || null);
                    emitVoiceCue(
                      'assessment.voice.sample',
                      'Hey there — you may start when ready, and I will coach you through every rep.',
                      'urgent',
                    );
                  }}
                  style={{ width: '100%', padding: '6px 8px', fontSize: '0.82rem' }}
                >
                  <option value="">Auto (best natural voice)</option>
                  {availableVoices.map((name) => (
                    <option key={name} value={name}>{name}</option>
                  ))}
                </select>
              </div>
            )}
          </div>}
        </aside>
      </div>
    </section>
  );
}
