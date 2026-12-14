import type {
  Movement,
  ReplayMeasureResult,
  SafetyDecision,
  SquatReplay,
} from '../../types/contracts.ts';
import type {
  CalibrationState,
  CaptureInspection,
  LocalFrame,
  LocalView,
  NormalizedPoint,
  OnboardingDraft,
} from './p3Types.ts';

export const MIN_VISIBILITY = 0.65;
export const REPLAY_LIMIT = 240;

export const MOVEMENTS_META: Array<{
  id: Movement;
  title: string;
  desc: string;
  defaultView: LocalView;
  badge: string;
  cueId: string;
  preparation: string;
}> = [
  {
    id: 'squat',
    title: 'Bodyweight Squat',
    desc: 'Controlled descent and return. Side-view knee projection and repetition estimates.',
    defaultView: 'side',
    badge: 'CORE SUPPORTED',
    cueId: 'assessment.squat.start',
    preparation: 'Place the camera at hip height. Face across the frame and keep both feet in view.',
  },
  {
    id: 'lunge',
    title: 'Forward Lunge',
    desc: 'Step forward, lower and return. Keep the same lead leg throughout.',
    defaultView: 'front',
    badge: 'LANDMARK CAPTURE',
    cueId: 'assessment.lunge.start',
    preparation: 'Clear a step-length space and face the lens. Keep your full stance in frame.',
  },
  {
    id: 'deadlift',
    title: 'Hip Hinge / Deadlift',
    desc: 'Start upright, hinge at the hips, then return to standing without weights.',
    defaultView: 'side',
    badge: 'LANDMARK CAPTURE',
    cueId: 'assessment.hip_hinge.start',
    preparation: 'Set the camera side-on at hip height and keep the movement unloaded.',
  },
  {
    id: 'running',
    title: 'Running Gait',
    desc: 'Measure side-view knee bend and replay the most bent frames.',
    defaultView: 'side',
    badge: 'LANDMARK CAPTURE',
    cueId: 'assessment.running.start',
    preparation: 'Use a stationary side camera and a treadmill only. Keep your whole body in view. Stop the belt before reaching for the camera.',
  },
  {
    id: 'jump',
    title: 'Jump Landing',
    desc: 'Measure hip travel and review takeoff and landing frames.',
    defaultView: 'front',
    badge: 'LANDMARK CAPTURE',
    cueId: 'assessment.jump.start',
    preparation: 'Face the camera without weights. Leave room overhead. Dip, jump from both feet and settle after landing.',
  },
];

const JOINT_LABELS: Record<number, string> = {
  11: 'L Shoulder',
  12: 'R Shoulder',
  23: 'L Hip',
  24: 'R Hip',
  25: 'L Knee',
  26: 'R Knee',
  27: 'L Ankle',
  28: 'R Ankle',
};

export function validateActivity(draft: OnboardingDraft): string | null {
  if (draft.age !== undefined && (!Number.isInteger(draft.age) || draft.age < 1 || draft.age > 120)) {
    return 'Enter age as a whole number between 1 and 120.';
  }
  if (!Number.isInteger(draft.experienceMonths) || draft.experienceMonths < 0 || draft.experienceMonths > 600) {
    return 'Enter training experience as a whole number between 0 and 600 months.';
  }
  if (!Number.isInteger(draft.sessionsPerWeek) || draft.sessionsPerWeek < 0 || draft.sessionsPerWeek > 7) {
    return 'Choose a valid weekly training frequency.';
  }
  if (draft.classification === 'athlete' && !draft.sport.trim()) {
    return 'Enter your primary sport or activity.';
  }
  return null;
}

export function hasAnyRedFlag(draft: OnboardingDraft): boolean {
  if (draft.urgentSymptoms) return true;
  if (!draft.redFlags) return false;
  return Object.values(draft.redFlags).some(Boolean);
}

export function validateDiscomfort(draft: OnboardingDraft): string | null {
  if (draft.redFlagsReviewed === false && !hasAnyRedFlag(draft)) return 'Review and confirm the urgent symptom questions before continuing.';
  if (!Number.isInteger(draft.painLevel) || draft.painLevel < 0 || draft.painLevel > 10) {
    return 'Choose a valid discomfort rating between 0 and 10.';
  }
  if (draft.painDurationMinutes !== undefined && (!Number.isSafeInteger(draft.painDurationMinutes) || draft.painDurationMinutes < 0)) return 'Enter a nonnegative whole number of minutes, or leave duration unknown.';
  if (draft.painLevel > 0 && draft.painRegions.length === 0) {
    return 'Select at least one body region where you experience discomfort.';
  }
  return null;
}

export function validateOnboarding(draft: OnboardingDraft): string | null {
  return validateActivity(draft) ?? validateDiscomfort(draft) ??
    (draft.consent ? null : 'Confirm consent to local camera-based movement screening.');
}

export function evaluateLocalSafety(draft: OnboardingDraft): SafetyDecision {
  const now = new Date().toISOString();
  if (hasAnyRedFlag(draft)) {
    return {
      id: 'local-urgent',
      status: 'urgent',
      assessed_at: now,
      session_id: null,
      permitted_movements: [],
      restricted_movements: ['squat', 'lunge', 'running', 'jump', 'deadlift'],
      restrictions: [
        { movement: null, kind: 'avoid', reason: 'Urgent symptoms reported.' },
      ],
      reasons: [
        'Urgent symptoms reported. Stop physical testing and seek immediate medical evaluation.',
      ],
      referral: {
        urgency: 'immediate',
        message: 'Seek prompt qualified medical care before any physical activity.',
      },
      alert: {
        id: 'alert-urgent',
        created_at: now,
        severity: 'urgent',
        message: 'Urgent symptoms reported during pre-screening.',
        action: 'Do not perform movement tests.',
        session_id: null,
        data_mode: 'real',
      },
      critical_information_complete: true,
      data_mode: 'real',
    };
  }

  if (
    !draft.consent ||
    draft.redFlagsReviewed === false ||
    draft.worsening ||
    draft.restrictions.trim().length > 0 ||
    draft.injuryHistory.trim().length > 0 ||
    draft.clearanceStatus === 'unknown' ||
    draft.clearanceStatus === 'not_cleared' ||
    draft.clearanceStatus === 'cleared_with_restrictions' ||
    draft.painLevel > 0 ||
    draft.painRegions.length > 0
  ) {
    const reasons: string[] = [];
    if (!draft.consent) reasons.push('Consent has not been granted.');
    if (draft.redFlagsReviewed === false) reasons.push('Urgent symptom answers have not been confirmed.');
    if (draft.painLevel > 0 || draft.painRegions.length > 0) {
      reasons.push(
        `Current discomfort reported (${draft.painRegions.join(', ') || 'unspecified'}, ${draft.painLevel}/10).`,
      );
    }
    if (draft.restrictions.trim() || draft.injuryHistory.trim()) {
      reasons.push('Previous injury or active activity restriction reported.');
    }
    if (draft.clearanceStatus === 'unknown' || draft.clearanceStatus === 'not_cleared' || draft.clearanceStatus === 'cleared_with_restrictions') {
      reasons.push(`Professional clearance status: ${draft.clearanceStatus.replace(/_/g, ' ')}.`);
    }
    if (draft.worsening) {
      reasons.push('Persistent or worsening symptoms reported.');
    }
    return {
      id: 'local-consult',
      status: 'consult',
      assessed_at: now,
      session_id: null,
      permitted_movements: [],
      restricted_movements: ['squat', 'lunge', 'running', 'jump', 'deadlift'],
      restrictions: [
        {
          movement: null,
          kind: 'seek_review',
          reason: reasons.join(' '),
        },
      ],
      reasons,
      referral: {
        urgency: 'routine',
        message: 'Consult a qualified clinician before resuming physical screening.',
      },
      alert: {
        id: 'alert-consult',
        created_at: now,
        severity: 'consult',
        message: 'Assessment paused due to reported symptoms or restrictions.',
        action: 'Review with a professional before testing.',
        session_id: null,
        data_mode: 'real',
      },
      critical_information_complete: true,
      data_mode: 'real',
    };
  }

  return {
    id: 'local-eligible',
    status: 'eligible',
    assessed_at: now,
    session_id: null,
    permitted_movements: MOVEMENTS_META.map(item => item.id),
    restricted_movements: [],
    restrictions: [],
    reasons: [
      'No discomfort or restrictions reported. This screening cannot provide clinical clearance.',
    ],
    referral: null,
    alert: null,
    critical_information_complete: true,
    data_mode: 'real',
  };
}

export function isMovementAllowed(
  safety: SafetyDecision | null,
  movement: Movement,
): boolean {
  if (!safety || !safety.critical_information_complete) return false;
  if (safety.status !== 'eligible' && safety.status !== 'caution') return false;
  return safety.permitted_movements.includes(movement) && !safety.restricted_movements.includes(movement);
}

function pointQuality(p: NormalizedPoint | undefined): number {
  if (!p) return 0;
  if (![p.x, p.y, p.z, p.visibility].every(Number.isFinite)) return 0;
  if (p.x < 0.03 || p.x > 0.97 || p.y < 0.03 || p.y > 0.97) return 0;
  return Math.max(0, Math.min(1, p.visibility));
}

export function inspectCapture(
  landmarks: NormalizedPoint[],
  view: LocalView,
  lockedSide?: 'left' | 'right' | null,
): CaptureInspection {
  const groups =
    view === 'front'
      ? [[11, 12, 23, 24, 25, 26, 27, 28]]
      : [
          [11, 23, 25, 27],
          [12, 24, 26, 28],
        ];
  const scores = groups.map((ids) =>
    ids.length ? Math.min(...ids.map((id) => pointQuality(landmarks[id]))) : 0,
  );
  const bestIdx = view === 'side' && lockedSide ? (lockedSide === 'left' ? 0 : 1) : scores.indexOf(Math.max(...scores));
  const bestGroup = groups[bestIdx];
  const joints = bestGroup.map((id) => {
    const q = pointQuality(landmarks[id]);
    return {
      id,
      label: JOINT_LABELS[id] ?? `Joint ${id}`,
      quality: q,
      visible: q >= MIN_VISIBILITY,
    };
  });
  return {
    quality: scores[bestIdx],
    joints,
    side: view === 'side' ? (bestIdx === 0 ? 'left' : 'right') : null,
    usable: scores[bestIdx] >= MIN_VISIBILITY,
  };
}

// Only a newly processed, calibrated frame can advance or finish the countdown.
export function captureCountdown(since: number | null, now: number, accepted: boolean) {
  if (!accepted) return { since: null, seconds: null };
  const start = since ?? now;
  return { since: start, seconds: Math.max(0, Math.ceil((3000 - (now - start)) / 1000)) };
}

export function nextCalibration(
  previous: CalibrationState,
  now: number,
  quality: number,
): CalibrationState {
  if (!Number.isFinite(now) || !Number.isFinite(quality) || quality < MIN_VISIBILITY) {
    return { since: null, last: null, ready: false, progress: 0 };
  }
  const since =
    previous.since === null ||
    previous.last === null ||
    now < previous.last ||
    now - previous.last > 500
      ? now
      : previous.since;
  const elapsed = Math.max(0, now - since);
  return {
    since,
    last: now,
    ready: elapsed >= 1200,
    progress: Math.min(100, Math.round((elapsed / 1200) * 100)),
  };
}

export function captureQualityPercent(observed: number, accepted: number): number | null {
  if (!Number.isFinite(observed) || !Number.isFinite(accepted) || observed <= 0 || accepted < 0 || accepted > observed) return null;
  return Math.round(100 * accepted / observed);
}

export function appendReplay(
  frames: readonly LocalFrame[],
  frame: LocalFrame,
  limit = REPLAY_LIMIT,
): LocalFrame[] {
  if (!Number.isFinite(frame.timestamp_ms) || frame.landmarks.length === 0 || limit < 1) {
    return [...frames];
  }
  if (frames.length > 0 && frame.timestamp_ms <= frames[frames.length - 1].timestamp_ms) {
    return [...frames];
  }
  return [...frames, frame].slice(-limit);
}

export function nearestFrameIndex(
  frames: readonly LocalFrame[],
  targetMs: number,
  maxGapMs = 400,
): number | null {
  if (!Number.isFinite(targetMs) || frames.length === 0) return null;
  let best = 0;
  for (let i = 1; i < frames.length; i++) {
    if (
      Math.abs(frames[i].timestamp_ms - targetMs) <
      Math.abs(frames[best].timestamp_ms - targetMs)
    ) {
      best = i;
    }
  }
  return Math.abs(frames[best].timestamp_ms - targetMs) <= maxGapMs ? best : null;
}

export const CAPTURE_LIMIT_MS = 28000;

export function smoothVisibleLandmarks(
  previous: NormalizedPoint[],
  current: NormalizedPoint[],
  deltaMs: number,
): NormalizedPoint[] {
  if (deltaMs <= 0 || deltaMs > 300 || previous.length !== current.length) return current;
  const weight = 1 - Math.exp(-deltaMs / 60);
  return current.map((point, index) => {
    const last = previous[index];
    if (pointQuality(point) < MIN_VISIBILITY || pointQuality(last) < MIN_VISIBILITY) return point;
    return {
      x: last.x + (point.x - last.x) * weight,
      y: last.y + (point.y - last.y) * weight,
      z: last.z + (point.z - last.z) * weight,
      visibility: point.visibility,
    };
  });
}

// Defer missed observations at the end of a usable take. If tracking
// resumes, count the entire gap. Otherwise end at the last usable frame.
export function captureBoundary(
  gap: { since: number; missed: number } | null,
  now: number,
  accepted: boolean,
  quality: { observed: number; accepted: number },
) {
  if (!accepted) {
    const since = gap?.since ?? now;
    return { stop: now - since >= 1800, gap: { since, missed: (gap?.missed ?? 0) + 1 } };
  }
  const resumed = { observed: quality.observed + (gap?.missed ?? 0) + 1, accepted: quality.accepted + 1 };
  return { stop: (captureQualityPercent(resumed.observed, resumed.accepted) ?? 0) < 65, gap: null };
}

// A return to the initial height is a recording cue only. Rep counts and
// measurements still come from the server. Running ends on exit or timeout.
export function returnedToStart(frames: readonly LocalFrame[], movement: Movement): boolean {
  if (movement === 'running' || frames.length < 12) return false;
  const start = frames[0];
  const candidates = movement === 'deadlift' ? [11, 12] : [23, 24];
  const id = candidates.reduce((a, b) =>
    pointQuality(start.landmarks[a]) >= pointQuality(start.landmarks[b]) ? a : b);
  const origin = start.landmarks[id];
  if (pointQuality(origin) < MIN_VISIBILITY) return false;
  let excursionStart: number | null = null;
  let moved = false;
  let returnedAt: number | null = null;
  let previous = start.timestamp_ms;
  for (const frame of frames) {
    const point = frame.landmarks[id];
    const time = frame.timestamp_ms;
    if (time - previous > 500) {
      returnedAt = null;
      excursionStart = null;
    }
    previous = time;
    if (pointQuality(point) < MIN_VISIBILITY) {
      returnedAt = null;
      excursionStart = null;
      continue;
    }
    const delta = (point.y - origin.y) * (movement === 'jump' ? -1 : 1);
    // Require multiple samples to avoid treating one noisy landmark as a rep.
    if (delta >= 0.055) {
      excursionStart ??= time;
      if (time - excursionStart >= 100) moved = true;
    } else {
      excursionStart = null;
    }
    if (moved && Math.abs(delta) <= 0.025) {
      returnedAt ??= time;
    } else {
      returnedAt = null;
    }
  }
  return returnedAt !== null && previous - returnedAt >= 1200;
}

export function reviewBlocker(
  frames: readonly LocalFrame[],
  quality: { observed: number; accepted: number },
): string | null {
  if (frames.length < 12) return `Collecting usable frames · ${frames.length}/12`;
  if (frames[frames.length - 1].timestamp_ms - frames[0].timestamp_ms < 1000)
    return 'Keep tracking until the usable frames span one second.';
  const percent = captureQualityPercent(quality.observed, quality.accepted) ?? 0;
  if (percent < 65) return `Tracking at ${percent}% · Stay in view until it reaches 65%.`;
  return null;
}

export function captureIsReviewable(
  frames: readonly LocalFrame[],
  quality: { observed: number; accepted: number },
): boolean {
  return reviewBlocker(frames, quality) === null;
}

// Describe changes in the camera image only. These are not form scores.
export function motionCue(previous: LocalFrame | undefined, current: LocalFrame, movement: Movement) {
  if (!previous || current.timestamp_ms - previous.timestamp_ms > 500) return '';
  const ids = movement === 'deadlift' ? [11, 12] : [23, 24];
  const shifts = ids.flatMap(id => {
    const before = previous.landmarks[id], after = current.landmarks[id];
    return pointQuality(before) >= MIN_VISIBILITY && pointQuality(after) >= MIN_VISIBILITY
      ? [after.y - before.y] : [];
  });
  if (!shifts.length) return '';
  const change = shifts.reduce((sum, y) => sum + y, 0) / shifts.length;
  if (Math.abs(change) < 0.015) return '';
  const part = movement === 'deadlift' ? 'Shoulders' : 'Hips';
  return part + (change > 0 ? ' moving down' : ' moving up');
}

export function inspectPosition(points: NormalizedPoint[], view: LocalView, aspect: number) {
  const head = points[0];
  const ankles = [points[27], points[28]].filter(p => pointQuality(p) >= MIN_VISIBILITY);
  if (!head || pointQuality(head) < 0.5 || !ankles.length) {
    return { orientation: 'unknown', guidance: 'Show your head and feet. Improve lighting and clear obstructions.' } as const;
  }
  const height = Math.max(...ankles.map(p => p.y)) - head.y;
  if (height < 0.32) return { orientation: 'unknown', guidance: 'Move closer until your body fills more of the frame.' } as const;

  const [left, right, hipLeft, hipRight] = [11, 12, 23, 24].map(id => points[id]);
  if ([left, right, hipLeft, hipRight].some(p => pointQuality(p) < 0.5)) {
    return { orientation: 'unknown', guidance: view === 'front' ? 'Face the lens with both shoulders and hips visible.' : null } as const;
  }
  const torso = Math.abs((hipLeft.y + hipRight.y - left.y - right.y) / 2);
  const shoulderRatio = torso > 0.06 ? (Math.abs(left.x - right.x) * aspect) / torso : null;
  const orientation = shoulderRatio === null ? 'unknown' : shoulderRatio < 0.52 ? 'side' : shoulderRatio > 0.67 ? 'front' : 'oblique';
  return {
    orientation,
    guidance: orientation !== 'unknown' && orientation !== view
      ? view === 'side' ? 'Turn side-on to the camera.' : 'Turn to face the camera.'
      : null,
  };
}

export function estimateKneeAnglePreview(
  landmarks: readonly NormalizedPoint[],
  view: LocalView,
  aspect: number,
  lockedSide?: 'left' | 'right' | null,
): number | null {
  if (view !== 'side' || !Number.isFinite(aspect) || aspect <= 0) return null;
  const ids =
    lockedSide === 'right'
      ? [24, 26, 28]
      : lockedSide === 'left'
        ? [23, 25, 27]
        : pointQuality(landmarks[23]) >= pointQuality(landmarks[24])
          ? [23, 25, 27]
          : [24, 26, 28];
  const [hip, knee, ankle] = ids.map((id) => landmarks[id]);
  if (
    pointQuality(hip) < MIN_VISIBILITY ||
    pointQuality(knee) < MIN_VISIBILITY ||
    pointQuality(ankle) < MIN_VISIBILITY
  ) {
    return null;
  }
  const u = [(hip.x - knee.x) * aspect, hip.y - knee.y];
  const v = [(ankle.x - knee.x) * aspect, ankle.y - knee.y];
  const denom = Math.hypot(u[0], u[1]) * Math.hypot(v[0], v[1]);
  if (denom < 1e-6) return null;
  return Math.round(
    (Math.acos(Math.max(-1, Math.min(1, (u[0] * v[0] + u[1] * v[1]) / denom))) * 180) /
      Math.PI,
  );
}

// During active recording, allow natural torso lean, head drop, and arm raise
// without rejecting frames when the required lower-body joints stay clearly visible.
export function isActiveFrameAcceptable(
  landmarks: NormalizedPoint[],
  view: LocalView,
  movement: Movement,
  lockedSide: 'left' | 'right' | null,
  dim: boolean,
): boolean {
  if (dim || landmarks.length === 0) return false;
  if (view === 'side' && (movement === 'squat' || movement === 'running')) {
    const legIds =
      lockedSide === 'right'
        ? [24, 26, 28]
        : lockedSide === 'left'
          ? [23, 25, 27]
          : null;
    if (legIds) {
      return legIds.every((id) => pointQuality(landmarks[id]) >= MIN_VISIBILITY);
    }
    const leftOk = [23, 25, 27].every((id) => pointQuality(landmarks[id]) >= MIN_VISIBILITY);
    const rightOk = [24, 26, 28].every((id) => pointQuality(landmarks[id]) >= MIN_VISIBILITY);
    return leftOk || rightOk;
  }
  const dynamic = movement === 'running' || movement === 'jump';
  return inspectCapture(landmarks, view, dynamic ? null : lockedSide).usable;
}

export type LiveSquatStage =
  | 'stand_first'
  | 'ready_to_squat'
  | 'descending'
  | 'bottom_reached'
  | 'rising'
  | 'completed';

export interface LiveSquatProgress {
  stage: LiveSquatStage;
  repsObserved: number;
  minAngle: number | null;
  currentAngle: number | null;
  cue: string;
}

// Mirrors the side-view squat phase sequence for real-time user guidance only.
// Authoritative repetition counts and phase timestamps still come from the server.
export function liveSquatStage(
  frames: readonly LocalFrame[],
  view: LocalView,
  lockedSide: 'left' | 'right' | null,
): LiveSquatProgress {
  if (view !== 'side' || frames.length === 0) {
    return {
      stage: 'stand_first',
      repsObserved: 0,
      minAngle: null,
      currentAngle: null,
      cue: 'Stand tall briefly, then squat down smoothly.',
    };
  }

  let setup: number | null = null;
  let armed = false;
  let descent: number | null = null;
  let bottom: number | null = null;
  let bottomHeld = false;
  let ascent: number | null = null;
  let returnToStanding: number | null = null;
  let repsObserved = 0;
  let minAngle: number | null = null;
  let currentAngle: number | null = null;

  for (const frame of frames) {
    const angle = estimateKneeAnglePreview(frame.landmarks, view, frame.aspect, lockedSide);
    const time = frame.timestamp_ms;
    currentAngle = angle;
    if (angle === null) {
      setup = descent = bottom = ascent = returnToStanding = null;
      armed = bottomHeld = false;
      continue;
    }
    minAngle = minAngle === null ? angle : Math.min(minAngle, angle);
    if (angle >= 155) {
      if (descent !== null) {
        if (
          setup !== null &&
          bottom !== null &&
          ascent !== null &&
          time - bottom >= 220 &&
          time - ascent >= 100
        ) {
          if (returnToStanding === null) {
            returnToStanding = time;
            continue;
          }
          if (time - returnToStanding < 120) {
            continue;
          }
          repsObserved += 1;
          setup = returnToStanding;
          armed = true;
          descent = bottom = ascent = returnToStanding = null;
          bottomHeld = false;
        } else {
          setup = time;
          armed = false;
          descent = bottom = ascent = returnToStanding = null;
          bottomHeld = false;
        }
      } else if (setup === null) {
        setup = time;
      } else {
        armed = time - setup >= 120;
      }
      continue;
    }

    returnToStanding = null;
    if (!armed) {
      setup = descent = bottom = ascent = null;
      bottomHeld = false;
      continue;
    }
    if (descent === null) {
      if (angle < 145) descent = time;
      continue;
    }
    if (angle <= 105) {
      if (ascent !== null) {
        bottom = ascent = null;
        bottomHeld = false;
      }
      if (time - descent >= 180) {
        if (bottom === null) {
          bottom = time;
        } else if (time - bottom >= 120) {
          bottomHeld = true;
        }
      }
    } else if (!bottomHeld) {
      bottom = null;
    } else if (ascent === null && angle >= 115) {
      ascent = time;
    }
  }

  let stage: LiveSquatStage;
  let cue: string;
  if (repsObserved > 0 && descent === null) {
    stage = 'completed';
    cue = repsObserved === 1
      ? 'Full squat recorded — hold upright to finish or continue for another rep.'
      : `${repsObserved} squats recorded — hold upright to finish.`;
  } else if (returnToStanding !== null) {
    stage = 'rising';
    cue = 'Stand tall and hold steady for a moment…';
  } else if (ascent !== null) {
    stage = 'rising';
    cue = 'Keep pressing up to full standing height.';
  } else if (bottomHeld) {
    stage = 'bottom_reached';
    cue = 'Good depth reached — stand back up smoothly.';
  } else if (descent !== null) {
    stage = 'descending';
    cue = currentAngle !== null && currentAngle <= 115
      ? 'Almost there — pause briefly at the bottom, then stand up.'
      : 'Squatting down — lower steadily within a comfortable range.';
  } else if (armed) {
    stage = 'ready_to_squat';
    cue = 'Ready — bend your knees into a controlled squat, then stand back up.';
  } else {
    stage = 'stand_first';
    cue = 'Stand tall for a moment so your starting position registers.';
  }

  return { stage, repsObserved, minAngle, currentAngle, cue };
}

export function assignSquatFramePhases(
  frames: readonly LocalFrame[],
  measurements: ReplayMeasureResult | SquatReplay,
): LocalFrame[] {
  const cycles = 'cycles' in measurements ? measurements.cycles : [];
  return frames.map((frame, index) => {
    const angle = measurements.samples[index]?.values.knee_angle ?? null;
    let phase = angle === null ? 'UNTRACKED' : 'TRACKED';
    for (const cycle of cycles) {
      if (frame.timestamp_ms < cycle.setup_ms || frame.timestamp_ms > cycle.completion_ms) continue;
      if (frame.timestamp_ms < cycle.descent_ms) phase = 'SETUP';
      else if (frame.timestamp_ms < cycle.bottom_ms) phase = 'DESCENT';
      else if (frame.timestamp_ms < cycle.ascent_ms) phase = 'BOTTOM';
      else if (frame.timestamp_ms < cycle.completion_ms) phase = 'ASCENT';
      else phase = 'STAND';
      break;
    }
    return { ...frame, angle, phase };
  });
}

export function estimateStandingHeight(points: readonly NormalizedPoint[]): number | null {
  const head = points[0];
  const ankles = [points[27], points[28]].filter((p) => pointQuality(p) >= MIN_VISIBILITY);
  if (!head || pointQuality(head) < 0.5 || !ankles.length) return null;
  const h = Math.max(...ankles.map((p) => p.y)) - head.y;
  return Number.isFinite(h) && h > 0.2 ? h : null;
}

/**
 * Detects when the user walks toward the camera to finish/pause capture
 * (subject height grows sharply or upper body fills frame while ankles drop out).
 */
export function detectApproachingCamera(
  points: readonly NormalizedPoint[],
  baselineHeight: number | null,
): boolean {
  if (!points.length) return false;
  const head = points[0];
  const shoulders = [points[11], points[12]].filter((p) => p && Number.isFinite(p.x) && Number.isFinite(p.y) && p.visibility >= 0.55);
  const hips = [points[23], points[24]].filter((p) => p && Number.isFinite(p.x) && Number.isFinite(p.y) && p.visibility >= 0.55);
  const ankles = [points[27], points[28]].filter((p) => pointQuality(p) >= MIN_VISIBILITY);

  if (baselineHeight && baselineHeight > 0.25 && head && pointQuality(head) >= 0.5 && ankles.length) {
    const currentHeight = Math.max(...ankles.map((p) => p.y)) - head.y;
    if (currentHeight >= baselineHeight * 1.32 && currentHeight >= 0.68) return true;
  }

  // Walking close to a laptop/phone camera: face & shoulders fill upper frame while ankles clip off bottom.
  if (ankles.length === 0 && shoulders.length > 0 && head && head.visibility >= 0.6) {
    const shoulderY = shoulders.reduce((sum, p) => sum + p.y, 0) / shoulders.length;
    const headCloseTop = head.y < 0.16;
    const shoulderSpan = shoulders.length === 2 ? Math.abs(shoulders[0].x - shoulders[1].x) : 0;
    const torsoH = hips.length
      ? Math.abs(hips.reduce((s, p) => s + p.y, 0) / hips.length - shoulderY)
      : 0;
    if (headCloseTop || shoulderSpan >= 0.34 || (baselineHeight && torsoH >= baselineHeight * 0.44)) {
      return true;
    }
  }
  return false;
}

/**
 * Removes trailing walk-up frames captured right before an approach-camera pause
 * while always preserving at least 12 usable frames spanning >= 1 second.
 */
export function trimTrailingApproachFrames(
  frames: readonly LocalFrame[],
  trimMs = 650,
): LocalFrame[] {
  if (frames.length <= 14) return [...frames];
  const lastTs = frames[frames.length - 1].timestamp_ms;
  const cutoff = lastTs - trimMs;
  const trimmed = frames.filter((f) => f.timestamp_ms <= cutoff);
  if (
    trimmed.length >= 12 &&
    trimmed[trimmed.length - 1].timestamp_ms - trimmed[0].timestamp_ms >= 1000
  ) {
    return trimmed;
  }
  return [...frames];
}

export interface GuidedReplayMoment {
  id: string;
  timestamp_ms: number;
  label: string;
  phase: 'SETUP' | 'DESCENT' | 'BOTTOM' | 'ASCENT' | 'STAND' | 'NOTE';
  angle: number | null;
  severity: 'good' | 'caution' | 'info';
  headline: string;
  narration: string;
}

/**
 * Builds frame-synced, non-diagnostic slow-motion coaching checkpoints directly
 * from real server-measured angles and cycle timestamps.
 */
export function buildGuidedReplayMoments(
  movement: Movement,
  view: LocalView,
  measurements: ReplayMeasureResult | SquatReplay,
): GuidedReplayMoment[] {
  const samples = measurements.samples;
  const kneeSamples = samples
    .map((s) => ({ ts: s.timestamp_ms, angle: s.values.knee_angle }))
    .filter((s): s is { ts: number; angle: number } => typeof s.angle === 'number' && Number.isFinite(s.angle));

  if (!kneeSamples.length) return [];

  const angleAt = (targetMs: number): number | null => {
    let best = kneeSamples[0];
    for (const s of kneeSamples) {
      if (Math.abs(s.ts - targetMs) < Math.abs(best.ts - targetMs)) best = s;
    }
    return Math.abs(best.ts - targetMs) <= 450 ? Math.round(best.angle) : null;
  };

  if (movement === 'squat' && view === 'side') {
    const cycles = 'cycles' in measurements ? measurements.cycles : [];
    const moments: GuidedReplayMoment[] = [];

    if (cycles.length > 0) {
      cycles.forEach((cycle, idx) => {
        const repNum = idx + 1;
        const setupAngle = angleAt(cycle.setup_ms);
        const repSamples = kneeSamples.filter(
          (s) => s.ts >= cycle.setup_ms && s.ts <= cycle.completion_ms,
        );
        const minPoint = repSamples.reduce(
          (best, s) => (s.angle < best.angle ? s : best),
          repSamples[0] ?? { ts: cycle.bottom_ms, angle: angleAt(cycle.bottom_ms) ?? 95 },
        );
        const bottomAngle = Math.round(minPoint.angle);
        const bottomSec = (minPoint.ts / 1000).toFixed(1);
        const descentSec = Math.max(0.1, (cycle.bottom_ms - cycle.descent_ms) / 1000);
        const totalSec = Math.max(0.2, (cycle.completion_ms - cycle.setup_ms) / 1000);

        if (idx === 0) {
          moments.push({
            id: `rep-${repNum}-setup`,
            timestamp_ms: cycle.setup_ms,
            label: `Rep ${repNum} · Start`,
            phase: 'SETUP',
            angle: setupAngle,
            severity: 'info',
            headline: `Standing start (${setupAngle ?? '—'}°)`,
            narration: `Here at ${(cycle.setup_ms / 1000).toFixed(1)} seconds, you begin Rep ${repNum} standing tall${setupAngle !== null ? ` with your knee near ${setupAngle} degrees` : ''}.`,
          });
        }

        const veryDeep = bottomAngle < 70;
        const controlledDepth = bottomAngle >= 70 && bottomAngle <= 105;
        const fastDrop = descentSec < 0.65;
        const depthHeadline = veryDeep
          ? `Rep ${repNum} bottom: ${bottomAngle}° (very deep flexion)`
          : controlledDepth
            ? `Rep ${repNum} bottom: ${bottomAngle}° (controlled depth)`
            : `Rep ${repNum} bottom: ${bottomAngle}° (above parallel)`;
        const depthNarration = veryDeep
          ? `See here at ${bottomSec} seconds — your knee bent to ${bottomAngle} degrees. That is very deep flexion. If you feel knee strain or heel lift, slow the descent and stop closer to 90 to 100 degrees.`
          : controlledDepth
            ? `See here at ${bottomSec} seconds — your knee bent to ${bottomAngle} degrees, reaching solid depth.${fastDrop ? ' Your drop was quick — try a steadier 2-second descent.' : ' Nice controlled tempo at the bottom.'}`
            : `See here at ${bottomSec} seconds — your knee bent to ${bottomAngle} degrees, staying above parallel. Try sitting your hips back slightly deeper if comfortable.`;

        moments.push({
          id: `rep-${repNum}-bottom`,
          timestamp_ms: minPoint.ts,
          label: `Rep ${repNum} · Bottom (${bottomAngle}°)`,
          phase: 'BOTTOM',
          angle: bottomAngle,
          severity: veryDeep || fastDrop ? 'caution' : 'good',
          headline: depthHeadline,
          narration: depthNarration,
        });

        const endAngle = angleAt(cycle.completion_ms);
        moments.push({
          id: `rep-${repNum}-stand`,
          timestamp_ms: cycle.completion_ms,
          label: `Rep ${repNum} · Finish`,
          phase: 'STAND',
          angle: endAngle,
          severity: 'good',
          headline: `Rep ${repNum} complete (${totalSec.toFixed(1)}s cycle)`,
          narration: `By ${(cycle.completion_ms / 1000).toFixed(1)} seconds you returned smoothly to standing${endAngle !== null ? ` at ${endAngle} degrees` : ''}, finishing Rep ${repNum} in ${totalSec.toFixed(1)} seconds.`,
        });
      });
      return moments;
    }

    // No complete cycle counted — pinpoint the deepest recorded bend and explain why clearly.
    const lowest = kneeSamples.reduce((best, s) => (s.angle < best.angle ? s : best), kneeSamples[0]);
    const highest = kneeSamples.reduce((best, s) => (s.angle > best.angle ? s : best), kneeSamples[0]);
    const lowAngle = Math.round(lowest.angle);
    const lowSec = (lowest.ts / 1000).toFixed(1);
    const hasStandingStart = kneeSamples.some((s) => s.ts < lowest.ts && s.angle >= 155);
    const hasStandingReturn = kneeSamples.some((s) => s.ts > lowest.ts && s.angle >= 155);

    const reasonText =
      lowAngle > 105
        ? `See here at ${lowSec} seconds — your knee only bent to ${lowAngle} degrees. To register a full squat, sit your hips back and bend toward 90 to 105 degrees within a comfortable range.`
        : !hasStandingStart
          ? `See here at ${lowSec} seconds — your knee reached ${lowAngle} degrees, but the recording did not catch a brief tall standing pause before you started descending.`
          : !hasStandingReturn
            ? `See here at ${lowSec} seconds — your knee reached ${lowAngle} degrees, but the recording paused before you stood all the way back up to 155 degrees.`
            : `See here at ${lowSec} seconds — your knee bent to ${lowAngle} degrees (from ${Math.round(highest.angle)}° standing). Try pausing briefly upright, at the bottom, and at the top.`;

    return [
      {
        id: 'squat-deepest',
        timestamp_ms: lowest.ts,
        label: `Deepest bend (${lowAngle}°)`,
        phase: 'BOTTOM',
        angle: lowAngle,
        severity: 'caution',
        headline: `Deepest recorded knee angle: ${lowAngle}° at ${lowSec}s`,
        narration: reasonText,
      },
    ];
  }

  const lowest = kneeSamples.reduce((best, s) => (s.angle < best.angle ? s : best), kneeSamples[0]);
  const lowAngle = Math.round(lowest.angle);
  const lowSec = (lowest.ts / 1000).toFixed(1);
  return [
    {
      id: 'movement-deepest',
      timestamp_ms: lowest.ts,
      label: `Peak bend (${lowAngle}°)`,
      phase: 'BOTTOM',
      angle: lowAngle,
      severity: 'info',
      headline: `Smallest projected knee angle: ${lowAngle}° at ${lowSec}s`,
      narration: `See here at ${lowSec} seconds — your projected knee angle reached ${lowAngle} degrees. Scrub in slow motion to inspect your balance and alignment.`,
    },
  ];
}

export function buildRepCoachCue(
  repCount: number,
  minKneeAngle: number | null,
  autoEnd: boolean,
): string {
  if (autoEnd) {
    return 'Nice work — full squat recorded. Hold tall for a moment to finish.';
  }
  const deep = minKneeAngle !== null && minKneeAngle <= 100;
  const shallow = minKneeAngle !== null && minKneeAngle > 118;

  if (repCount === 1) {
    if (deep) return 'Rep 1, awesome depth! Keep that smooth rhythm going.';
    if (shallow) return 'Rep 1 done. Try sitting just a little deeper on the next one if it feels comfortable.';
    return 'Rep 1, nice controlled start! Keep going at your own pace.';
  }
  if (repCount === 2) {
    if (shallow) return 'Rep 2, smooth control. See if you can sink a touch lower on rep 3.';
    return 'Rep 2, looking strong and steady. Great control.';
  }
  if (repCount === 3) {
    return 'Rep 3, awesome consistency! Keep going for more reps, or walk up to the camera when you are ready to pause and review.';
  }
  const rotating = [
    `Rep ${repCount}, solid form — keep breathing steady.`,
    `Rep ${repCount}, strong and controlled — great work.`,
    `Rep ${repCount}, smooth tempo — walk up to the camera whenever you want to pause and review.`,
  ];
  return rotating[(repCount - 4) % rotating.length];
}
