import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildLocalSessionSummary,
  formatProgressDelta,
  sortAlertsBySeverityAndDate,
  toContractSafetyDecision,
} from '../src/features/coaching/p4Logic.ts';
import type { ProgressEntry, SafetyAlert } from '../src/types/contracts.ts';

test('toContractSafetyDecision maps eligible and caution account decisions', () => {
  const eligible = toContractSafetyDecision({
    status: 'eligible',
    explanation: 'Cleared for screening.',
    escalation_message: null,
    allowed_movements: ['squat', 'lunge', 'unknown_exercise'],
  });
  assert.equal(eligible.status, 'eligible');
  assert.deepEqual(eligible.permitted_movements, ['squat', 'lunge']);
  assert.deepEqual(eligible.restricted_movements, ['running', 'jump', 'deadlift']);
  assert.deepEqual(eligible.reasons, ['Cleared for screening.']);
  assert.equal(eligible.referral, null);
  assert.equal(eligible.data_mode, 'real');

  const caution = toContractSafetyDecision({
    status: 'caution',
    explanation: 'Proceed with care.',
    escalation_message: 'Monitor discomfort.',
    allowed_movements: ['squat'],
  });
  assert.equal(caution.status, 'caution');
  assert.deepEqual(caution.permitted_movements, ['squat']);
  assert.equal(caution.referral?.message, 'Monitor discomfort.');
});

test('toContractSafetyDecision maps consult and urgent hold decisions', () => {
  const consult = toContractSafetyDecision({
    status: 'consult',
    explanation: 'Incomplete history.',
    escalation_message: 'Seek clinician review.',
    allowed_movements: ['squat'],
  });
  assert.equal(consult.status, 'consult');
  assert.deepEqual(consult.permitted_movements, []);
  assert.equal(consult.referral.urgency, 'routine');
  assert.equal(consult.referral.message, 'Seek clinician review.');

  const urgent = toContractSafetyDecision({
    status: 'urgent',
    explanation: 'Chest pain reported.',
    escalation_message: 'Seek immediate care.',
    allowed_movements: [],
  });
  assert.equal(urgent.status, 'urgent');
  assert.deepEqual(urgent.permitted_movements, []);
  assert.equal(urgent.alert.severity, 'urgent');
  assert.equal(urgent.referral.urgency, 'urgent');
});

test('buildLocalSessionSummary formats squat reps and capture quality', () => {
  const squat = buildLocalSessionSummary({
    assessmentId: 'a-1',
    sessionId: 's-1',
    movement: 'squat',
    reps: 4,
    qualityPct: 92,
  });
  assert.equal(squat.repsLabel, '4 reps');
  assert.equal(squat.qualityLabel, '92%');

  const lunge = buildLocalSessionSummary({
    assessmentId: 'a-2',
    sessionId: 's-2',
    movement: 'lunge',
    reps: 0,
    qualityPct: null,
  });
  assert.equal(lunge.repsLabel, 'Captured');
  assert.equal(lunge.qualityLabel, '—');
});

test('formatProgressDelta formats baseline and score changes', () => {
  const base: ProgressEntry = {
    session_id: 's-1',
    movement: 'squat',
    measured_at: '2026-12-10T10:00:00Z',
    safety_status: 'eligible',
    score: null,
    recovery: null,
    comparison: null,
    data_mode: 'real',
  };
  assert.equal(formatProgressDelta(base), 'Baseline session');

  const improved: ProgressEntry = {
    ...base,
    comparison: {
      previous_session_id: 's-0',
      current_session_id: 's-1',
      movement: 'squat',
      measured_at: '2026-12-10T10:00:00Z',
      before_score: 70,
      after_score: 78,
      score_point_change: 8,
      percent_change: 11.42,
    },
  };
  assert.equal(formatProgressDelta(improved), '+8 pts · +11.4%');
});

test('sortAlertsBySeverityAndDate orders urgent > consult > caution and newest first', () => {
  const alerts: SafetyAlert[] = [
    {
      id: '1',
      created_at: '2026-12-10T09:00:00Z',
      severity: 'caution',
      message: 'Mild soreness',
      action: 'Warm up',
      session_id: null,
      data_mode: 'real',
    },
    {
      id: '2',
      created_at: '2026-12-10T08:00:00Z',
      severity: 'urgent',
      message: 'Red flag',
      action: 'Stop now',
      session_id: null,
      data_mode: 'real',
    },
    {
      id: '3',
      created_at: '2026-12-10T10:00:00Z',
      severity: 'caution',
      message: 'Newer caution',
      action: 'Pace',
      session_id: null,
      data_mode: 'real',
    },
    {
      id: '4',
      created_at: '2026-12-10T09:30:00Z',
      severity: 'consult',
      message: 'Clinician check',
      action: 'Pause',
      session_id: null,
      data_mode: 'real',
    },
  ];

  const sorted = sortAlertsBySeverityAndDate(alerts);
  assert.deepEqual(sorted.map((a) => a.id), ['2', '4', '3', '1']);
});
