import type {
  Movement,
  SafetyDecision,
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

export const CAPTURE_LIMIT_MS = 19000;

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
  const orientation = shoulderRatio === null ? 'unknown' : shoulderRatio < 0.4 ? 'side' : shoulderRatio > 0.67 ? 'front' : 'oblique';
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
