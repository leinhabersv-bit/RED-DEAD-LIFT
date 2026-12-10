import { measureMotion, summarizeMotion } from '../src/features/assessment/motionMeasurements.ts';
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  appendReplay,
  captureQualityPercent,
  captureIsReviewable,
  computeAngle,
  computeSideKneeAngle,
  evaluateLocalSafety,
  generateSyntheticSquatFrame,
  inspectCapture,
  isMovementAllowed,
  nearestFrameIndex,
  nextCalibration,
  nextSquatCycle,
  smoothAngle,
  smoothVisibleLandmarks,
  inspectPosition,
  validateActivity,
  validateDiscomfort,
  validateOnboarding,
} from '../src/features/assessment/p3Logic.ts';
import type { OnboardingDraft } from '../src/features/assessment/p3Types.ts';

import { submitOnboardingAndSafety } from '../src/features/assessment/p3Api.ts';

const baseDraft: OnboardingDraft = {
  classification: 'non_athlete',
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
  assert.equal(isMovementAllowed(eligible, 'jump'), false);
});

test('inspectCapture validates framing and side selection', () => {
  const pts = generateSyntheticSquatFrame(0);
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

test('computeAngle and computeSideKneeAngle compute aspect-corrected geometry', () => {
  assert.equal(computeAngle({ x: 1, y: 0 }, { x: 0, y: 0 }, { x: 0, y: 1 }), 90);
  const pts = generateSyntheticSquatFrame(1.5);
  const knee = computeSideKneeAngle(pts, 'side', 400, 250);
  assert.ok(knee !== null && knee > 40 && knee < 170);
  assert.equal(computeSideKneeAngle(pts, 'front', 400, 250), null);
});

test('appendReplay and nearestFrameIndex maintain chronological bounded buffer', () => {
  const pts = generateSyntheticSquatFrame(0);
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
  const pts = generateSyntheticSquatFrame(0);
  pts[27].visibility = 0;
  assert.equal(inspectCapture(pts, 'side', 'left').usable, false);
  assert.equal(inspectCapture(pts, 'side', 'right').usable, true);
  assert.equal(computeSideKneeAngle(pts, 'side', 400, 250, 'left'), null);
});

test('repetition requires standing, believable phase durations, and a return to standing', () => {
  let cycle = nextSquatCycle(null, 91, 0);
  assert.equal(cycle.phase, 'SETUP');
  cycle = nextSquatCycle(cycle, 160, 100);
  cycle = nextSquatCycle(cycle, 102, 130);
  assert.equal(cycle.completed, false);
  cycle = nextSquatCycle(cycle, 168, 400);
  cycle = nextSquatCycle(cycle, 141, 550);
  cycle = nextSquatCycle(cycle, 104, 800);
  cycle = nextSquatCycle(cycle, 111, 910);
  assert.equal(cycle.phase, 'BOTTOM');
  cycle = nextSquatCycle(cycle, 118, 980);
  cycle = nextSquatCycle(cycle, 158, 1220);
  assert.equal(cycle.completed, true);
  assert.equal(nextSquatCycle(cycle, 160, 1300).completed, false);
});

test('poor capture coverage or a short window withholds the dossier', () => {
  const frames = Array.from({ length: 13 }, (_, i) => ({
    timestamp_ms: i * 90,
    landmarks: generateSyntheticSquatFrame(i / 10),
    aspect: 1.6,
    angle: null,
    phase: 'UNKNOWN',
  }));
  assert.equal(captureIsReviewable(frames, { observed: 150, accepted: 50 }), false);
  assert.equal(captureIsReviewable(frames.slice(0, 5), { observed: 150, accepted: 140 }), false);
  assert.equal(captureIsReviewable(frames, { observed: 150, accepted: 140 }), true);
});

test('the quality gate identifies missing landmarks and distant subjects', () => {
  assert.match(inspectPosition([], 'side', 1.6).guidance ?? '', /head and feet/);
  const distant = generateSyntheticSquatFrame(0).map(point => ({ ...point, y: 0.45 + point.y * 0.2 }));
  assert.match(inspectPosition(distant, 'side', 1.6).guidance ?? '', /move closer/i);
  assert.ok((smoothAngle(100, 160, 16) ?? 0) < 120);
  assert.equal(smoothAngle(100, 160, 500), 160);
  assert.equal(smoothAngle(100, null, 16), null);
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


test('running and jump measurements use visible joints and link extrema to captured frames', () => {
  const landmarks = generateSyntheticSquatFrame(0);
  const frame = { landmarks, aspect: 1.6, timestamp_ms: 100, angle: null, phase: 'UNKNOWN' };
  const shifted = landmarks.map(point => ({ ...point, y: point.y - 0.05 }));
  const later = { ...frame, timestamp_ms: 500, landmarks: shifted };

  const running = summarizeMotion('running', 'side', [frame, later]);
  assert.equal(running.left_knee_degrees?.samples, 2);
  assert.equal(measureMotion('running', 'front', frame).left_knee_degrees, null);

  const jump = summarizeMotion('jump', 'front', [frame, later]);
  assert.equal(jump.hip_height_pct?.max.timestamp_ms, 500);
  assert.equal(jump.hip_height_pct?.min.timestamp_ms, 100);
  assert.equal(Math.round((jump.hip_height_pct?.max.value ?? 0) - (jump.hip_height_pct?.min.value ?? 0)), 5);

  const occluded = { ...later, landmarks: shifted.map((point, i) => i === 23 ? { ...point, visibility: 0 } : point) };
  assert.equal(summarizeMotion('jump', 'front', [frame, occluded]).hip_height_pct, null);
  assert.equal(measureMotion('running', 'side', occluded).left_knee_degrees, null);
});
