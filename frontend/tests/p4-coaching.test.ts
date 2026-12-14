import test from 'node:test';
import assert from 'node:assert/strict';
import {
  downloadAssessmentPdf,
} from '../src/features/assessment/p3Api.ts';
import {
  buildGuidanceRequest,
  practiceCards,
  buildLocalSessionSummary,
  formatProgressDelta,
  normalizeAlertsPayload,
  normalizePainTrendsPayload,
  normalizeProgressPayload,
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

test('downloadAssessmentPdf fetches /api/report/{id}/pdf with Bearer token and handles errors', async () => {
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
    assert.equal(requestedUrl, `/api/report/${uuid}/pdf`);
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
          report_id: 'server-report-id',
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
  assert.equal(prog.sessions[0].reportId, 'server-report-id');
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

test('coaching leaves unknown safety answers and unverified findings out', () => {
  const req = buildGuidanceRequest({
    movement: 'squat',
    reps: 3,
    qualityPct: 90,
    findings: [{ code: 'DEEP_FLEXION', message: 'Deep knee flexion', timestamp_ms: 1200 }],
    language: 'es',
  });
  assert.deepEqual(req.safety_intake, {});
  assert.equal('analysis' in req, false);
  assert.equal(req.language, 'es');
});


test('empty server permission is never converted into all movements permitted', () => {
  const result = toContractSafetyDecision({ status: 'eligible', allowed_movements: [], explanation: 'No available movement', escalation_message: null });
  assert.deepEqual(result.permitted_movements, []);
  assert.equal(result.restricted_movements.length, 5);
});

test('standalone practice activity takes precedence and unknown safety is not eligible', () => {
  const result = normalizeProgressPayload({
    assessments: [{ assessment: { session_id: 's1', movements: [{ movement: 'squat', score: 76 }] } }],
    practice_activity: { logged_sessions: 2, mean_completion_percent: 50 },
    practice_adherence: { logged_sessions: 0 },
  });
  assert.match(result.practiceSummary ?? '', /2 practice logs/);
  assert.equal(result.sessions[0].safetyStatus, 'Unknown');
  assert.match(result.sessions[0].detailLabel, /Movement score/);
});


test('PDF downloads reject non-PDF responses and an account switch', async () => {
  const original = globalThis.fetch;
  const id = '550e8400-e29b-41d4-a716-446655440000';
  let token = 'first-account';
  try {
    globalThis.fetch = async () => Response.json({detail:'Not a PDF'});
    assert.equal((await downloadAssessmentPdf(id, () => token)).ok, false);
    globalThis.fetch = async () => {
      token = 'second-account';
      return new Response('%PDF', {headers:{'Content-Type':'application/pdf'}});
    };
    assert.equal((await downloadAssessmentPdf(id, () => token)).ok, false);
  } finally { globalThis.fetch = original; }
});

test('practice cards use server recommendation fields and require permission for the same movement', () => {
  const data = {
    decision: { status: 'available', movement: 'squat' }, source: 'deterministic_fallback',
    safety: { status: 'eligible', allowed_movements: ['squat'], restricted_movements: [] as string[] },
    recommendations: [{ practice_name: 'Control', observation: 'Variation', focus: 'Tempo', reason: 'Consistency' }],
  };
  assert.deepEqual(practiceCards(data, 'squat'), [{ name: 'Control', observation: 'Variation', focus: 'Tempo', reason: 'Consistency' }]);
  assert.deepEqual(practiceCards(data, 'jump'), []);
  assert.deepEqual(practiceCards({ ...data, source: 'mock' }, 'squat'), []);
  assert.deepEqual(practiceCards({ ...data, safety: { ...data.safety, status: 'urgent' } }, 'squat'), []);
  data.safety.restricted_movements.push('squat');
  assert.deepEqual(practiceCards(data, 'squat'), []);
});

test('same-day reports sort by instant and suppress incompatible deltas', () => {
  const sessions = normalizeProgressPayload({ assessments: ['06', '15'].map(hour => ({
    assessment: { session_id: hour, completed_at: '2026-12-10T' + hour + ':00:00Z', movements: [{movement: 'jump'}] },
    comparisons: [{ movement: 'jump', status: 'incompatible', score_difference: 50 }],
  })) }).sessions;
  assert.deepEqual(sessions.map(row => row.sessionId), ['15', '06']);
  assert.equal(sessions[0].detailLabel, 'incompatible');
});

import { parsePracticePlan,parseTrustedGuidanceReference } from '../src/features/coaching/practicePlan.ts';
test('V14 practice plan accepts complete server guidance only with trusted real references',()=>{
  const reference=parseTrustedGuidanceReference({session_id:'c125e8bd-dcf5-4b9e-82f0-a287f7e7d1db',safety_decision_id:'882ba403-b711-4c25-8f21-235da4c673ab',analysis_id:'b51cd283-af92-4c9c-8bdc-11409c60d0d4',data_mode:'real'})!;
  const activity={practice_id:'approved_example',name:'Example',objective:'Review the approved observation',instructions:['Example instruction'],suggested_amount:{repetitions:5,duration_seconds:null},rest_guidance:'Example rest',progression_conditions:['Example condition'],safety_restrictions:['Stop for discomfort'],finding_codes:['movement_control_deviation']};
  const envelope={safety:{status:'eligible',allowed_movements:['squat'],restricted_movements:[]},decision:{status:'available',movement:'squat',reason_code:'available',message:'Example only'},plan:{movement:'squat',recheck_before_practice:true,activities:[activity]}};
  assert.equal(parsePracticePlan(envelope,'squat',null).status,'unverified');
  assert.equal(parsePracticePlan(envelope,'squat',reference).activities[0].amount,'5 repetitions');
  assert.equal(parsePracticePlan({...envelope,decision:{...envelope.decision,status:['available']}},'squat',reference).status,'unverified');
  assert.equal(parsePracticePlan({...envelope,safety:{...envelope.safety,status:['eligible']}},'squat',reference).status,'unverified');
  assert.equal(parsePracticePlan({...envelope,decision:{...envelope.decision,movement:'lunge'}},'squat',reference).activities.length,0);
  assert.equal(parsePracticePlan({...envelope,safety:{...envelope.safety,status:'consult'}},'squat',reference).status,'blocked');
  assert.equal(parsePracticePlan({...envelope,plan:{...envelope.plan,activities:[{...activity,suggested_amount:{repetitions:5,duration_seconds:30}}]}},'squat',reference).status,'unverified');
  assert.equal(parsePracticePlan({...envelope,plan:{...envelope.plan,activities:[activity,activity]}},'squat',reference).activities.length,0);
  assert.equal(parseTrustedGuidanceReference({...reference,data_mode:'synthetic'}),null);
  assert.equal(parseTrustedGuidanceReference({...reference,session_id:'p3-local'}),null);
  assert.equal(parsePracticePlan({...envelope,decision:{...envelope.decision,status:'insufficient_evidence'},plan:null},'squat',null).status,'insufficient_evidence');
});

test('V14 guidance payload only includes the complete real server reference, not local IDs',()=>{
  const reference=parseTrustedGuidanceReference({session_id:'c125e8bd-dcf5-4b9e-82f0-a287f7e7d1db',safety_decision_id:'882ba403-b711-4c25-8f21-235da4c673ab',analysis_id:'b51cd283-af92-4c9c-8bdc-11409c60d0d4',data_mode:'real'})!;
  assert.deepEqual(buildGuidanceRequest({movement:'squat',trustedReference:reference}),{safety_intake:{},language:'en',...reference});
  assert.deepEqual(buildGuidanceRequest({movement:'squat',trustedReference:{...reference,analysis_id:'local-replay'}}),{safety_intake:{},language:'en'});
});


import { chatTurn, speechTurn, conversationId, recoverySafety } from '../src/features/coaching/conversationRecovery.ts';
test('recovery requests use either a verified conversation or fresh context, never both',()=>{
  const id='c125e8bd-dcf5-4b9e-82f0-a287f7e7d1db';
  const context={safety_intake:{pain_level:0}};
  assert.deepEqual(chatTurn('en','why?',id,context),{language:'en',question:'why?',conversation_id:id});
  assert.deepEqual(chatTurn('en','why?',null,context),{language:'en',question:'why?',context});
  assert.deepEqual(speechTurn('en',id,context,false),{language:'en',category:'assessment_summary',conversation_id:id});
  assert.deepEqual(speechTurn('es',null,context,true),{language:'es',category:'safety_message',...context});
  assert.equal(conversationId('local-replay'),null);
});
test('conversation recovery does not treat missing or restrictive safety as authorization',()=>{
  const safety={status:'eligible',allowed_movements:['squat'],restricted_movements:[]};
  assert.equal(recoverySafety(safety,'squat').status,'ready');
  assert.equal(recoverySafety({...safety,restricted_movements:['squat']},'squat').status,'hold');
  assert.equal(recoverySafety({...safety,status:'urgent',escalation_message:'Urgent medical review'},'squat').message,'Urgent medical review');
  assert.equal(recoverySafety({...safety,restricted_movements:undefined},'squat').status,'unknown');
  assert.equal(recoverySafety({},'squat').status,'unknown');
  assert.equal(recoverySafety({...safety, restricted_movements: [['squat']]}, 'squat').status, 'unknown');
  assert.equal(recoverySafety({...safety, allowed_movements: ['squat', null]}, 'squat').status, 'unknown');
});

test('symptom trend details preserve valid zeroes and reject invalid dates and scores', () => {
  const recorded_at = '2026-01-09T10:00:00Z';
  const [trend] = normalizePainTrendsPayload({trends:[{region:'knee',points:[
    {recorded_at,intensity:0},{recorded_at,intensity:11},{recorded_at:'bad',intensity:2},null,
  ]}]});
  assert.deepEqual(trend.points, [{ recordedAt: recorded_at, intensity: 0 }]);
});

test('session history includes every movement and withholds abstained metrics', () => {
  const [session] = normalizeProgressPayload({ assessments: [{ assessment: { session_id:'s1', movements: [
    { movement:'squat', score:0, confidence:0.9, joint_metrics:[{name:'knee_flexion',side:'right',value:78,unit:'degrees'}] },
    { movement:'jump', abstention_reason:'poor_tracking', score:80 },
  ] } }] }).sessions;
  assert.equal(session.movementLabel, 'squat, jump');
  assert.deepEqual(session.observations?.[0].details, ['Score · 0', 'Confidence · 90%', 'right knee flexion 78 degrees']);
  assert.deepEqual(session.observations?.[1].details, ['No measurement · poor tracking']);
});

test('history filters require movement and protocol on the same observation', async () => {
  const { filterSessions } = await import('../src/features/coaching/p4Logic.ts');
  const { sessions } = normalizeProgressPayload({ assessments: [{ assessment: { session_id:'s1', movements: [
    { movement:'squat', conditions:{ protocol:'side_view' } },
    { movement:'jump', conditions:{ protocol:'front_view' } },
  ] } }] });
  assert.equal(filterSessions(sessions,'squat','front_view',false).length,0);
  assert.equal(filterSessions(sessions,'jump','front_view',false).length,1);
  assert.equal(filterSessions(sessions,'jump','front_view',true).length,0);
  assert.equal(filterSessions(sessions,'','',false).length,1);
});
