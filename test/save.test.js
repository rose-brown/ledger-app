import { test } from 'node:test';
import assert from 'node:assert/strict';
import { toRows, DEFAULT_PAYS } from '../src/ledger.js';
import { saveReceipt, saveMany } from '../src/save.js';
import { ROWS, LOTTE } from './fixtures.js';

// 메모리 시트: { [id]: rows } . 범위는 'A{s}:G{e}' 형태만 다룬다.
function fakeSheets(files, end = 20) {
  const calls = { set: 0, get: 0, formula: 0 };
  const parse = a1 => a1.match(/A(\d+):[GHI](\d+)/).slice(1).map(Number);
  return {
    calls,
    async getValues(id, a1) {
      calls.get++;
      const [s, e] = parse(a1);
      return (files[id] || []).slice(s - 1, e).map(r => [...r]);
    },
    async getFormula() { calls.formula++; return `=-SUMPRODUCT((('1.Transaction'!$A$3:$A$${end})=E$4))`; },
    async setValues(id, a1, values) {
      calls.set++;
      const [s] = parse(a1);
      values.forEach((r, i) => { files[id][s - 1 + i] = [...r]; });
    },
  };
}
function memStore() { const m = {}; return { get: k => m[k], set: (k, v) => { m[k] = v; }, m }; }
const base = () => ({ A: ROWS.map(r => [...r]) });
const args = (o = {}) => ({ draft: LOTTE, clientId: 'c1', yearIds: { 2026: 'A' }, pays: DEFAULT_PAYS, ...o });

test('lotte saves at row after last data row', async () => {
  const files = base(), sheets = fakeSheets(files), store = memStore();
  const r = await saveReceipt(args({ sheets, store }));
  assert.deepEqual(r, { ok: true, year: 2026, start: 11, count: 9, already: false });
  assert.deepEqual(files.A.slice(10, 19), toRows(LOTTE));
  assert.deepEqual(store.get('c1'), { status: 'done', year: 2026, start: 11, count: 9 });
});

test('same clientId twice writes once', async () => {
  const files = base(), sheets = fakeSheets(files), store = memStore();
  await saveReceipt(args({ sheets, store }));
  const r = await saveReceipt(args({ sheets, store }));
  assert.equal(sheets.calls.set, 1);
  assert.equal(r.already, true); assert.equal(r.start, 11);
});

test('pending with rows present becomes done', async () => {
  const files = base(), sheets = fakeSheets(files), store = memStore();
  toRows(LOTTE).forEach((row, i) => { files.A[10 + i] = row; });
  store.set('c1', { status: 'pending', year: 2026, start: 11, count: 9 });
  const r = await saveReceipt(args({ sheets, store }));
  assert.equal(sheets.calls.set, 0);
  assert.equal(r.ok, true); assert.equal(store.get('c1').status, 'done');
});

test('pending with empty rows rewrites same place', async () => {
  const files = base(), sheets = fakeSheets(files), store = memStore();
  store.set('c1', { status: 'pending', year: 2026, start: 11, count: 9 });
  const r = await saveReceipt(args({ sheets, store }));
  assert.equal(r.start, 11); assert.equal(sheets.calls.set, 1);
  assert.deepEqual(files.A.slice(10, 19), toRows(LOTTE));
});

test('pending with other rows → PENDING_CONFLICT', async () => {
  const files = base(), sheets = fakeSheets(files), store = memStore();
  store.set('c1', { status: 'pending', year: 2026, start: 5, count: 9 });
  const r = await saveReceipt(args({ sheets, store }));
  assert.equal(r.ok, false); assert.equal(r.error, 'PENDING_CONFLICT');
  assert.equal(sheets.calls.set, 0);
});

test("previous-year receipt goes to that year's sheet", async () => {
  const files = { ...base(), B: ROWS.map(r => [...r]) }, sheets = fakeSheets(files), store = memStore();
  const draft = { ...LOTTE, date: '2025-12-31' };
  const r = await saveReceipt(args({ draft, sheets, store, yearIds: { 2025: 'B', 2026: 'A' } }));
  assert.equal(r.year, 2025);
  assert.equal(files.B[10][0], 12); assert.equal(files.B[10][1], 31);
  assert.equal(files.A.length, ROWS.length);
});

test('missing year → YEAR_FILE_MISSING', async () => {
  const r = await saveReceipt(args({ sheets: fakeSheets(base()), store: memStore(), yearIds: {} }));
  assert.deepEqual(r, { ok: false, error: 'YEAR_FILE_MISSING', detail: 2026 });
});

test('write past income statement range is refused', async () => {
  const files = base(), sheets = fakeSheets(files, 15);
  const r = await saveReceipt(args({ sheets, store: memStore() }));
  assert.equal(r.error, 'SHEET_RANGE_EXCEEDED'); assert.equal(sheets.calls.set, 0);
});

test('invalid draft → error codes, no write', async () => {
  const sheets = fakeSheets(base());
  const r = await saveReceipt(args({ draft: { ...LOTTE, pay: '' }, sheets, store: memStore() }));
  assert.equal(r.ok, false); assert.equal(r.error, 'INVALID'); assert.deepEqual(r.detail, ['NO_PAY']);
  assert.equal(sheets.calls.set, 0);
});

test('pending in another year file with rows there → PENDING_CONFLICT', async () => {
  const files = { A: ROWS.map(r => [...r]), B: ROWS.map(r => [...r]) }, sheets = fakeSheets(files), store = memStore();
  toRows(LOTTE).forEach((row, i) => { files.A[10 + i] = row; });
  store.set('c1', { status: 'pending', year: 2026, start: 11, count: 9 });
  const draft = { ...LOTTE, date: '2025-10-26' };
  const r = await saveReceipt(args({ draft, sheets, store, yearIds: { 2025: 'B', 2026: 'A' } }));
  assert.equal(r.error, 'PENDING_CONFLICT'); assert.equal(sheets.calls.set, 0);
  assert.equal(files.B.length, ROWS.length);
});

test('pending in another year file, empty there → fresh save in new year', async () => {
  const files = { A: ROWS.map(r => [...r]), B: ROWS.map(r => [...r]) }, sheets = fakeSheets(files), store = memStore();
  store.set('c1', { status: 'pending', year: 2026, start: 11, count: 9 });
  const draft = { ...LOTTE, date: '2025-10-26' };
  const r = await saveReceipt(args({ draft, sheets, store, yearIds: { 2025: 'B', 2026: 'A' } }));
  assert.equal(r.year, 2025); assert.equal(r.start, 11); assert.equal(files.A.length, ROWS.length);
});

test('pending retry keeps range check and treats memo-only rows as occupied', async () => {
  const files = base(), sheets = fakeSheets(files, 15), store = memStore();
  store.set('c1', { status: 'pending', year: 2026, start: 11, count: 9 });
  assert.equal((await saveReceipt(args({ sheets, store }))).error, 'SHEET_RANGE_EXCEEDED');
  const f2 = base(); f2.A[11] = ['', '', '', '', '', '', '손메모'];
  const s2 = memStore(); s2.set('c1', { status: 'pending', year: 2026, start: 11, count: 9 });
  assert.equal((await saveReceipt(args({ sheets: fakeSheets(f2), store: s2 }))).error, 'PENDING_CONFLICT');
});

test('pending record keeps the draft for recovery after reload', async () => {
  const files = base(), store = memStore();
  const sheets = { ...fakeSheets(files), async setValues() { throw new Error('offline'); } };
  await assert.rejects(saveReceipt(args({ sheets, store })));
  assert.equal(store.get('c1').status, 'pending');
  assert.deepEqual(store.get('c1').draft, LOTTE);
});

// ---------- saveMany: 토스 여러 건을 연도당 읽기 몇 번·쓰기 1번으로 ----------
const one = (n, o = {}) => ({ merchant: `가게${n}`, date: '2026-11-09', pay: '삼성카드', coupon: 0, amount: 1000 + n,
  items: [{ name: `가게${n}`, amt: 1000 + n, disc: 0, cat: '식비' }], ...o });
const many = (n, o) => Array.from({ length: n }, (_, i) => ({ draft: one(i, o), clientId: `t${i}` }));
const margs = (o = {}) => ({ yearIds: { 2026: 'A' }, pays: DEFAULT_PAYS, ...o });
const allRows = its => its.flatMap(x => toRows(x.draft));

test('saveMany: 47 drafts → 1 formula + 1 read + 1 write, rows contiguous in order', async () => {
  const files = base(), sheets = fakeSheets(files, 500), store = memStore(), its = many(47);
  const r = await saveMany(margs({ items: its, sheets, store }));
  assert.equal(r.ok, true); assert.equal(r.saved.length, 47);
  assert.deepEqual(sheets.calls, { set: 1, get: 1, formula: 1 });
  assert.deepEqual(files.A.slice(10), allRows(its));
  assert.deepEqual(store.get('t0'), { status: 'done', year: 2026, start: 11, count: 2 });
  assert.deepEqual(store.get('t46'), { status: 'done', year: 2026, start: 11 + 92, count: 2 });
});

test('saveMany: already-done skipped, rest written once, saved lists all', async () => {
  const files = base(), sheets = fakeSheets(files, 500), store = memStore(), its = many(10);
  await saveMany(margs({ items: its.slice(0, 4), sheets, store }));
  const r = await saveMany(margs({ items: its, sheets, store }));
  assert.equal(sheets.calls.set, 2);
  assert.equal(r.saved.length, 10);
  assert.deepEqual(files.A.slice(10), allRows(its));
});

test('saveMany: 47 pending with rows already present → done with a single read, no write', async () => {
  const files = base(), sheets = fakeSheets(files, 500), store = memStore(), its = many(47);
  allRows(its).forEach((row, i) => { files.A[10 + i] = row; });
  its.forEach((x, i) => store.set(x.clientId, { status: 'pending', year: 2026, start: 11 + i * 2, count: 2, draft: x.draft }));
  const r = await saveMany(margs({ items: its, sheets, store }));
  assert.equal(r.ok, true); assert.equal(r.saved.length, 47);
  assert.deepEqual(sheets.calls, { set: 0, get: 1, formula: 0 });
  assert.ok(its.every(x => store.get(x.clientId).status === 'done'));
  assert.equal(files.A.length, 10 + 94);
});

test('saveMany: pending with empty rows is rewritten, no duplicates', async () => {
  const files = base(), sheets = fakeSheets(files, 500), store = memStore(), its = many(3);
  its.forEach((x, i) => store.set(x.clientId, { status: 'pending', year: 2026, start: 11 + i * 2, count: 2, draft: x.draft }));
  const r = await saveMany(margs({ items: its, sheets, store }));
  assert.equal(r.ok, true); assert.equal(sheets.calls.set, 1);
  assert.deepEqual(files.A.slice(10), allRows(its));
  assert.deepEqual(store.get('t2'), { status: 'done', year: 2026, start: 15, count: 2 });
});

test('saveMany: pending over other rows → PENDING_CONFLICT, nothing written', async () => {
  const files = base(), sheets = fakeSheets(files, 500), store = memStore(), its = many(2);
  store.set('t0', { status: 'pending', year: 2026, start: 5, count: 2, draft: its[0].draft });
  const r = await saveMany(margs({ items: its, sheets, store }));
  assert.equal(r.ok, false); assert.equal(r.error, 'PENDING_CONFLICT'); assert.equal(r.id, 't0');
  assert.equal(sheets.calls.set, 0); assert.equal(files.A.length, ROWS.length);
});

test('saveMany: past income statement range → refused before any write or record', async () => {
  const files = base(), sheets = fakeSheets(files, 15), store = memStore();
  const r = await saveMany(margs({ items: many(47), sheets, store }));
  assert.equal(r.error, 'SHEET_RANGE_EXCEEDED'); assert.equal(r.detail, 15);
  assert.equal(sheets.calls.set, 0); assert.equal(store.get('t0'), undefined);
});

test('saveMany: one invalid draft → INVALID with its id, nothing written', async () => {
  const files = base(), sheets = fakeSheets(files, 500), store = memStore(), its = many(5);
  its[3] = { draft: one(3, { pay: '' }), clientId: 't3' };
  const r = await saveMany(margs({ items: its, sheets, store }));
  assert.deepEqual([r.ok, r.error, r.detail, r.id], [false, 'INVALID', ['NO_PAY'], 't3']);
  assert.equal(sheets.calls.set, 0); assert.equal(store.get('t0'), undefined);
});

test('saveMany: two years → each year file read once and written once', async () => {
  const files = { A: ROWS.map(r => [...r]), B: ROWS.map(r => [...r]) }, sheets = fakeSheets(files, 500), store = memStore();
  const its = [...many(2), ...many(2, { date: '2025-12-31' }).map(x => ({ ...x, clientId: 'p' + x.clientId }))];
  const r = await saveMany(margs({ items: its, sheets, store, yearIds: { 2025: 'B', 2026: 'A' } }));
  assert.equal(r.ok, true);
  assert.deepEqual(sheets.calls, { set: 2, get: 2, formula: 2 });
  assert.equal(files.B[10][0], 12); assert.equal(files.A[10][0], 11);
});

test('saveMany: write fails → all pending with draft; retry saves without duplicates', async () => {
  const files = base(), store = memStore(), its = many(3);
  const bad = { ...fakeSheets(files, 500), async setValues() { throw new Error('offline'); } };
  await assert.rejects(saveMany(margs({ items: its, sheets: bad, store })));
  assert.ok(its.every(x => store.get(x.clientId).status === 'pending' && store.get(x.clientId).draft));
  const r = await saveMany(margs({ items: its, sheets: fakeSheets(files, 500), store }));
  assert.equal(r.ok, true);
  assert.deepEqual(files.A.slice(10), allRows(its));
});

test('saveMany: missing year file → YEAR_FILE_MISSING before any write', async () => {
  const sheets = fakeSheets(base(), 500);
  const r = await saveMany(margs({ items: many(2), sheets, store: memStore(), yearIds: {} }));
  assert.deepEqual([r.ok, r.error, r.detail], [false, 'YEAR_FILE_MISSING', 2026]);
  assert.equal(sheets.calls.set, 0);
});

test('saveMany reports its phases: range → read → write', async () => {
  const files = base(), phases = [];
  await saveMany(margs({ items: many(3), sheets: fakeSheets(files, 500), store: memStore(), onPhase: p => phases.push(p) }));
  assert.deepEqual(phases, ['range', 'read', 'write']);
});
test('saveMany reports a recovery phase for pending records and no write phase when nothing is left', async () => {
  const files = base(), store = memStore(), its = many(2), phases = [];
  allRows(its).forEach((row, i) => { files.A[10 + i] = row; });
  its.forEach((x, i) => store.set(x.clientId, { status: 'pending', year: 2026, start: 11 + i * 2, count: 2, draft: x.draft }));
  await saveMany(margs({ items: its, sheets: fakeSheets(files, 500), store, onPhase: p => phases.push(p) }));
  assert.deepEqual(phases, ['recover']);
});

test('saved range is A:I', async () => {
  const files = base(), sheets = fakeSheets(files), store = memStore(), seen = [];
  const set = sheets.setValues; sheets.setValues = (id, a1, v) => { seen.push(a1); return set(id, a1, v); };
  await saveReceipt(args({ sheets, store }));
  assert.deepEqual(seen, ["'1.Transaction'!A11:I19"]);
});
test('pending recovery tolerates leading space / missing H from sheet', async () => {
  const files = base(), sheets = fakeSheets(files), store = memStore();
  const draft = { ...LOTTE, items: LOTTE.items.map(x => ({ ...x, sub: '장보기' })) };
  toRows(draft).forEach((row, i) => { files.A[10 + i] = row[7] ? [...row.slice(0, 7), ' ' + row[7]] : row.slice(0, 7); });
  store.set('c1', { status: 'pending', year: 2026, start: 11, count: 9, draft });
  const r = await saveReceipt(args({ draft, sheets, store }));
  assert.equal(sheets.calls.set, 0); assert.equal(r.already, true);
});
