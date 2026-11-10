import { test } from 'node:test';
import assert from 'node:assert/strict';
import { geminiRequest, parseGemini, recognize, GEMINI_MODEL } from '../src/gemini.js';

const SCHEMA = { type: 'object' };
const body = (...parts) => ({ candidates: [{ finishReason: 'STOP', content: { parts } }] });

test('geminiRequest: url, headers, body', () => {
  const { url, init } = geminiRequest('QUJD', 'k-test', '질문', SCHEMA);
  assert.equal(url, `https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_MODEL}:generateContent`);
  assert.equal(GEMINI_MODEL, 'gemini-3.5-flash-lite');
  assert.equal(init.method, 'POST');
  assert.deepEqual(init.headers, { 'x-goog-api-key': 'k-test', 'content-type': 'application/json' });
  const b = JSON.parse(init.body);
  assert.deepEqual(b.contents[0].parts[0], { inline_data: { mime_type: 'image/jpeg', data: 'QUJD' } });
  assert.deepEqual(b.contents[0].parts[1], { text: '질문' });
  assert.equal(b.generationConfig.responseMimeType, 'application/json');
  assert.deepEqual(b.generationConfig.responseJsonSchema, SCHEMA);
});
test('parseGemini success', () => {
  assert.deepEqual(parseGemini(200, body({ text: '{"a":1}' })), { ok: true, json: { a: 1 } });
});
test('parseGemini joins parts and skips thought parts', () => {
  assert.deepEqual(parseGemini(200, body({ thought: true, text: '생각' }, { text: '{"a":' }, { text: '2}' })), { ok: true, json: { a: 2 } });
});
test('parseGemini http error carries status and message', () => {
  assert.deepEqual(parseGemini(402, { error: { message: 'credits depleted' } }), { ok: false, error: 'HTTP_402: credits depleted' });
});
test('parseGemini MAX_TOKENS → TRUNCATED', () => {
  assert.deepEqual(parseGemini(200, { candidates: [{ finishReason: 'MAX_TOKENS', content: { parts: [{ text: '{' }] } }] }), { ok: false, error: 'TRUNCATED' });
});
test('parseGemini blocked (no candidates) and SAFETY → REFUSAL', () => {
  assert.deepEqual(parseGemini(200, { promptFeedback: { blockReason: 'SAFETY' } }), { ok: false, error: 'REFUSAL' });
  assert.deepEqual(parseGemini(200, { candidates: [{ finishReason: 'SAFETY' }] }), { ok: false, error: 'REFUSAL' });
});
test('parseGemini broken json → BAD_JSON', () => {
  assert.deepEqual(parseGemini(200, body({ text: '{oops' })), { ok: false, error: 'BAD_JSON' });
});
test('recognize uses injected fetch', async () => {
  const fetchFn = async () => ({ status: 200, json: async () => body({ text: '{"b":2}' }) });
  assert.deepEqual(await recognize('x', 'k', 'p', SCHEMA, fetchFn), { ok: true, json: { b: 2 } });
});
test('recognize network failure', async () => {
  const fetchFn = async () => { throw new Error('offline'); };
  assert.deepEqual(await recognize('x', 'k', 'p', SCHEMA, fetchFn), { ok: false, error: 'NETWORK: offline' });
});
