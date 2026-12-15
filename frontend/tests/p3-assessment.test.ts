import type { NormalizedPoint } from '../src/features/assessment/p3Types.ts';
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  appendReplay,
  supportsMeasuredView,
  canOfferReviewGuidance,
  assignSquatFramePhases,
  buildGuidedReplayMoments,
  buildRepCoachCue,
  captureQualityPercent,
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
  estimateKneeAnglePreview,
  evaluateLocalSafety,
  inspectCapture,
  isMovementAllowed,
  nearestFrameIndex,
  nextCalibration,
  smoothVisibleLandmarks,
  trimTrailingApproachFrames,
  inspectPosition,
  validateActivity,
  validateDiscomfort,
  validateOnboarding,
} from '../src/features/assessment/p3Logic.ts';
import type { OnboardingDraft } from '../src/features/assessment/p3Types.ts';
import { rankCoachVoice, splitIntoNaturalSentences } from '../src/features/voice/voicePlayer.ts';

import {
  adaptServerSafety,
  reconcileServerSafety,
  fetchSignedInProfile,
  mapBodyRegion,
  measureCapturedBatch,
  persistDiscomfortStop,
  reviewCapturedReplay,
  submitOnboardingAndSafety,
  toBackendProfilePayload,
  toBackendSafetyIntake,
} from '../src/features/assessment/p3Api.ts';

function sampleSquatPose(tSec: number): NormalizedPoint[] {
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

const baseDraft: OnboardingDraft = {
  classification: 'non_athlete',
  age: 30,
  sport: '',
  experienceMonths: 6,
  sessionsPerWeek: 2,
  injuryHistory: '',
  restrictions: '',
  worsening: false,
  urgentSymptoms: false,
  painRegions: [],
  painLevel: 0,
  consent: true,
};

test('public assessment permits on-device capture only after consent and safety screening', async () => {
  const ready = await submitOnboardingAndSafety(baseDraft);
  assert.equal(ready.sourceMode, 'local');
  assert.equal(ready.screening, null);
  assert.equal(ready.safety.data_mode, 'real');
  assert.equal(isMovementAllowed(ready.safety, 'squat'), true);
  assert.equal(isMovementAllowed(ready.safety, 'running'), true);
  assert.equal(isMovementAllowed(ready.safety, 'jump'), true);

  const restricted = await submitOnboardingAndSafety({ ...baseDraft, restrictions: 'No lifting' });
  assert.equal(isMovementAllowed(restricted.safety, 'squat'), false);
  assert.equal(isMovementAllowed(restricted.safety, 'running'), false);
  assert.equal(isMovementAllowed(restricted.safety, 'jump'), false);
  const urgent = await submitOnboardingAndSafety({ ...baseDraft, urgentSymptoms: true, consent: false });
  assert.equal(urgent.safety.status, 'urgent');
  assert.deepEqual(urgent.safety.permitted_movements, []);
  await assert.rejects(submitOnboardingAndSafety({ ...baseDraft, consent: false }), /consent/i);
});

test('validateOnboarding enforces consent, athlete sport, and pain regions', () => {
  assert.ok(validateOnboarding({ ...baseDraft, consent: false }));
  assert.ok(validateOnboarding({ ...baseDraft, classification: 'athlete', sport: '  ' }));
  assert.ok(validateOnboarding({ ...baseDraft, painLevel: 3, painRegions: [] }));
  assert.equal(validateOnboarding(baseDraft), null);
});

test('intake steps validate the fields visible before consent', () => {
  const draft = { ...baseDraft, consent: false, painLevel: 3 };
  assert.equal(validateActivity(draft), null);
  assert.ok(validateActivity({ ...draft, experienceMonths: 601 }));
  assert.ok(validateDiscomfort(draft));
  assert.equal(validateDiscomfort({ ...draft, painRegions: ['Knees'] }), null);
  assert.ok(validateOnboarding({ ...draft, painRegions: ['Knees'] }));
});

test('evaluateLocalSafety enforces urgent > consult > eligible precedence', () => {
  const urgent = evaluateLocalSafety({
    ...baseDraft,
    urgentSymptoms: true,
    worsening: true,
    painLevel: 4,
    painRegions: ['Knee'],
  });
  assert.equal(urgent.status, 'urgent');
  assert.equal(isMovementAllowed(urgent, 'squat'), false);

  const consult = evaluateLocalSafety({ ...baseDraft, painLevel: 2, painRegions: ['Knee'] });
  assert.equal(consult.status, 'consult');
  assert.equal(isMovementAllowed(consult, 'squat'), false);

  const eligible = evaluateLocalSafety(baseDraft);
  assert.equal(eligible.status, 'eligible');
  assert.equal(isMovementAllowed(eligible, 'squat'), true);
  assert.equal(isMovementAllowed(eligible, 'jump'), true);
});

test('inspectCapture validates framing and side selection', () => {
  const pts = sampleSquatPose(0);
  const sideOk = inspectCapture(pts, 'side');
  assert.equal(sideOk.usable, true);

  const clipped = pts.map((p, idx) => (idx === 27 ? { ...p, y: 0.99 } : p));
  assert.equal(inspectCapture(clipped, 'front').usable, false);
});

test('nextCalibration requires 1.2s continuous visibility and resets on occlusion', () => {
  let cal = { since: null, last: null, ready: false, progress: 0 };
  for (let t = 0; t <= 1200; t += 100) {
    cal = nextCalibration(cal, t, 0.9);
  }
  assert.equal(cal.ready, true);
  assert.equal(cal.progress, 100);

  cal = nextCalibration(cal, 1300, 0.2);
  assert.equal(cal.ready, false);
  assert.equal(cal.progress, 0);

  cal = nextCalibration({ since: 0, last: 1000, ready: false, progress: 80 }, 1700, 0.9);
  assert.equal(cal.ready, false);
});

test('appendReplay and nearestFrameIndex maintain chronological bounded buffer', () => {
  const pts = sampleSquatPose(0);
  let frames = appendReplay([], {
    timestamp_ms: 100,
    landmarks: pts,
    aspect: 1.6,
    angle: 170,
    phase: 'TOP',
  }, 2);
  frames = appendReplay(frames, {
    timestamp_ms: 200,
    landmarks: pts,
    aspect: 1.6,
    angle: 150,
    phase: 'DESCENT',
  }, 2);
  frames = appendReplay(frames, {
    timestamp_ms: 300,
    landmarks: pts,
    aspect: 1.6,
    angle: 95,
    phase: 'BOTTOM',
  }, 2);
  assert.deepEqual(
    frames.map((f) => f.timestamp_ms),
    [200, 300],
  );
  assert.equal(nearestFrameIndex(frames, 210), 0);
  assert.equal(nearestFrameIndex(frames, 2000), null);
});


test('consent and restrictions cannot authorize movement', () => {
  assert.equal(isMovementAllowed(evaluateLocalSafety({ ...baseDraft, consent: false }), 'squat'), false);
  const eligible = evaluateLocalSafety(baseDraft);
  assert.equal(isMovementAllowed({ ...eligible, restricted_movements: ['squat'] }, 'squat'), false);
  assert.equal(isMovementAllowed(evaluateLocalSafety({ ...baseDraft, restrictions: 'No squats' }), 'squat'), false);
});

test('quality share includes rejected observations', () => {
  assert.equal(captureQualityPercent(100, 65), 65);
  assert.equal(captureQualityPercent(0, 0), null);
  assert.equal(captureQualityPercent(10, 11), null);
});

test('locked tracking side does not switch to the other leg', () => {
  const pts = sampleSquatPose(0);
  pts[27].visibility = 0;
  assert.equal(inspectCapture(pts, 'side', 'left').usable, false);
  assert.equal(inspectCapture(pts, 'side', 'right').usable, true);
});

test('live movement feedback describes visible changes and ignores tracking gaps', () => {
  const start = { timestamp_ms: 0, landmarks: sampleSquatPose(0), aspect: 1.6, angle: null, phase: 'UNKNOWN' };
  const bottom = { ...start, timestamp_ms: 300, landmarks: sampleSquatPose(1.5) };
  assert.equal(motionCue(start, bottom, 'squat'), 'Hips moving down');
  assert.equal(motionCue(bottom, { ...start, timestamp_ms: 600 }, 'squat'), 'Hips moving up');
  assert.equal(motionCue(start, { ...bottom, landmarks: [] }, 'jump'), '');
  assert.equal(motionCue(start, { ...bottom, timestamp_ms: 800 }, 'deadlift'), '');
});

test('poor capture coverage or a short window withholds the dossier', () => {
  const frames = Array.from({ length: 13 }, (_, i) => ({
    timestamp_ms: i * 90,
    landmarks: sampleSquatPose(i / 10),
    aspect: 1.6,
    angle: null,
    phase: 'UNKNOWN',
  }));
  const good = { observed: 100, accepted: 65 };
  assert.match(reviewBlocker(frames.slice(0, 8), good)!, /8\/12/);
  assert.match(reviewBlocker(frames.slice(0, 12), good)!, /one second/);
  assert.match(reviewBlocker(frames, { observed: 100, accepted: 50 })!, /65%/);
  assert.equal(reviewBlocker(frames, good), null);
  assert.equal(captureIsReviewable(frames, { observed: 150, accepted: 50 }), false);
  assert.equal(captureIsReviewable(frames.slice(0, 5), { observed: 150, accepted: 140 }), false);
  assert.equal(captureIsReviewable(frames, { observed: 150, accepted: 140 }), true);
});

test('the quality gate identifies missing landmarks and distant subjects', () => {
  assert.match(inspectPosition([], 'side', 1.6).guidance ?? '', /head and feet/);
  const distant = sampleSquatPose(0).map(point => ({ ...point, y: 0.45 + point.y * 0.2 }));
  assert.match(inspectPosition(distant, 'side', 1.6).guidance ?? '', /move closer/i);
});

test('out-of-range intake training values cannot reach safety submission', () => {
  assert.match(validateOnboarding({ ...baseDraft, experienceMonths: 601 }) ?? '', /experience/);
  assert.match(validateOnboarding({ ...baseDraft, sessionsPerWeek: -1 }) ?? '', /frequency/);
});

test('overlay smoothing preserves current visibility and resets on a tracking gap', () => {
  const previous = [{ x: 0.3, y: 0.3, z: 0, visibility: 0.99 }];
  const current = [{ x: 0.6, y: 0.4, z: 0, visibility: 0.8 }];
  const [smoothed] = smoothVisibleLandmarks(previous, current, 25);
  assert.ok(smoothed.x > 0.3 && smoothed.x < 0.6);
  assert.equal(smoothed.visibility, 0.8);
  assert.equal(smoothVisibleLandmarks(previous, current, 500), current);
  const hidden = [{ ...current[0], visibility: 0.2 }];
  assert.deepEqual(smoothVisibleLandmarks(previous, hidden, 25), hidden);
});

test('toBackendProfilePayload and toBackendSafetyIntake map P3 draft to P2 backend schemas', () => {
  const profile = toBackendProfilePayload({
    ...baseDraft,
    classification: 'athlete',
    sport: 'Basketball',
    experienceMonths: 18,
    sessionsPerWeek: 5,
  });
  assert.equal(profile.classification, 'athlete');
  assert.equal(profile.training_experience, 'intermediate');
  assert.equal(profile.activity_level, 'high');
  assert.equal(profile.primary_sport, 'Basketball');

  const intake = toBackendSafetyIntake({
    ...baseDraft,
    painLevel: 2,
    painRegions: ['Knees'],
    restrictions: 'Avoid deep flexion',
  });
  assert.equal(intake.has_current_symptoms, true);
  assert.equal(intake.current_symptoms[0]?.region, 'knee');
  assert.equal(intake.professional_clearance.status, 'unknown');
  assert.equal(intake.red_flags.fainting_or_loss_of_consciousness, false);
  assert.equal(mapBodyRegion('Ankles & feet'), 'ankle');
});

test('submitOnboardingAndSafety integrates P2 profile 409->PATCH, safety, and screening when token is provided', async () => {
  const calls: Array<{ url: string; method: string }> = [];
  const origFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method || 'GET';
    calls.push({ url, method });
    if (url === '/api/profile' && method === 'POST') {
      return new Response(JSON.stringify({ detail: 'exists' }), { status: 409 });
    }
    if (url === '/api/profile' && method === 'PATCH') {
      return new Response(JSON.stringify({ id: 'u1' }), { status: 200 });
    }
    if (url === '/api/safety/check') {
      return new Response(
        JSON.stringify({
          status: 'eligible',
          explanation: 'Eligible for screening.',
          escalation_message: null,
          allowed_movements: ['squat', 'lunge'],
        }),
        { status: 200 },
      );
    }
    if (url === '/api/screening/generate') {
      return new Response(
        JSON.stringify({
          safety: { status: "eligible", allowed_movements: ["squat"] },
          movements: [
            { movement: 'squat', variant: null, selected: true, explanation: 'Primary squat screen.' },
          ],
        }),
        { status: 200 },
      );
    }
    return new Response('{}', { status: 404 });
  }) as typeof fetch;

  try {
    const res = await submitOnboardingAndSafety(baseDraft, () => 'test-jwt');
    assert.equal(res.sourceMode, 'api');
    assert.equal(res.safety.status, 'eligible');
    assert.equal(res.screening?.status, 'ready');
    assert.deepEqual(
      calls.map((c) => `${c.method} ${c.url}`),
      [
        'POST /api/profile',
        'PATCH /api/profile',
        'POST /api/safety/check',
        'POST /api/screening/generate',
      ],
    );

    calls.length = 0;
    await persistDiscomfortStop(() => 'test-jwt');
    assert.deepEqual(
      calls.map((c) => `${c.method} ${c.url}`),
      ['POST /api/safety/check'],
    );
  } finally {
    globalThis.fetch = origFetch;
  }
});

test('5 red flags & clearanceStatus enforce safety holds and reviewCapturedReplay/fetchSignedInProfile integrate backend', async () => {
  const redFlagBlocked = evaluateLocalSafety({
    ...baseDraft,
    redFlags: {
      chest_pain: true,
      difficulty_breathing: false,
      fainting_or_loss_of_consciousness: false,
      new_numbness_or_weakness: false,
      unable_to_bear_weight: false,
    },
  });
  assert.equal(redFlagBlocked.status, 'urgent');

  const notCleared = evaluateLocalSafety({ ...baseDraft, clearanceStatus: 'not_cleared' });
  assert.equal(notCleared.status, 'consult');

  const origFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url === '/api/profile') {
      return new Response(JSON.stringify({ age: 30, classification: 'athlete', primary_sport: 'Running', training_days_per_week: 4, fitness_goals: ['Endurance'] }), { status: 200 });
    }
    if (url === '/api/replay/review') {
      return new Response(JSON.stringify({ duration_ms: 4200, longest_gap_ms: 110, measurements: {} }), { status: 200 });
    }
    return new Response('{}', { status: 404 });
  }) as typeof fetch;

  try {
    const profile = await fetchSignedInProfile(() => 'jwt-1');
    assert.equal(profile?.age, 30);
    assert.equal(profile?.primary_sport, 'Running');

    const review = await reviewCapturedReplay([
      { timestamp_ms: 0, values: { knee_angle: 170, left_knee_degrees: 170, right_knee_degrees: null, hip_height_pct: null, knee_spacing_pct: null } },
      { timestamp_ms: 4200, values: { knee_angle: 95, left_knee_degrees: 95, right_knee_degrees: null, hip_height_pct: null, knee_spacing_pct: null } },
    ]);
    assert.equal(review?.duration_ms, 4200);
    assert.equal(review?.longest_gap_ms, 110);
  } finally {
    globalThis.fetch = origFetch;
  }
});

test('estimateKneeAnglePreview computes side-view projected knee angle and withholds front view', () => {
  const squatBottom = sampleSquatPose(1.5);
  const angle = estimateKneeAnglePreview(squatBottom, 'side', 400 / 250, 'left');
  assert.ok(angle !== null && angle > 40 && angle < 170);
  assert.equal(estimateKneeAnglePreview(squatBottom, 'front', 400 / 250, null), null);
});

test('a newer server hold blocks capture even after an eligible first check', async () => {
  const original = globalThis.fetch;
  globalThis.fetch = async input => {
    if (input === '/api/profile') return Response.json({});
    if (input === '/api/safety/check') return Response.json({ status: 'eligible', allowed_movements: ['squat'] });
    return Response.json({
      safety: { status: 'consult', allowed_movements: [] },
      movements: [{ movement: 'squat', selected: true }],
    });
  };
  try {
    const result = await submitOnboardingAndSafety(baseDraft, () => 'test-jwt');
    assert.equal(result.safety.status, 'consult');
    assert.equal(result.screening, null);
  } finally {
    globalThis.fetch = original;
  }
});


test('signed-in profile refuses missing age instead of inventing it', () => {
  assert.throws(() => toBackendProfilePayload({ ...baseDraft, age: undefined }), /enter your age/i);
});

test('signed-in injury preserves the local safety hold without uploading invented data', async () => {
  const original = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async () => { calls++; return Response.json({}); };
  try {
    const result = await submitOnboardingAndSafety({ ...baseDraft, injuryHistory: 'Previous ankle injury' }, () => 'token');
    assert.equal(result.safety.status, 'consult');
    assert.equal(result.sourceMode, 'local');
    assert.equal(calls, 0);
  } finally {
    globalThis.fetch = original;
  }
});


test('measurement response rejects missing, out-of-range and non-numeric evidence', async () => {
  const frames = Array.from({ length: 12 }, (_, i) => ({
    timestamp_ms: i * 100, aspect: 1.6, landmarks: sampleSquatPose(i / 10), angle: null, phase: 'UNKNOWN',
  }));
  const values = { knee_angle: 135, left_knee_degrees: 135, right_knee_degrees: null, hip_height_pct: null, knee_spacing_pct: null };
  const valid = { side:'left', reason:'no_squat_detected', cycles:[], samples: frames.map(frame => ({ timestamp_ms: frame.timestamp_ms, values: { ...values } })), repetition_timestamps_ms: [] };
  const original = globalThis.fetch;
  try {
    for (const result of [null, { ...valid, samples: {} }, { ...valid, repetition_timestamps_ms: ['100'] }, { ...valid, repetition_timestamps_ms: [101] }, { ...valid, repetition_timestamps_ms: [100,100] }, { ...valid, repetition_timestamps_ms: [200,100] },
      { ...valid, samples: valid.samples.map(sample => ({ ...sample, values: { ...values, knee_angle: 181 } })) },
      { ...valid, samples: valid.samples.map(sample => ({ ...sample, values: { ...values, knee_angle: '135' } })) },
      { ...valid, samples: valid.samples.map(sample => ({ ...sample, values: {} })) }]) {
      globalThis.fetch = async () => new Response(JSON.stringify(result), { status: 200 });
      await assert.rejects(measureCapturedBatch('squat', 'side', frames, new AbortController().signal), /incomplete report/);
    }
    globalThis.fetch = async () => new Response(JSON.stringify(valid), { status: 200 });
    assert.deepEqual(await measureCapturedBatch('squat', 'side', frames, new AbortController().signal), valid);
  } finally { globalThis.fetch = original; }
});

test('discomfort stop requests a safety hold without inventing a pain score or symptom answers', async () => {
  const original = globalThis.fetch;
  const calls: Array<{ url: string; body: any }> = [];
  try {
    globalThis.fetch = async (input, init) => {
      calls.push({ url: String(input), body: JSON.parse(String(init?.body)) });
      return new Response('{}', { status: 200 });
    };
    await persistDiscomfortStop(() => 'test-token');
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, '/api/safety/check');
    assert.equal(calls[0].body.has_current_symptoms, true);
    assert.equal(calls[0].body.professional_clearance.status, 'unknown');
    assert.deepEqual(calls[0].body.red_flags, {});
    assert.equal('intensity' in calls[0].body, false);
    assert.equal(evaluateLocalSafety({ ...baseDraft, clearanceStatus: 'unknown' }).status, 'consult');
  } finally { globalThis.fetch = original; }
});


test('consented account symptom reports retain the local hold and distinct body sides', async () => {
  const original = globalThis.fetch;
  const calls: Array<{ url: string; body: any }> = [];
  try {
    globalThis.fetch = async (input, init) => {
      calls.push({ url: String(input), body: JSON.parse(String(init?.body)) });
      return Response.json(String(input) === '/api/safety/check' ? { status: 'eligible', allowed_movements: ['squat'] } : {});
    };
    const result = await submitOnboardingAndSafety({ ...baseDraft, painRegions: ['Left knee', 'Right knee'], painLevel: 3, saveDetailedHistory: true, painDurationMinutes: 15,
      painDetails: { 'Left knee': { type: 'aching', onset: 'gradual', timing: 'after_activity', trend: 'unchanged' } } }, () => 'test-token');
    assert.equal(result.safety.status, 'consult');
    assert.equal(result.screening, null);
    assert.equal(calls.some(call => call.url === '/api/screening/generate'), false);
    const reports = calls.filter(call => call.url === '/api/pain').map(call => call.body);
    assert.deepEqual(reports.map(r => [r.pain_type,r.onset,r.activity_related_symptoms.timing,r.progression]),
      [['aching','gradual','after_activity','unchanged'],['unknown','unknown','unknown','unknown']]);
    assert.deepEqual(reports.map(report => [report.region, report.side, report.duration_minutes]), [['knee','left',15],['knee','right',15]]);
    assert.ok(result.reportingNote);
  } finally { globalThis.fetch = original; }
});

test('explicit urgent symptom flags do not manufacture other urgent symptoms', () => {
  const intake = toBackendSafetyIntake({ ...baseDraft, urgentSymptoms: true, redFlags: {
    chest_pain: true, difficulty_breathing: false, fainting_or_loss_of_consciousness: false, new_numbness_or_weakness: false, unable_to_bear_weight: false,
  } });
  assert.equal(intake.red_flags.chest_pain, true);
  assert.equal(intake.red_flags.fainting_or_loss_of_consciousness, false);
  assert.equal(intake.red_flags.unable_to_bear_weight, false);
});

test('discomfort stop reports failure instead of claiming a server hold', async () => {
  const original = globalThis.fetch;
  try {
    globalThis.fetch = async () => new Response('{}', { status: 503 });
    assert.equal(await persistDiscomfortStop(() => 'test-token'), 'unconfirmed');
    globalThis.fetch = async () => Response.json({ status: 'consult' });
    assert.equal(await persistDiscomfortStop(() => 'test-token'), 'accepted');
  } finally { globalThis.fetch = original; }
});


test('an urgent server decision takes precedence over a local consult hold', async () => {
  const original = globalThis.fetch;
  try {
    globalThis.fetch = async input => Response.json(String(input) === '/api/safety/check'
      ? { status: 'urgent', allowed_movements: [], explanation: 'Urgent account safety history', escalation_message: 'Seek urgent review' }
      : {});
    const result = await submitOnboardingAndSafety({ ...baseDraft, painRegions: ['Left knee'], painLevel: 2 }, () => 'test-token');
    assert.equal(result.safety.status, 'urgent');
    assert.equal(result.screening, null);
  } finally { globalThis.fetch = original; }
});


test('empty or invalid server permission cannot open a movement session', async () => {
  const original = globalThis.fetch;
  const calls: string[] = [];
  try {
    globalThis.fetch = async input => {
      calls.push(String(input));
      return Response.json(String(input) === '/api/safety/check' ? {status:'eligible', allowed_movements:['unknown_exercise']} : {});
    };
    const result = await submitOnboardingAndSafety(baseDraft, () => 'token');
    assert.deepEqual(result.safety.permitted_movements, []);
    assert.equal(result.screening, null);
    assert.equal(calls.includes('/api/screening/generate'), false);
  } finally {globalThis.fetch = original;}
});

test('reassessment without new history consent does not duplicate symptom records', async () => {
  const original = globalThis.fetch;
  const calls: string[] = [];
  try {
    globalThis.fetch = async input => {
      calls.push(String(input));
      return Response.json(String(input) === '/api/safety/check' ? {status:'consult', allowed_movements:[]} : {});
    };
    const result = await submitOnboardingAndSafety({...baseDraft,painRegions:['Left knee'],painLevel:3,painDurationMinutes:10,saveDetailedHistory:false}, () => 'token');
    assert.equal(result.safety.status, 'consult');
    assert.ok(calls.includes('/api/safety/check'));
    assert.equal(calls.includes('/api/pain'), false);
  } finally {globalThis.fetch = original;}
});

test('profile payload preserves saved categories and exact training days', () => {
  const profile = toBackendProfilePayload({...baseDraft,trainingExperience:'advanced',activityLevel:'very_high',sessionsPerWeek:6});
  assert.equal(profile.training_experience, 'advanced');
  assert.equal(profile.activity_level, 'very_high');
  assert.equal(profile.training_days_per_week, 6);
});


test('server screening reconciles stricter decisions and conflicting permissions', () => {
  const first = adaptServerSafety({status:'eligible',allowed_movements:['squat','lunge'],restricted_movements:['lunge']})!;
  const latest = adaptServerSafety({status:'urgent',allowed_movements:['squat'],explanation:'Urgent warning',escalation_message:'Stop physical testing'})!;
  assert.deepEqual(first.permitted_movements,['squat']);
  const result = reconcileServerSafety(first,latest);
  assert.equal(result.status,'urgent');
  assert.deepEqual(result.permitted_movements,[]);
  assert.equal(result.referral?.message,'Stop physical testing');
  assert.equal(adaptServerSafety({status:'invalid'}),null);
});

test('unreviewed symptoms remain unknown rather than false', () => {
  const intake = toBackendSafetyIntake({...baseDraft,redFlagsReviewed:false});
  assert.equal(intake.red_flags.chest_pain,null);
  assert.equal(evaluateLocalSafety({...baseDraft,redFlagsReviewed:false}).status,'consult');
  assert.ok(validateDiscomfort({...baseDraft,redFlagsReviewed:false}));
});

test('omitted history choice cannot save detailed injury or symptom records', async () => {
  const original = globalThis.fetch;
  const calls: string[] = [];
  try {
    globalThis.fetch = async input => {
      calls.push(String(input));
      return Response.json(String(input) === '/api/safety/check' ? {status:'consult', allowed_movements:[]} : {});
    };
    const draft = { ...baseDraft, injuryHistory: 'Old strain', injuryDate: '2024-04-01', painRegions: ['Left knee'],
      painLevel: 3, painDurationMinutes: 10, saveDetailedHistory: undefined };
    assert.equal(toBackendSafetyIntake(draft).injury_history_confirmed, false);
    await submitOnboardingAndSafety(draft, () => 'test-token');
    assert.deepEqual(calls, ['/api/profile', '/api/safety/check']);
  } finally { globalThis.fetch = original; }
});


// Synthetic measurement fixtures test the descriptive preview only. They do not establish clinical validity.
import { squatObservations, describeRepChange } from '../src/features/assessment/repetitionEvidence.ts';
import { bottomPoses, compareBottomPoses } from '../src/features/assessment/localComparison.ts';
import type { ReplayMeasureResult } from '../src/types/contracts.ts';
import type { CompletedAssessment } from '../src/features/assessment/p3Types.ts';

function v14MeasuredFixture(angles: (number|null)[], ends: number[] = [800]): ReplayMeasureResult {
  return {samples:angles.map((angle,index)=>({timestamp_ms:index*100,values:{knee_angle:angle,left_knee_degrees:angle,right_knee_degrees:null,hip_height_pct:null,knee_spacing_pct:null}})),repetition_timestamps_ms:ends};
}
test('V14 observations use real server repetition boundaries and exact minimum timestamp',()=>{
  const a=v14MeasuredFixture([170,160,140,115,90,100,120,145,160,150,140,120,100,110,130,150,170],[800,1600]);
  const reps=squatObservations(a,'left');
  assert.equal(reps.length,2);
  assert.equal(reps[0]?.minimum,90);
  assert.equal(reps[0]?.bottomMs,400);
  assert.equal(reps[1]?.minimum,100);
  assert.equal(describeRepChange(reps)?.angleChange,10);
  assert.equal(describeRepChange(reps)?.range,10);
  assert.deepEqual(squatObservations(a,'right'),[null,null]);
});
test('V14 missing knee samples, timestamp gaps and out-of-order samples withhold observations',()=>{
  const a=v14MeasuredFixture([170,160,140,115,null,100,120,145,160]);
  assert.deepEqual(squatObservations(a,'left'),[null]);
  assert.equal(describeRepChange([null]),null);
  const b=v14MeasuredFixture([170,160,140,115,90,100,120,145,160]);
  b.samples[3].timestamp_ms=100;
  assert.deepEqual(squatObservations(b,'left'),[]);
  const c=v14MeasuredFixture([170,160,140,115,90,100,120,145,160]);
  c.samples.slice(4).forEach(s=>s.timestamp_ms+=500);
  c.repetition_timestamps_ms=[1300];
  assert.deepEqual(squatObservations(c,'left'),[null]);
});
test('V14 baseline uses actual visible joints at the measured bottom and rejects incompatible views',()=>{
  const measurements=v14MeasuredFixture([170,160,140,115,90,100,120,145,160]);
  const landmarks=Array.from({length:33},()=>({x:.5,y:.5,z:0,visibility:.1}));
  landmarks[23]={x:.3,y:.4,z:0,visibility:.98};landmarks[25]={x:.5,y:.4,z:0,visibility:.98};landmarks[27]={x:.5,y:.7,z:0,visibility:.98};
  const result:CompletedAssessment={movement:'squat',view:'side',reps:1,frames:[{timestamp_ms:400,aspect:1.5,angle:90,phase:'bottom',landmarks}],findings:[],measurements,captureQuality:{accepted:8,observed:9}};
  const poses=bottomPoses(result);
  assert.equal(poses.length,1);
  assert.equal(poses[0].side,'left');
  assert.deepEqual(poses[0].snapshots.map(s=>s.phase),['Bottom']);
  assert.deepEqual(poses[0].points[2],{x:0,y:0});
  assert.equal(compareBottomPoses(poses[0],poses[0])?.angleChange,0);
  assert.equal(compareBottomPoses(poses[0],{...poses[0],aspect:2}),null);
  assert.equal(compareBottomPoses(poses[0],{...poses[0],side:'right'}),null);
  assert.deepEqual(bottomPoses({...result,view:'front'}),[]);
  assert.deepEqual(bottomPoses({...result,captureQuality:{accepted:3,observed:9}}),[]);
  assert.deepEqual(bottomPoses({...result,frames:[]}),[]);
});


import { captureEvidenceDigest, printableCaptureEvidence, spokenCaptureEvidence } from '../src/features/assessment/captureEvidenceDigest.ts';
test('V14 readable evidence contains measured values but no landmarks, medical history or trusted IDs',()=>{
  const measurement=v14MeasuredFixture([170,160,140,115,90,100,120,145,160]);
  const result:CompletedAssessment={movement:'squat',view:'side',reps:1,frames:[],findings:[{code:'private',message:'Do not export this free text',timestamp_ms:400}],measurements:measurement,captureQuality:{accepted:8,observed:9}};
  const d=captureEvidenceDigest(result);
  assert.equal(d.reps,1);
  assert.equal(d.acceptedPct,89);
  assert.equal(d.metrics[0].minimum,90);
  assert.equal(d.metrics[0].maximum,170);
  assert.equal(d.durationMs,800);
  const html=printableCaptureEvidence(d);
  assert.match(printableCaptureEvidence(d,'es'),/Informe de movimiento/);
  assert.match(printableCaptureEvidence(d,'es'),/90 a 170 grados/);
  assert.doesNotMatch(html,/Informe de movimiento/);
  assert.match(html,/90–170 °/);
  assert.match(html,/Temporary local replay/);
  assert.match(html,/Movement assessment report/);
  assert.match(html,/What to review/);
  assert.match(html,/Key replay frame at 0.40 s/);
  assert.doesNotMatch(html,/Do not export this free text|<script|<iframe|<img|assessment_id|session_id/);
  assert.match(spokenCaptureEvidence(d,'en'),/90 to 170 degrees/);
  assert.match(spokenCaptureEvidence(d,'es'),/90 a 170 grados/);
});
test('V14 readable evidence never invents a score, repetition count or absent metric',()=>{
  const result:CompletedAssessment={movement:'jump',view:'front',reps:0,frames:[],findings:[],measurements:v14MeasuredFixture([null,null],[]),captureQuality:{accepted:0,observed:0}};
  const d=captureEvidenceDigest(result);
  assert.equal(d.reps,null);
  assert.equal(d.acceptedPct,null);
  assert.deepEqual(d.metrics,[]);
  assert.match(printableCaptureEvidence(d),/No sufficient measured range available/);
  assert.doesNotMatch(printableCaptureEvidence(d),/Server-detected squat repetitions/);
  assert.match(spokenCaptureEvidence(d,'en'),/not enough measurements/);
});


test('V14 phase anchors use actual frames and reject geometry inconsistent with measurements',()=>{
  const angles=[170,160,140,115,90,100,120,145,160];
  const measurements=v14MeasuredFixture(angles);
  const frames=angles.map((angle,index)=>{
    const rad=angle*Math.PI/180,aspect=1.5,landmarks=Array.from({length:33},()=>({x:.5,y:.5,z:0,visibility:.1}));
    landmarks[25]={x:.5,y:.45,z:0,visibility:.98};
    landmarks[27]={x:.5,y:.70,z:0,visibility:.98};
    landmarks[23]={x:.5-.25*Math.sin(rad)/aspect,y:.45+.25*Math.cos(rad),z:0,visibility:.98};
    return {timestamp_ms:index*100,aspect,angle,phase:'UNKNOWN',landmarks};
  });
  const result:CompletedAssessment={movement:'squat',view:'side',reps:1,frames,findings:[],measurements,captureQuality:{accepted:9,observed:9}};
  const [pose]=bottomPoses(result);
  assert.equal(pose.snapshots.length,5);
  assert.equal(compareBottomPoses(pose,pose)?.phases.length,5);
  assert.equal(pose.snapshots[2].timestampMs,400);
  const altered=frames.map(f=>f.timestamp_ms===400?{...f,landmarks:f.landmarks.map((p,i)=>i===23?{...p,y:.1}:p)}:f);
  assert.deepEqual(bottomPoses({...result,frames:altered}),[]);
  const [partial]=bottomPoses({...result,frames:frames.filter(f=>f.timestamp_ms===400)});
  assert.equal(compareBottomPoses(pose,partial)?.phases.length,1);
});
test('V14 digest withholds a malformed repetition count',()=>{
  const result:CompletedAssessment={movement:'squat',view:'side',reps:2,frames:[],findings:[],measurements:v14MeasuredFixture([170,160,140,115,90,100,120,145,160],[800,800]),captureQuality:{accepted:8,observed:9}};
  assert.equal(captureEvidenceDigest(result).reps,null);
  assert.deepEqual(squatObservations(result.measurements,'left'),[]);
});



import { measurementTrace } from '../src/features/assessment/measurementTrace.ts';
test('V14 metric explorer preserves gaps, original timestamps and exact extrema',()=>{
  const input=v14MeasuredFixture([160,120,null,90,100,120,160],[]);
  input.samples[5].timestamp_ms=1000; input.samples[6].timestamp_ms=1100;
  const trace=measurementTrace(input.samples,'left_knee_degrees',180)!;
  assert.equal(trace.observed,6);assert.equal(trace.total,7);
  assert.deepEqual(trace.runs.map(r=>r.map(p=>p.timestampMs)),[[0,100],[300,400],[1000,1100]]);
  assert.deepEqual(trace.minimum,{timestampMs:300,value:90});
  assert.deepEqual(trace.maximum,{timestampMs:0,value:160});
  assert.equal(measurementTrace(input.samples,'right_knee_degrees',180),null);
  assert.equal(measurementTrace([...input.samples].reverse(),'left_knee_degrees',180),null);
});

import { parseCompletionReceipt,parseForecastResponse,parseTrustedGuidanceReference } from '../src/features/assessment/trustedAssessment.ts';
test('V14 receipt validation requires matched IDs, real movement and a current alert snapshot',()=>{
  const ref=parseTrustedGuidanceReference({session_id:'c125e8bd-dcf5-4b9e-82f0-a287f7e7d1db',safety_decision_id:'882ba403-b711-4c25-8f21-235da4c673ab',analysis_id:'b51cd283-af92-4c9c-8bdc-11409c60d0d4',data_mode:'real'})!;
  const reportId='caae9726-4a37-4e4c-9a42-2ce9bfa3b22b';
  const raw={report_id:reportId,assessment:{report_id:reportId,session_id:ref.session_id,analysis_id:ref.analysis_id,completed_at:'2026-12-13T00:00:00Z',observation_status:'measured',safety_status:'eligible',allowed_movements:['squat'],movements:[{movement:'squat',data_mode:'real',score:70,confidence:.9,joint_metrics:[]}]},comparisons:[],alerts:{alerts:[],current_alert_ids:[],highest_current_severity:null},dual_verification:{movement_improved_with_symptom_alert:false}};
  assert.equal(parseCompletionReceipt(raw,ref,'squat')?.score,70);
  for (const invalid of [{ safety_status: ['urgent'] }, { observation_status: ['measured'] }]) {
    assert.equal(parseCompletionReceipt({...raw, assessment: {...raw.assessment, ...invalid}}, ref, 'squat'), null);
  }
  assert.equal(parseCompletionReceipt({...raw,assessment:{...raw.assessment,safety_status:'urgent'}},ref,'squat')?.hold,true);
  assert.equal(parseCompletionReceipt({...raw,assessment:{...raw.assessment,session_id:ref.analysis_id}},ref,'squat'),null);
  assert.equal(parseCompletionReceipt({...raw,assessment:{...raw.assessment,observation_status:'abstained'}},ref,'squat'),null);
  assert.equal(parseCompletionReceipt({...raw,dual_verification:{movement_improved_with_symptom_alert:true}},ref,'squat')?.hold,true);
  assert.equal(parseCompletionReceipt({...raw,alerts:{}},ref,'squat'),null);
  assert.equal(parseCompletionReceipt(raw,ref,'lunge'),null);
});
test('V14 forecast parser separates predicted results from observed values and abstentions',()=>{
  const ref=parseTrustedGuidanceReference({session_id:'c125e8bd-dcf5-4b9e-82f0-a287f7e7d1db',safety_decision_id:'882ba403-b711-4c25-8f21-235da4c673ab',analysis_id:'b51cd283-af92-4c9c-8bdc-11409c60d0d4',data_mode:'real'})!;
  const angle={joint:'knee',side:'left',angle_degrees:95,confidence:.8,origin:'predicted'};
  const raw={session_id:ref.session_id,movement:'squat',prediction_id:'caae9726-4a37-4e4c-9a42-2ce9bfa3b22b',generated_at:'2026-12-13T00:00:00Z',outcome:'predicted',horizon_ms:1000,data_mode:'real',confidence:.85,points:[{offset_ms:500,joint_angles:[angle],confidence:.85,origin:'predicted'}],deterioration:null};
  assert.equal(parseForecastResponse(raw,ref,'squat',1000)?.status,'predicted');
  assert.equal(parseForecastResponse({...raw,data_mode:'synthetic'},ref,'squat',1000),null);
  assert.equal(parseForecastResponse({...raw,points:[{...raw.points[0],offset_ms:1100}]},ref,'squat',1000),null);
  assert.equal(parseForecastResponse({...raw,points:[{...raw.points[0],joint_angles:[{...angle,origin:'estimated'}]}]},ref,'squat',1000),null);
  assert.equal(parseForecastResponse({...raw,outcome:'abstained',reason:'Insufficient evidence',confidence:null},ref,'squat',1000)?.status,'abstained');
});

test('hands-free start waits for lock and restarts after losing framing', () => {
  const waiting = captureCountdown(null, 1000, false);
  assert.equal(waiting.seconds, null);
  const locked = captureCountdown(waiting.since, 4000, true);
  assert.equal(locked.seconds, 3);
  assert.equal(captureCountdown(locked.since, 6500, true).seconds, 1);
  const lost = captureCountdown(locked.since, 7000, false);
  assert.equal(lost.seconds, null);
  const recovered = captureCountdown(lost.since, 9000, true);
  assert.equal(recovered.seconds, 3);
  assert.equal(captureCountdown(recovered.since, 12000, true).seconds, 0);
});

test('a walk back ends a reviewable take without counting trailing lost frames', () => {
  const quality = { observed: 20, accepted: 16 };
  let result = captureBoundary(null, 2000, false, quality);
  for (let time = 2100; time < 3800; time += 100) {
    result = captureBoundary(result.gap, time, false, quality);
    assert.equal(result.stop, false);
  }
  assert.equal(captureBoundary(result.gap, 3800, false, quality).stop, true);
  assert.equal(captureBoundary(result.gap, 3800, true, quality).stop, true);
  assert.deepEqual(quality, { observed: 20, accepted: 16 });
  const brief = captureBoundary(null, 2000, false, quality);
  assert.deepEqual(captureBoundary(brief.gap, 2100, true, quality), { stop: false, gap: null });
});

test('one squat ends after returning to standing, never from stillness alone', () => {
  const frames = Array.from({ length: 45 }, (_, i) => ({
    timestamp_ms: i * 100,
    landmarks: sampleSquatPose(Math.min(i / 10, 3)),
    aspect: 1.6, angle: null, phase: 'UNKNOWN',
  }));
  assert.equal(returnedToStart(frames.slice(0, 30), 'squat'), false);
  assert.equal(returnedToStart(frames, 'squat'), true);
  assert.equal(returnedToStart(frames, 'deadlift'), true);
  assert.equal(returnedToStart(frames, 'lunge'), true);
  assert.equal(returnedToStart(frames, 'running'), false);
  assert.equal(returnedToStart(frames, 'jump'), false);
  assert.equal(returnedToStart(frames.map(f => ({ ...f, landmarks: sampleSquatPose(0) })), 'squat'), false);
  const glitch = frames.map((f, i) => ({ ...f, landmarks: sampleSquatPose(i === 6 ? 1.5 : 0) }));
  assert.equal(returnedToStart(glitch, 'squat'), false);
  const jump = frames.map(f => ({ ...f, landmarks: f.landmarks.map(p => ({ ...p, y: 1 - p.y })) }));
  assert.equal(returnedToStart(jump, 'jump'), true);
});

test('Form review distinguishes missing phases, tracking gaps and recognized squats', () => {
  const review = (angles: (number|null)[], ends: number[] = []) => captureEvidenceDigest({
    movement:'squat', view:'side', reps:ends.length, frames:[], findings:[],
    measurements:v14MeasuredFixture(angles,ends), captureQuality:{accepted:8,observed:9},
  });
  const recognized = review([170,160,140,115,90,100,120,145,160],[800]);
  assert.equal(recognized.review.time, 400);
  assert.match(printableCaptureEvidence(recognized), /1 full squat detected/);
  assert.match(review([170,160,140,115,90,100,120,145,160],[800,800]).review.title,/unavailable/);
  assert.match(review([169,170,169]).review.detail,/No clear bending/);
  assert.match(review([120,95,160]).review.detail,/standing start/);
  assert.match(review([170,140,115,160]).review.detail,/115 degrees/);
  assert.match(review([170,140,95,110]).review.detail,/did not see you stand up again/);
  assert.match(review([170,null,95,160]).review.detail,/lost sight of your knee/);
  assert.match(review([null,null]).review.title,/unavailable/);
});

import { validSquatPhases } from '../src/features/assessment/squatPhases.ts';
test('side squat phase times must be observed, ordered and locked to one knee', () => {
  const measurements = v14MeasuredFixture([165,165,165,140,125,100,95,100,120,140,165,165,165], [1000]);
  const cycle = {setup_ms:0, descent_ms:300, bottom_ms:500, ascent_ms:800, completion_ms:1000};
  const report = {...measurements, side:'left' as const, cycles:[cycle], reason:null};
  assert.ok(validSquatPhases(report));
  assert.ok(!validSquatPhases({...report, side:'right'}));
  assert.ok(!validSquatPhases({...report, reason:'incomplete_squat'}));
  for (const invalid of [{bottom_ms:501},{bottom_ms:800},{ascent_ms:300},{completion_ms:1100}]) {
    assert.ok(!validSquatPhases({...report, cycles:[{...cycle,...invalid}]}));
  }
  const result:CompletedAssessment = {movement:'squat',view:'side',reps:1,frames:[],findings:[],
    measurements:report,captureQuality:{accepted:13,observed:13}};
  assert.match(printableCaptureEvidence(captureEvidenceDigest(result)), /Bottom 500 ms/);
  const unavailable = captureEvidenceDigest({...result, reps:0, measurements:{
    ...report, cycles:[], repetition_timestamps_ms:[], reason:'unstable_aspect',
  }});
  assert.equal(unavailable.reps,null);
  assert.match(unavailable.review.detail,/orientation/);
  assert.doesNotMatch(spokenCaptureEvidence(unavailable,'en'),/0 squat/);
});

test('active side-squat frame check accepts deep squat lean and tracks live squat stages', () => {
  const bottomPose = sampleSquatPose(1.5).map((p, idx) =>
    // Simulate forward torso lean + arm crossing near shoulder + head dropping in squat
    idx === 11 ? { ...p, visibility: 0.2 } : idx === 0 ? { ...p, y: 0.65 } : p,
  );
  assert.equal(isActiveFrameAcceptable(bottomPose, 'side', 'squat', 'left', false), true);
  assert.equal(isActiveFrameAcceptable(bottomPose, 'side', 'squat', 'left', true), false);

  const makeAngleFrame = (timestamp_ms: number, deg: number) => {
    const rad = (deg * Math.PI) / 180;
    const pts: NormalizedPoint[] = Array.from({ length: 33 }, () => ({ x: 0, y: 0, z: 0, visibility: 0 }));
    pts[23] = { x: 0.5, y: 0.32, z: 0, visibility: 0.96 };
    pts[25] = { x: 0.5, y: 0.5, z: 0, visibility: 0.96 };
    pts[27] = {
      x: 0.5 + (0.18 * Math.sin(rad)) / 1.6,
      y: 0.5 - 0.18 * Math.cos(rad),
      z: 0,
      visibility: 0.96,
    };
    return { timestamp_ms, landmarks: pts, aspect: 1.6, angle: null, phase: 'UNKNOWN' };
  };

  const angles = [165, 165, 165, 140, 125, 100, 95, 100, 120, 140, 165, 165, 165];
  const frames = angles.map((a, i) => makeAngleFrame(i * 100, a));
  assert.equal(liveSquatStage(frames.slice(0, 3), 'side', 'left').stage, 'ready_to_squat');
  assert.equal(liveSquatStage(frames.slice(0, 5), 'side', 'left').stage, 'descending');
  assert.equal(liveSquatStage(frames.slice(0, 8), 'side', 'left').stage, 'bottom_reached');
  assert.equal(liveSquatStage(frames.slice(0, 10), 'side', 'left').stage, 'rising');
  const done = liveSquatStage(frames, 'side', 'left');
  assert.equal(done.stage, 'completed');
  assert.equal(done.repsObserved, 1);

  const report = {
    ...v14MeasuredFixture(angles, [1000]),
    side: 'left' as const,
    cycles: [{ setup_ms: 0, descent_ms: 300, bottom_ms: 500, ascent_ms: 800, completion_ms: 1000 }],
    reason: null,
  };
  const labeled = assignSquatFramePhases(frames, report);
  assert.deepEqual(
    [labeled[0].phase, labeled[3].phase, labeled[6].phase, labeled[8].phase, labeled[10].phase],
    ['SETUP', 'DESCENT', 'BOTTOM', 'ASCENT', 'STAND'],
  );
});

test('inspectPosition accepts natural slight side-angle stance while rejecting front-facing stance in side view', () => {
  const slightSide = sampleSquatPose(0).map((p, idx) =>
    idx === 11 ? { ...p, x: 0.46, y: 0.28 } :
    idx === 12 ? { ...p, x: 0.52, y: 0.28 } :
    idx === 23 ? { ...p, x: 0.48, y: 0.50 } :
    idx === 24 ? { ...p, x: 0.50, y: 0.50 } : p,
  );
  const sideRes = inspectPosition(slightSide, 'side', 1.6);
  assert.equal(sideRes.orientation, 'side');
  assert.equal(sideRes.guidance, null);

  const frontFacing = sampleSquatPose(0).map((p, idx) =>
    idx === 11 ? { ...p, x: 0.40, y: 0.28 } :
    idx === 12 ? { ...p, x: 0.56, y: 0.28 } :
    idx === 23 ? { ...p, x: 0.44, y: 0.50 } :
    idx === 24 ? { ...p, x: 0.52, y: 0.50 } : p,
  );
  const frontRes = inspectPosition(frontFacing, 'side', 1.6);
  assert.equal(frontRes.orientation, 'front');
  assert.match(frontRes.guidance ?? '', /side-on/i);
});

test('approach-camera detection, walk-up trimming, and guided slow-mo replay moments work end-to-end', () => {
  const standing = sampleSquatPose(0);
  const baselineHeight = estimateStandingHeight(standing);
  assert.ok(baselineHeight !== null && baselineHeight > 0.4);
  assert.equal(detectApproachingCamera(standing, baselineHeight), false);

  // Walking close to laptop: ankles clip out of frame while head/shoulders fill top of view
  const approaching = standing.map((p, idx) =>
    idx === 27 || idx === 28
      ? { ...p, y: 1.05, visibility: 0.1 }
      : idx === 0
        ? { ...p, y: 0.08, visibility: 0.96 }
        : p,
  );
  assert.equal(detectApproachingCamera(approaching, baselineHeight), true);

  const frames = Array.from({ length: 24 }, (_, i) => ({
    timestamp_ms: i * 110,
    landmarks: standing,
    aspect: 1.6,
    angle: null,
    phase: 'UNKNOWN',
  }));
  const trimmed = trimTrailingApproachFrames(frames, 650);
  assert.ok(trimmed.length >= 12 && trimmed.length < frames.length);

  const deepReport = {
    ...v14MeasuredFixture([170, 168, 145, 110, 64, 65, 108, 145, 169, 170, 170, 170], [1000]),
    side: 'left' as const,
    cycles: [{ setup_ms: 0, descent_ms: 200, bottom_ms: 400, ascent_ms: 600, completion_ms: 1000 }],
    reason: null,
  };
  const moments = buildGuidedReplayMoments('squat', 'side', deepReport);
  assert.ok(moments.length >= 3);
  const bottom = moments.find((m) => m.phase === 'BOTTOM');
  assert.ok(bottom);
  assert.equal(bottom.angle, 64);
  assert.equal(bottom.severity, 'caution');
  assert.match(bottom.narration, /64 degrees/i);

  const shallowReport = {
    ...v14MeasuredFixture([170, 168, 150, 132, 124, 128, 148, 168, 170, 170, 170, 170], []),
    side: 'left' as const,
    cycles: [],
    reason: 'no_squat_detected' as const,
  };
  const shallowMoments = buildGuidedReplayMoments('squat', 'side', shallowReport);
  assert.equal(shallowMoments.length, 1);
  assert.equal(shallowMoments[0].angle, 124);
  assert.match(shallowMoments[0].narration, /124 degrees/i);
});

test('rep cues give short setup-dependent prompts without treating depth as a form grade', () => {
  assert.match(buildRepCoachCue(1, null, false), /hip, knee and ankle/);
  assert.match(buildRepCoachCue(1, 95, true), /Hold tall/i);
  assert.notEqual(buildRepCoachCue(1, 92, false), buildRepCoachCue(2, 95, false));
  assert.doesNotMatch(buildRepCoachCue(1, 124, false), /lower|deeper|degrees/i);
});

test('voice ranking prefers natural/neural voices over legacy robotic voices and splits long narration cleanly', () => {
  const ariaNatural = rankCoachVoice({ name: 'Microsoft Aria Online (Natural) - English (United States)', lang: 'en-US', localService: false }, 'en');
  const googleUs = rankCoachVoice({ name: 'Google US English', lang: 'en-US', localService: false }, 'en');
  const davidLegacy = rankCoachVoice({ name: 'Microsoft David - English (United States)', lang: 'en-US', localService: true }, 'en');
  const ziraLegacy = rankCoachVoice({ name: 'Microsoft Zira - English (United States)', lang: 'en-US', localService: true }, 'en');
  assert.ok(ariaNatural > googleUs);
  assert.ok(googleUs > davidLegacy);
  assert.ok(ariaNatural > ziraLegacy);

  const short = splitIntoNaturalSentences('You may start now.');
  assert.deepEqual(short, ['You may start now.']);

  const longText =
    'Welcome to Red Dead Lift. Step back so both your head and feet are visible in frame. Then turn sideways to the camera and hold steady for the three second countdown. Once recording begins, squat smoothly at your own pace and walk up to the camera whenever you are ready to pause.';
  const chunks = splitIntoNaturalSentences(longText);
  assert.ok(chunks.length >= 2);
  assert.equal(chunks.join(' '), longText);
});

test('public replay only permits views with measured evidence', () => {
  for (const movement of ['squat', 'running', 'deadlift'] as const) {
    assert.equal(supportsMeasuredView(movement, 'side'), true);
    assert.equal(supportsMeasuredView(movement, 'front'), false);
  }
  for (const movement of ['jump', 'lunge'] as const) {
    assert.equal(supportsMeasuredView(movement, 'side'), true);
    assert.equal(supportsMeasuredView(movement, 'front'), true);
  }
});

test('post-capture guidance fails closed before review and on any hold', () => {
  assert.equal(canOfferReviewGuidance(false, false), false);
  assert.equal(canOfferReviewGuidance(false, true), false);
  assert.equal(canOfferReviewGuidance(true, true), false);
  assert.equal(canOfferReviewGuidance(true, false), true);
});

test('Mandy splits speech on older browsers without Intl.Segmenter', () => {
  const descriptor = Object.getOwnPropertyDescriptor(Intl, 'Segmenter');
  try {
    Object.defineProperty(Intl, 'Segmenter', { configurable: true, value: undefined });
    const sentence = 'Pause at 1.25 seconds. Keep your usual range. Ready?';
    const parts = splitIntoNaturalSentences(sentence);
    assert.deepEqual(parts, ['Pause at 1.25 seconds.', 'Keep your usual range.', 'Ready?']);
  } finally {
    if (descriptor) Object.defineProperty(Intl, 'Segmenter', descriptor);
    else Reflect.deleteProperty(Intl, 'Segmenter');
  }
});

test('measurement preserves nonzero capture timestamps for video synchronization', async () => {
  const frames = Array.from({ length: 12 }, (_, i) => ({
    timestamp_ms: 125 + i * 110, aspect: 1.6, landmarks: sampleSquatPose(i / 10), angle: null, phase: 'UNKNOWN' as const,
  }));
  const original = globalThis.fetch;
  try {
    globalThis.fetch = async (_input, init) => {
      const body = JSON.parse(String(init?.body));
      assert.equal(body.samples[0].timestamp_ms, 125);
      assert.equal(body.samples.at(-1).timestamp_ms, 1335);
      return Response.json({ samples: body.samples.map((sample: {timestamp_ms: number}) => ({ timestamp_ms: sample.timestamp_ms, values: { knee_angle: 120, left_knee_degrees: 120, right_knee_degrees: null, hip_height_pct: null, knee_spacing_pct: null } })), repetition_timestamps_ms: [] });
    };
    const result = await measureCapturedBatch('running', 'side', frames, new AbortController().signal);
    assert.equal(result.samples[0].timestamp_ms, 125);
    assert.equal(result.samples.at(-1)?.timestamp_ms, 1335);
  } finally { globalThis.fetch = original; }
});

import { measuredReview } from '../src/features/assessment/measuredReview.ts';

test('measured report compares actual locked-side squat cycles and anchors to evidence', () => {
  const angles = [170,168,155,140,120,98,90,112,135,152,166,170,168,155,140,122,108,100,119,137,152,166,170];
  const fixture = v14MeasuredFixture(angles,[1100,2200]);
  const measurements = {...fixture, side:'left' as const, reason:null, cycles:[
    {setup_ms:0,descent_ms:300,bottom_ms:600,ascent_ms:700,completion_ms:1100},
    {setup_ms:1100,descent_ms:1400,bottom_ms:1700,ascent_ms:1800,completion_ms:2200},
  ]};
  const result:CompletedAssessment={movement:'squat',view:'side',reps:99,frames:[],findings:[],measurements,captureQuality:{accepted:23,observed:23}};
  const report=measuredReview(result);
  assert.equal(report.observations.length,4);
  assert.match(report.observations[0].detail.en,/Difference: 10°/);
  assert.equal(report.observations[0].timestampMs,1700);
  assert.equal(report.observations[2].timestampMs,600);
  assert.match(report.observations[2].detail.en,/90°/);
  assert.match(report.observations[1].detail.en,/Difference: 0.00 s/);
  assert.doesNotMatch(JSON.stringify(report),/99 reps|injury risk:|form score:/);
  const html=printableCaptureEvidence(captureEvidenceDigest(result));
  assert.match(html,/Depth across repetitions/);
  assert.match(html,/Difference: 10°/);
  assert.match(printableCaptureEvidence(captureEvidenceDigest(result),'es'),/Diferencia: 10°/);
  assert.equal(measuredReview({...result,captureQuality:{accepted:5,observed:23}}).observations.length,0);
  const broken={...measurements,samples:measurements.samples.map((s,i)=>i===6?{...s,values:{...s.values,left_knee_degrees:null,knee_angle:null}}:s)};
  const partial=measuredReview({...result,measurements:broken});
  assert.equal(partial.observations.length,1);
  assert.equal(partial.observations[0].id,'squat-rep-2');
});

test('measured report distinguishes movement-specific limitations and never invents phases', () => {
  const angles=Array.from({length:12},(_,i)=>160-i*5);
  const measurements=v14MeasuredFixture(angles,[]);
  const base:CompletedAssessment={movement:'deadlift',view:'side',reps:0,frames:[],findings:[],measurements,captureQuality:{accepted:12,observed:12}};
  const deadlift=measuredReview(base);
  assert.match(deadlift.observations[0].detail.en,/105° to 160°/);
  assert.match(deadlift.limitations.en,/cannot rate hinge technique/);
  assert.match(measuredReview({...base,movement:'running'}).limitations.en,/cadence/);
  assert.match(measuredReview({...base,movement:'lunge'}).limitations.en,/balance/);
  const jump={...base,movement:'jump' as const,view:'front' as const,measurements:{...measurements,samples:measurements.samples.map((s,i)=>({...s,values:{...s.values,hip_height_pct:40+i}}))}};
  const review=measuredReview(jump);
  assert.match(review.observations[0].detail.en,/11 percentage points/);
  assert.match(review.limitations.en,/not jump height/);
  assert.equal(measuredReview({...base,measurements:{...measurements,samples:measurements.samples.map((s,i)=>i===4?{...s,timestamp_ms:100}:s)}}).observations.length,0);
  assert.equal(measuredReview({...base,measurements:{...measurements,samples:measurements.samples.map((s,i)=>i===4?{...s,values:{...s.values,left_knee_degrees:null}}:s)}}).observations.length,0);
});

test('deadlift local hip evidence requires the same visible side, stable aspect and exact sample timestamps', () => {
  const measurements=v14MeasuredFixture(Array.from({length:12},(_,i)=>160-i*5),[]);
  const frames=measurements.samples.map((s,i)=>{
    const a=(180-i*5)*Math.PI/180;
    const landmarks=Array.from({length:33},()=>({x:.5,y:.5,z:0,visibility:0}));
    landmarks[23]={x:.5,y:.5,z:0,visibility:.99};
    landmarks[25]={x:.5,y:.7,z:0,visibility:.99};
    landmarks[11]={x:.5+.15*Math.sin(a),y:.5+.2*Math.cos(a),z:0,visibility:.99};
    return {timestamp_ms:s.timestamp_ms,aspect:4/3,landmarks,angle:null,phase:'TRACKED'};
  });
  const result:CompletedAssessment={movement:'deadlift',view:'side',reps:0,frames,findings:[],measurements,captureQuality:{accepted:12,observed:12}};
  const observation=measuredReview(result).observations.find(x=>x.id==='local-hip-angle');
  assert.ok(observation);
  assert.match(observation.detail.en,/125° to 180°/);
  assert.equal(observation.timestampMs,1100);
  const missing=frames.map((f,i)=>i===2?{...f,landmarks:f.landmarks.map((p,j)=>j===11?{...p,visibility:.1}:p)}:f);
  assert.equal(measuredReview({...result,frames:missing}).observations.some(x=>x.id==='local-hip-angle'),false);
  const shifted=frames.map(f=>({...f,timestamp_ms:f.timestamp_ms+10}));
  assert.equal(measuredReview({...result,frames:shifted}).observations.some(x=>x.id==='local-hip-angle'),false);
  assert.equal(measuredReview({...result,frames:frames.map((f,i)=>i===2?{...f,aspect:1}:f)}).observations.some(x=>x.id==='local-hip-angle'),false);
});
