import { test } from 'node:test';
import assert from 'node:assert/strict';
import { currentAlertSnapshot, parseLiveProgress } from '../src/features/dashboard/liveProgress.ts';
import { mapBodyRegion } from '../src/features/assessment/p3Api.ts';

test('progress charts preserve non-comparable gaps and order sessions chronologically', () => {
  const point = (session_id: string, completed_at: string, comparable_score: unknown, comparison_status = 'comparable') => ({ session_id, completed_at, comparable_score, comparison_status });
  const data = { movement_trends: [{ movement: 'squat', points: [
    point('b','2026-12-02T10:00:00Z',80),
    point('a','2026-12-01T10:00:00Z',60,'baseline'),
    point('c','2026-12-03T10:00:00Z',null),
    point('d','2026-12-04T10:00:00Z',99,'incompatible'),
    point('e','2026-12-05T10:00:00Z',101),
  ] }] };
  assert.deepEqual(parseLiveProgress(data).map(row => row.points.map(p => p.score)), [[60,80,null,null,null]]);
  assert.deepEqual(parseLiveProgress(null), []);
});
test('new body-map regions retain the existing backend region vocabulary', () => {
  assert.equal(mapBodyRegion('Left knee'), 'knee');
  assert.equal(mapBodyRegion('Right shoulder'), 'shoulder');
  assert.equal(mapBodyRegion('Lower back'), 'lower_back');
});


test('measurement date and comparison limitations are retained', () => {
  const data = { movement_trends: [{ movement: 'squat', latest_comparison: { limitations: ['Different camera view'] }, points: [
    { session_id: 'a', completed_at: '2026-12-12T10:00:00Z', measured_at: '2026-12-01T10:00:00Z', comparable_score: 70, comparison_status: 'baseline' },
    { session_id: 'b', completed_at: '2026-12-04T10:00:00Z', comparable_score: null, comparison_status: 'incompatible' },
  ] }] };
  const [trend] = parseLiveProgress(data);
  assert.equal(trend.points[0].date, '2026-12-01T10:00:00Z');
  assert.equal(trend.points[1].score, null);
  assert.deepEqual(trend.limitations, ['Different camera view']);
});


test('current alerts include injury and screening holds, not just symptom alerts', () => {
  const payload = { alerts: { alerts: [{id:'injury',severity:'consult',acknowledged_at:'2026-12-12T10:00:00Z'},{id:'old',severity:'urgent'}], current_alert_ids:['injury'], highest_current_severity:'consult' }, dual_verification: {current_symptom_alert_ids:[]} };
  assert.deepEqual(currentAlertSnapshot(payload), {ids:['injury'],severity:'consult'});
  assert.equal(currentAlertSnapshot({alerts:{...payload.alerts,highest_current_severity:null}}), null);
  assert.equal(currentAlertSnapshot({alerts:{...payload.alerts,current_alert_ids:['missing']}}), null);
  assert.deepEqual(currentAlertSnapshot({alerts:{alerts:payload.alerts.alerts,current_alert_ids:[],highest_current_severity:null}}), {ids:[],severity:null});
  assert.equal(currentAlertSnapshot({alerts:{alerts:[]}}), null);
});
