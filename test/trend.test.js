import test from 'node:test';
import assert from 'node:assert/strict';
import { vsLastMonth, trendPaths } from '../src/trend.js';

const pts = s => s.split(' ').filter(Boolean).map(p => p.split(',').map(Number));

test('vsLastMonth: 덜 쓰면 음수, 지난달 없으면 null', () => {
  assert.equal(vsLastMonth([10, 20, 30], [15, 40, 50], 2), -20);
  assert.equal(vsLastMonth([10, 20, 30], null, 2), null);
  assert.equal(vsLastMonth([10, 20, 30], [], 2), null);
});

test('vsLastMonth: 지난달이 짧으면 마지막 값과 비교', () => {
  assert.equal(vsLastMonth([10, 20, 30, 40], [5, 15], 4), 25);
});

test('trendPaths: cur는 선택일까지만, prev는 전체, 예산선이 가장 크면 맨 위', () => {
  const r = trendPaths([10, 20, 30, 40], [5, 15, 25, 35, 45], 100, 3, 5, 200, 100);
  assert.equal(pts(r.cur).length, 3);
  assert.equal(pts(r.prev).length, 5);
  assert.ok(r.limitY < pts(r.cur)[2][1]);
  assert.ok(r.limitY >= 0);
  assert.equal(r.x, pts(r.cur)[2][0]);
  assert.equal(r.y, pts(r.cur)[2][1]);
});

test('trendPaths: prevCum이 null이면 prev 빈 문자열, limit 0이어도 NaN 없음', () => {
  const r = trendPaths([0, 0, 0], null, 0, 2, 3, 200, 100);
  assert.equal(r.prev, '');
  for (const v of [r.limitY, r.x, r.y, ...pts(r.cur).flat()]) assert.ok(Number.isFinite(v));
  const e = trendPaths([], null, 0, 1, 1, 200, 100);
  for (const v of [e.limitY, e.x, e.y]) assert.ok(Number.isFinite(v));
});
