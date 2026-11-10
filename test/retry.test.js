import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fetchRetry } from '../src/retry.js';

const res = status => ({ status });
const noSleep = () => { const log = []; return { log, sleep: async ms => { log.push(ms); } }; };

test('fetchRetry: first response returned, no waiting', async () => {
  const { log, sleep } = noSleep();
  const r = await fetchRetry(async () => res(200), 'u', {}, { sleep });
  assert.equal(r.status, 200); assert.deepEqual(log, []);
});
test('fetchRetry: 429 waits the ladder then returns the good response, reporting each retry', async () => {
  const { log, sleep } = noSleep(), seen = [], codes = [429, 429, 200];
  const r = await fetchRetry(async () => res(codes.shift()), 'u', {}, { waits: [1, 2, 3], sleep, onRetry: x => seen.push(x) });
  assert.equal(r.status, 200); assert.deepEqual(log, [1, 2]);
  assert.deepEqual(seen, [{ n: 1, of: 3, ms: 1, reason: '429' }, { n: 2, of: 3, ms: 2, reason: '429' }]);
});
test('fetchRetry: 429 past the ladder returns the 429 for the caller to report', async () => {
  const { sleep } = noSleep();
  const r = await fetchRetry(async () => res(429), 'u', {}, { waits: [1], sleep });
  assert.equal(r.status, 429);
});
test('fetchRetry: other statuses (401, 500) are returned untouched', async () => {
  const { log, sleep } = noSleep();
  assert.equal((await fetchRetry(async () => res(401), 'u', {}, { sleep })).status, 401);
  assert.equal((await fetchRetry(async () => res(500), 'u', {}, { sleep })).status, 500);
  assert.deepEqual(log, []);
});
test('fetchRetry: network error retried, then success', async () => {
  const { log, sleep } = noSleep(); let n = 0;
  const r = await fetchRetry(async () => { if (n++ < 2) throw new TypeError('Failed to fetch'); return res(200); }, 'u', {}, { waits: [5, 6], sleep });
  assert.equal(r.status, 200); assert.deepEqual(log, [5, 6]);
});
test('fetchRetry: gives up with label, original message and retry count', async () => {
  const { sleep } = noSleep();
  await assert.rejects(
    fetchRetry(async () => { throw new TypeError('Failed to fetch'); }, 'u', {}, { waits: [1, 2], sleep, label: '시트 쓰기' }),
    e => e.message === '시트 쓰기 실패: Failed to fetch (재시도 2회 후)');
});
test('fetchRetry: no retries configured → label and message only', async () => {
  await assert.rejects(
    fetchRetry(async () => { throw new TypeError('Failed to fetch'); }, 'u', {}, { waits: [], label: '시트 읽기' }),
    e => e.message === '시트 읽기 실패: Failed to fetch');
});
test('fetchRetry: POST network error is not repeated (may have run), POST 429 is', async () => {
  const { log, sleep } = noSleep(); let calls = 0;
  await assert.rejects(fetchRetry(async () => { calls++; throw new TypeError('Failed to fetch'); }, 'u', { method: 'POST' }, { waits: [1, 2], sleep }));
  assert.equal(calls, 1); assert.deepEqual(log, []);
  const codes = [429, 200];
  assert.equal((await fetchRetry(async () => res(codes.shift()), 'u', { method: 'POST' }, { waits: [1], sleep })).status, 200);
});
test('fetchRetry: a request with no answer is aborted after timeoutMs and reported as a timeout', async () => {
  const hang = (url, init) => new Promise((_, reject) => init.signal.addEventListener('abort', () => reject(new Error('aborted'))));
  await assert.rejects(
    fetchRetry(hang, 'u', {}, { waits: [], timeoutMs: 20, label: '시트 읽기' }),
    e => e.message === '시트 읽기 실패: 응답이 없어요 (시간 초과)');
});
