import test from 'node:test';
import assert from 'node:assert/strict';
import {
  appendReplay,
  captureQualityPercent,
  computeAngle,
  computeSideKneeAngle,
  evaluateLocalSafety,
  generateSyntheticSquatFrame,
  inspectCapture,
  isMovementAllowed,
  nearestFrameIndex,
  nextCalibration,
  validateOnboarding,
} from '../src/features/assessment/p3Logic.ts';
import type { OnboardingDraft } from '../src/features/assessment/p3Types.ts';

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

test('validateOnboarding enforces consent, athlete sport, and pain regions', () => {
  assert.ok(validateOnboarding({ ...baseDraft, consent: false }));
  assert.ok(validateOnboarding({ ...baseDraft, classification: 'athlete', sport: '  ' }));
  assert.ok(validateOnboarding({ ...baseDraft, painLevel: 3, painRegions: [] }));
  assert.equal(validateOnboarding(baseDraft), null);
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
