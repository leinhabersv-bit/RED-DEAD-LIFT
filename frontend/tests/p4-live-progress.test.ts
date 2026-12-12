import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseLiveProgress } from '../src/features/dashboard/liveProgress.ts';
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
