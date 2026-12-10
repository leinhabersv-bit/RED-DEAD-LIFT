import test from 'node:test';
import assert from 'node:assert/strict';
import {
  downloadAssessmentPdf,
  persistAssessmentCompletion,
  toAssessmentUuid,
} from '../src/features/assessment/p3Api.ts';
import {
  buildGuidanceRequest,
  buildLocalSessionSummary,
  formatProgressDelta,
  normalizeAlertsPayload,
  normalizePainTrendsPayload,
  normalizeProgressPayload,
  sortAlertsBySeverityAndDate,
  toCoachFindingCode,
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

test('persistAssessmentCompletion posts CompleteAssessment payload when authenticated', async () => {
  const originalFetch = globalThis.fetch;
  let capturedUrl = '';
  let capturedInit: RequestInit | undefined;

  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    capturedUrl = String(input);
    capturedInit = init;
    return new Response(JSON.stringify({ ok: true }), { status: 200 });
  }) as typeof fetch;

  try {
    const skipped = await persistAssessmentCompletion({
      sessionId: 'scr-1-squat-0',
      movement: 'squat',
      view: 'side',
      qualityPct: 88,
    });
    assert.equal(skipped, false);
    assert.equal(capturedUrl, '');

    const ok = await persistAssessmentCompletion(
      {
        sessionId: 'scr-1-squat-0',
        movement: 'squat',
        view: 'side',
        qualityPct: 88,
        completedAt: '2026-12-10T10:00:00.000Z',
      },
      () => 'jwt-token-123',
    );
    assert.equal(ok, true);
    assert.equal(capturedUrl, '/api/assessment/complete');
    assert.equal(capturedInit?.method, 'POST');
    assert.deepEqual(capturedInit?.headers, {
      Authorization: 'Bearer jwt-token-123',
      'Content-Type': 'application/json',
    });
    const body = JSON.parse(String(capturedInit?.body));
    assert.equal(body.session_id, toAssessmentUuid('scr-1-squat-0'));
    assert.match(body.session_id, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-8[0-9a-f]{3}-[0-9a-f]{12}$/);
    assert.equal(body.completed_at, '2026-12-10T10:00:00.000Z');
    assert.equal(body.movements.length, 1);
    assert.equal(body.movements[0].movement, 'squat');
    assert.deepEqual(body.movements[0].conditions, {
      protocol: 'camera_live',
      camera_view: 'side',
      scoring_version: 'p3_v1',
    });
    assert.equal(body.movements[0].confidence, 0.88);
    assert.equal(body.movements[0].score, 88);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('persistAssessmentCompletion returns false cleanly when offline', async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async () => {
    throw new Error('Network offline');
  }) as typeof fetch;

  try {
    const ok = await persistAssessmentCompletion(
      {
        sessionId: '550e8400-e29b-41d4-a716-446655440000',
        movement: 'lunge',
        view: 'front',
        qualityPct: null,
      },
      () => 'jwt-token-123',
    );
    assert.equal(ok, false);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('downloadAssessmentPdf fetches /api/report/{id} with Bearer token and handles errors', async () => {
  const unauth = await downloadAssessmentPdf('550e8400-e29b-41d4-a716-446655440000');
  assert.equal(unauth.ok, false);

  const originalFetch = globalThis.fetch;
  let requestedUrl = '';
  let requestedAuth = '';

  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    requestedUrl = String(input);
    requestedAuth = (init?.headers as Record<string, string>)?.Authorization ?? '';
    return new Response(new Uint8Array([0x25, 0x50, 0x44, 0x46]), {
      status: 200,
      headers: { 'Content-Type': 'application/pdf' },
    });
  }) as typeof fetch;

  try {
    const uuid = '550e8400-e29b-41d4-a716-446655440000';
    const res = await downloadAssessmentPdf(uuid, () => 'jwt-token-pdf');
    assert.equal(res.ok, true);
    assert.equal(requestedUrl, `/api/report/${uuid}`);
    assert.equal(requestedAuth, 'Bearer jwt-token-pdf');
    assert.match(res.message, /safemove-report-550e8400-e29b-41d4-a716-446655440000\.pdf/);

    globalThis.fetch = (async () =>
      new Response(JSON.stringify({ message: 'Report unavailable for this account.' }), {
        status: 404,
        headers: { 'Content-Type': 'application/json' },
      })) as typeof fetch;

    const missing = await downloadAssessmentPdf(uuid, () => 'jwt-token-pdf');
    assert.equal(missing.ok, false);
    assert.equal(missing.message, 'Report unavailable for this account.');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('normalizeProgressPayload, normalizeAlertsPayload, and normalizePainTrendsPayload parse backend schemas', () => {
  const prog = normalizeProgressPayload({
    assessments: [
      {
        assessment: {
          session_id: 's1',
          completed_at: '2026-12-10T10:00:00Z',
          safety_status: 'eligible',
          movements: [{ movement: 'squat', score: 91 }],
        },
        comparisons: [{ status: 'comparable', score_difference: 4.5 }],
      },
    ],
    practice_adherence: { logged_sessions: 3, mean_completion_percent: 85 },
    interpretation: 'Performance only.',
  });
  assert.equal(prog.sessions.length, 1);
  assert.equal(prog.sessions[0].detailLabel, '+4.5 pts');
  assert.match(prog.practiceSummary ?? '', /3 practice logs/);

  const alerts = normalizeAlertsPayload({
    alerts: [
      { id: 'a1', severity: 'caution', reason_codes: ['minor_pain'], created_at: '2026-12-10T10:00:00Z', recommended_next_action: 'Monitor', acknowledged_at: null },
      { id: 'a2', severity: 'urgent', reason_codes: ['red_flag'], created_at: '2026-12-10T09:00:00Z', recommended_next_action: 'Stop', acknowledged_at: null },
    ],
  });
  assert.equal(alerts[0].id, 'a2');
  assert.equal(alerts[0].acknowledged, false);

  const trends = normalizePainTrendsPayload({
    trends: [{ region: 'lower_back', status: 'improving', change: -2, span_days: 7 }],
  });
  assert.equal(trends[0].region, 'lower back');
  assert.equal(trends[0].status, 'improving');
});

test('buildGuidanceRequest maps P3 findings and safetyIntake to backend CoachRequest schema', () => {
  assert.equal(toCoachFindingCode('DEEP_FLEXION'), 'limited_range_of_motion');
  assert.equal(toCoachFindingCode('REP_COMPLETE'), 'movement_control_deviation');
  const req = buildGuidanceRequest({
    movement: 'squat',
    reps: 3,
    qualityPct: 90,
    findings: [{ code: 'DEEP_FLEXION', message: 'Deep knee flexion', timestamp_ms: 1200 }],
    language: 'es',
  });
  assert.equal(req.analysis.movement, 'squat');
  assert.equal(req.analysis.findings[0].code, 'limited_range_of_motion');
  assert.equal(req.language, 'es');
});
