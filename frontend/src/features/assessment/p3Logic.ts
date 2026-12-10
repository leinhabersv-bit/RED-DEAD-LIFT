import type {
  CameraView,
  LandmarkFrame,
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
  supported: boolean;
  badge: string;
  cueId: string;
  preparation: string;
}> = [
  {
    id: 'squat',
    title: 'Bodyweight Squat',
    desc: 'Controlled descent and return. Side-view knee projection and repetition estimates.',
    defaultView: 'side',
    supported: true,
    badge: 'CORE SUPPORTED',
    cueId: 'assessment.squat.start',
    preparation: 'Place the camera at hip height. Face across the frame and keep both feet in view.',
  },
  {
    id: 'lunge',
    title: 'Forward Lunge',
    desc: 'Controlled split-stance descent. Capture & tracking preview.',
    defaultView: 'front',
    supported: true,
    badge: 'CAPTURE PREVIEW',
    cueId: 'assessment.lunge.start',
    preparation: 'Clear a step-length space and face the lens. Keep your full stance in frame.',
  },
  {
    id: 'deadlift',
    title: 'Hip Hinge / Deadlift',
    desc: 'Unloaded posterior chain hinge. Capture & tracking preview.',
    defaultView: 'side',
    supported: true,
    badge: 'CAPTURE PREVIEW',
    cueId: 'assessment.hip_hinge.start',
    preparation: 'Set the camera side-on at hip height and keep the movement unloaded.',
  },
  {
    id: 'running',
    title: 'Running Gait',
    desc: 'Protocol preview only — requires P1 high-frame-rate engine.',
    defaultView: 'side',
    supported: false,
    badge: 'UNAVAILABLE IN PREVIEW',
    cueId: 'assessment.running.start',
    preparation: 'The protocol uses a fixed side view with room for a full stride.',
  },
  {
    id: 'jump',
    title: 'Jump Landing',
    desc: 'Protocol preview only — requires P1 plyometric engine.',
    defaultView: 'front',
    supported: false,
    badge: 'UNAVAILABLE IN PREVIEW',
    cueId: 'assessment.jump.start',
    preparation: 'The protocol uses a front view that includes the full landing area.',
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
  if (!Number.isInteger(draft.experienceMonths) || draft.experienceMonths < 0 || draft.experienceMonths > 600) {
    return 'Enter training experience as a whole number between 0 and 600 months.';
  }
  if (!Number.isInteger(draft.sessionsPerWeek) || draft.sessionsPerWeek < 0 || draft.sessionsPerWeek > 21) {
    return 'Choose a valid weekly training frequency.';
  }
  if (draft.classification === 'athlete' && !draft.sport.trim()) {
    return 'Enter your primary sport or activity.';
  }
  return null;
}

export function validateDiscomfort(draft: OnboardingDraft): string | null {
  if (!Number.isInteger(draft.painLevel) || draft.painLevel < 0 || draft.painLevel > 10) {
    return 'Choose a valid discomfort rating between 0 and 10.';
  }
  if (draft.painLevel > 0 && draft.painRegions.length === 0) {
    return 'Select at least one body region where you experience discomfort.';
  }
  return null;
}

export function validateOnboarding(draft: OnboardingDraft): string | null {
  return validateActivity(draft) ?? validateDiscomfort(draft) ??
    (draft.consent ? null : 'Confirm consent to local camera-based movement screening.');
}

export function evaluateLocalSafety(draft: OnboardingDraft, dataMode: SafetyDecision['data_mode'] = 'synthetic'): SafetyDecision {
  const now = new Date().toISOString();
  if (draft.urgentSymptoms) {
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
        data_mode: dataMode,
      },
      critical_information_complete: true,
      data_mode: dataMode,
    };
  }

  if (
    !draft.consent ||
    draft.worsening ||
    draft.restrictions.trim().length > 0 ||
    draft.injuryHistory.trim().length > 0 ||
    draft.painLevel > 0 ||
    draft.painRegions.length > 0
  ) {
    const reasons: string[] = [];
    if (!draft.consent) reasons.push('Consent has not been granted.');
    if (draft.painLevel > 0 || draft.painRegions.length > 0) {
      reasons.push(
        `Current discomfort reported (${draft.painRegions.join(', ') || 'unspecified'}, ${draft.painLevel}/10).`,
      );
    }
    if (draft.restrictions.trim() || draft.injuryHistory.trim()) {
      reasons.push('Previous injury or active activity restriction reported.');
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
        data_mode: dataMode,
      },
      critical_information_complete: true,
      data_mode: dataMode,
    };
  }

  return {
    id: 'local-eligible',
    status: 'eligible',
    assessed_at: now,
    session_id: null,
    permitted_movements: ['squat', 'lunge', 'deadlift'],
    restricted_movements: ['running', 'jump'],
    restrictions: [
      {
        movement: 'running',
        kind: 'avoid',
        reason: 'Running gait requires P1 high-frame-rate engine.',
      },
      {
        movement: 'jump',
        kind: 'avoid',
        reason: 'Jump landing requires P1 plyometric engine.',
      },
    ],
    reasons: [
      dataMode === 'real'
        ? 'No discomfort or restrictions reported. This screening cannot provide clinical clearance.'
        : 'Synthetic demo pre-screen passed (no discomfort or restrictions reported). Not clinical clearance.',
    ],
    referral: null,
    alert: null,
    critical_information_complete: true,
    data_mode: dataMode,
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

export function computeAngle(
  a: { x: number; y: number },
  b: { x: number; y: number },
  c: { x: number; y: number },
): number | null {
  const u = [a.x - b.x, a.y - b.y];
  const v = [c.x - b.x, c.y - b.y];
  const denom = Math.hypot(u[0], u[1]) * Math.hypot(v[0], v[1]);
  if (!denom || !Number.isFinite(denom)) return null;
  const cos = Math.max(-1, Math.min(1, (u[0] * v[0] + u[1] * v[1]) / denom));
  return Math.round((Math.acos(cos) * 180) / Math.PI);
}

export function computeSideKneeAngle(
  landmarks: NormalizedPoint[],
  view: LocalView,
  width: number,
  height: number,
  lockedSide?: 'left' | 'right' | null,
): number | null {
  if (view !== 'side' || width <= 0 || height <= 0) return null;
  const inspection = inspectCapture(landmarks, 'side', lockedSide);
  if (!inspection.usable) return null;
  const ids = inspection.side === 'right' ? [24, 26, 28] : [23, 25, 27];
  const pts = ids.map((id) => ({
    x: landmarks[id].x * width,
    y: landmarks[id].y * height,
  }));
  return computeAngle(pts[0], pts[1], pts[2]);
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

export function toContractLandmarkFrames(
  frames: readonly LocalFrame[],
  view: CameraView,
  dataMode: 'real' | 'synthetic',
): LandmarkFrame[] {
  return frames.map((f, idx) => ({
    captured_at: f.capturedAt ?? new Date(Date.now() - (frames[frames.length - 1].timestamp_ms - f.timestamp_ms)).toISOString(),
    frame_index: idx,
    coordinate_system: 'image_normalized_mediapipe',
    orientation: {
      view,
      rotation_degrees: 0,
      mirrored: false,
    },
    landmarks: f.landmarks.map((pt) => ({
      position: { x: pt.x, y: pt.y, z: pt.z },
      visibility: pt.visibility,
      confidence: pt.visibility,
    })),
    data_mode: dataMode,
  }));
}

export function generateSyntheticSquatFrame(tSec: number): NormalizedPoint[] {
  const cycle = (1 - Math.cos(((tSec % 3) * 2 * Math.PI) / 3)) / 2;
  const pts: NormalizedPoint[] = Array.from({ length: 33 }, () => ({
    x: 0,
    y: 0,
    z: 0,
    visibility: 0,
  }));
  const set = (i: number, x: number, y: number) => {
    pts[i] = { x: x / 400, y: y / 250, z: 0, visibility: 0.96 };
  };
  const hx = 194 - 44 * cycle;
  const hy = 122 + 44 * cycle;
  const kx = 207 + 38 * cycle;
  const ky = 178 + 10 * cycle;
  const coords: Array<[number, number, number]> = [
    [0, hx + 22 * cycle, hy - 88 + 14 * cycle],
    [11, hx + 14 * cycle, hy - 62],
    [12, hx + 22 * cycle, hy - 60],
    [13, hx + 44 * cycle, hy - 48],
    [14, hx + 50 * cycle, hy - 46],
    [15, hx + 80 * cycle, hy - 42],
    [16, hx + 86 * cycle, hy - 40],
    [23, hx, hy],
    [24, hx + 8, hy + 2],
    [25, kx, ky],
    [26, kx + 8, ky + 2],
    [27, 206, 226],
    [28, 214, 226],
    [31, 231, 230],
    [32, 239, 230],
  ];
  coords.forEach(([i, x, y]) => set(i, x, y));
  return pts;
}

export const CAPTURE_LIMIT_MS = 19000;

export type SquatCycle = {
  phase: 'SETUP' | 'TOP' | 'DESCENT' | 'BOTTOM' | 'ASCENT';
  since: number;
  completed: boolean;
};

export function nextSquatCycle(previous: SquatCycle | null, angle: number, elapsed: number): SquatCycle {
  const state: SquatCycle = previous ?? { phase: 'SETUP', since: elapsed, completed: false };
  const enter = (phase: SquatCycle['phase'], completed = false) => ({ phase, since: elapsed, completed });
  switch (state.phase) {
    case 'SETUP': return angle >= 155 ? enter('TOP') : state;
    case 'TOP': return angle < 145 ? enter(elapsed - state.since >= 120 ? 'DESCENT' : 'SETUP') : { ...state, completed: false };
    case 'DESCENT':
      if (angle <= 105 && elapsed - state.since >= 180) return enter('BOTTOM');
      return angle >= 155 ? enter('TOP') : state;
    case 'BOTTOM':
      return angle > 115 ? enter(elapsed - state.since >= 90 ? 'ASCENT' : 'DESCENT') : state;
    case 'ASCENT':
      if (angle >= 155) return enter('TOP', elapsed - state.since >= 180);
      return angle <= 105 ? enter('BOTTOM') : state;
  }
}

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

export function smoothAngle(previous: number | null, measured: number | null, deltaMs: number): number | null {
  if (previous === null || measured === null || deltaMs <= 0 || deltaMs > 300) return measured;
  return previous + (measured - previous) * (1 - Math.exp(-deltaMs / 85));
}

export function captureIsReviewable(
  frames: readonly LocalFrame[],
  quality: { observed: number; accepted: number },
): boolean {
  return frames.length >= 12 && frames[frames.length - 1].timestamp_ms - frames[0].timestamp_ms >= 1000 &&
    (captureQualityPercent(quality.observed, quality.accepted) ?? 0) >= 65;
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
