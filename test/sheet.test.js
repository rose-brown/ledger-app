import { test } from 'node:test';
import assert from 'node:assert/strict';
import { toRows } from '../src/ledger.js';
import { headerRow, lastDataRow, rangeEnd, monthSpend, dayEntries, hasSame, dupFlags } from '../src/sheet.js';
import { ROWS, LOTTE } from './fixtures.js';

test('headerRow → 3', () => {
  assert.equal(headerRow(ROWS), 3);
  assert.equal(headerRow([['month']]), 1);
  assert.equal(headerRow([['x']]), -1);
});

test('lastDataRow ignores F-only rows → 10', () => {
  assert.equal(lastDataRow(ROWS), 10);
  assert.equal(lastDataRow(ROWS.slice(0, 3)), 3);
});

test('rangeEnd parses $A$3:$A$12074 → 12074', () => {
  const f = "=-SUMPRODUCT((('1.Transaction'!$A$3:$A$12074)=E$4)*(('1.Transaction'!$C$3:$C$12074)=$C33),(('1.Transaction'!$E$3:$E$12074)))";
  assert.equal(rangeEnd(f), 12074);
  assert.equal(rangeEnd('=1+1'), null);
});

test('monthSpend: 8월 total 7600 (미분류·월급 제외)', () => {
  assert.deepEqual(monthSpend(ROWS, 8), { total: 7600, byDay: { 18: 7600 } });
});

test('dayEntries 8/18 → 식비 + 집계 안 됨', () => {
  assert.deepEqual(dayEntries(ROWS, 8, 18), [
    { merchant: '서브웨이 에그마요', cat: '식비', pay: '롯데카드A', amount: 7600, counted: true },
    { merchant: '?', cat: '미분류', pay: '현금', amount: 3000, counted: false },
  ]);
});

test('dayEntries 8/19 (수입) → []', () => {
  assert.deepEqual(dayEntries(ROWS, 8, 19), []);
});

test('monthSpend after lotte rows: 10월 15780', () => {
  const rows = [...ROWS, ...toRows(LOTTE)];
  assert.deepEqual(monthSpend(rows, 10), { total: 15780, byDay: { 26: 15780 } });
});

test('dayEntries lotte → one entry', () => {
  assert.deepEqual(dayEntries([...ROWS, ...toRows(LOTTE)], 10, 26), [
    { merchant: '롯데백화점 본점', cat: '식비', pay: '삼성카드', amount: 15780, counted: true }]);
});

test('dayEntries multi-category label', () => {
  const rows = [[10, 1, '식비', '', 5000, '', 'a'], [10, 1, '쇼핑', '', 2000, '', 'b'], [10, 1, '', '현금', '', 7000, '마트']];
  assert.deepEqual(dayEntries(rows, 10, 1), [{ merchant: '마트', cat: '식비 외 1', pay: '현금', amount: 7000, counted: true }]);
});

test('hasSame detects same day/pay/amount', () => {
  const rows = [...ROWS, ...toRows(LOTTE)];
  assert.equal(hasSame(rows, LOTTE), true);
  assert.equal(hasSame(rows, { ...LOTTE, amount: 1 }), false);
});

// ---------- dupFlags: 목록의 토스 거래가 시트에 이미 있는지 (개수로 맞춤) ----------
const cr = (m, d, pay, f) => [m, d, '', pay, '', f, '메모'];
const dr = (m, d, cat, e) => [m, d, cat, '', e, '', '메모'];
const it = (date, pay, amount, o = {}) => ({ date, pay, amount, ...o });

test('dupFlags: only a matching credit row (month, day, pay, amount) counts', () => {
  const rows = { 2026: [dr(11, 9, '식비', 3000), cr(11, 9, '삼성카드', 3000)] };
  assert.deepEqual(dupFlags([it('2026-11-09', '삼성카드', 3000), it('2026-11-09', '삼성카드', 3001),
    it('2026-11-10', '삼성카드', 3000), it('2026-11-09', '현금', 3000)], rows), [true, false, false, false]);
});
test('dupFlags: same key twice in the list but once in the sheet → only the first is a duplicate', () => {
  const rows = { 2026: [cr(11, 9, '삼성카드', 3000)] };
  assert.deepEqual(dupFlags([it('2026-11-09', '삼성카드', 3000), it('2026-11-09', '삼성카드', 3000)], rows), [true, false]);
});
test('dupFlags: sheet has two → both are duplicates', () => {
  const rows = { 2026: [cr(11, 9, '삼성카드', 3000), cr(11, 9, '삼성카드', 3000)] };
  assert.deepEqual(dupFlags([it('2026-11-09', '삼성카드', 3000), it('2026-11-09', '삼성카드', 3000)], rows), [true, true]);
});
test('dupFlags: saved items, items without pay or amount, and years not loaded are never flagged', () => {
  const rows = { 2026: [cr(11, 9, '삼성카드', 3000)] };
  assert.deepEqual(dupFlags([it('2026-11-09', '삼성카드', 3000, { done: true }), it('2026-11-09', '', 3000),
    it('2026-11-09', '삼성카드', 0), it('2025-11-09', '삼성카드', 3000)], rows), [false, false, false, false]);
  // a saved item does not use up the sheet's row
  assert.deepEqual(dupFlags([it('2026-11-09', '삼성카드', 3000, { done: true }), it('2026-11-09', '삼성카드', 3000)], rows), [false, true]);
});
test('dupFlags: each year is matched against its own rows; string numbers from the sheet work', () => {
  const rows = { 2025: [['12', '31', '', '삼성카드', '', '3000', 'm']], 2026: [] };
  assert.deepEqual(dupFlags([it('2025-12-31', '삼성카드', 3000), it('2026-12-31', '삼성카드', 3000)], rows), [true, false]);
});

test('dayEntries withRows: memo from I, sub from H', async () => {
  const { dayEntries } = await import('../src/sheet.js');
  const rows = [['month'], [11, 5, '식비', '', 9000, '', '김밥', ' 간식', '친구랑'], [11, 5, '', '삼성카드', '', 9000, '분식집', '', '친구랑']];
  const [e] = dayEntries(rows, 11, 5, { withRows: true });
  assert.equal(e.memo, '친구랑'); assert.equal(e.sub, '간식');
});

test('dayEntries withRows: 첫 차변 행 J열 계산식', () => {
  const pay = [11, 27, '', '삼성카드', '', 573000, '여신티켓', '', ''];
  const withJ = [['month'], [11, 27, '병원비', '', 573000, '', '여신티켓', '피부', '', ' 573000/10 '], pay];
  assert.equal(dayEntries(withJ, 11, 27, { withRows: true })[0].formula, '573000/10');
  const none = [['month'], [11, 27, '병원비', '', 573000, '', '여신티켓', '피부'], pay];
  assert.equal(dayEntries(none, 11, 27, { withRows: true })[0].formula, '');
  const onJPayRow = [['month'], [11, 27, '병원비', '', 573000, '', '여신티켓', '피부'], [...pay, '', '1+1']];
  assert.equal(dayEntries(onJPayRow, 11, 27, { withRows: true })[0].formula, '');
});

test('dayEntries: 금액 0원·음수(돌려받은 돈) 거래도 목록에 남는다', () => {
  const mk = a => [['month'], [11, 8, '교통비', '', a, '', '코레일', '기차·항공'], [11, 8, '', '삼성카드', '', a, '코레일']];
  const [z] = dayEntries(mk(0), 11, 8);
  assert.deepEqual([z.merchant, z.amount, z.counted], ['코레일', 0, true]);
  const [n] = dayEntries(mk(-9000), 11, 8);
  assert.equal(n.amount, -9000);
  assert.equal(monthSpend(mk(-9000), 11).total, -9000);
});
