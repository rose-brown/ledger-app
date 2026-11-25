import test from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_BUDGET, parseBudget, budgetValues, budgetMonth, catDaily, canon, variableCum, budgetAsOf, defaultDay } from '../src/budget.js';
import { CATS } from '../src/ledger.js';
import { subSpend } from '../src/subcat.js';

const line = (name, group, m, v) => {
  const months = Array(12).fill(0); months[m - 1] = v;
  return { name, group, months, total: v };
};
const stmt = rows => ({ expense: { rows } });

test('기본 예산은 15개 카테고리 모두 있고 생활비(옛 데이트 통장)는 350,000원', () => {
  assert.deepEqual(Object.keys(DEFAULT_BUDGET), CATS);
  assert.ok(!CATS.includes('데이트 통장'));
  assert.equal(DEFAULT_BUDGET['생활비'], 350000);
  assert.equal(DEFAULT_BUDGET['식비'], 184000);
});

test('예산 시트: 머리글은 건너뛰고, 모르는 카테고리·빈 금액은 무시하고 없는 카테고리는 0', () => {
  const b = parseBudget([['카테고리', '월 예산'], ['식비', 200000], ['쇼핑', ''], ['없는것', 5], ['교통비', '70,000']]);
  assert.equal(b['식비'], 200000);
  assert.equal(b['교통비'], 70000);
  assert.equal(b['쇼핑'], 0);
  assert.equal(b['없는것'], undefined);
  assert.deepEqual(Object.keys(b), CATS);
});

test('budgetValues는 머리글 + 카테고리 15줄', () => {
  const v = budgetValues(DEFAULT_BUDGET);
  assert.deepEqual(v[0], ['카테고리', '월 예산']);
  assert.equal(v.length, 16);
  assert.deepEqual(v[7], ['식비', 184000]);
});

test('카테고리별 쓴 돈·남은 돈, 초과한 것이 맨 앞, 고정·변동 나눔', () => {
  const st = stmt([
    line('주거비', '고정', 11, -100000),
    line('식비', '변동', 11, -150000),
    line('쇼핑', '변동', 11, -120000),
    line('여가비', '변동', 11, 0),
  ]);
  const r = budgetMonth(st, { ...DEFAULT_BUDGET, 식비: 184000, 쇼핑: 90000, 여가비: 157000, 주거비: 149000 }, 11);
  assert.deepEqual(r.variable.map(x => x.name), ['쇼핑', '식비', '여가비']);
  assert.equal(r.variable[0].left, -30000);
  assert.equal(r.fixed[0].left, 49000);
  assert.equal(r.spent, 370000);
});

test('예산 0원이고 쓴 돈도 0원인 카테고리는 숨기고, 예산 0원이어도 쓰면 보인다', () => {
  const st = stmt([line('생활비', '변동', 3, 0), line('교육', '변동', 3, -5000)]);
  const r = budgetMonth(st, { ...DEFAULT_BUDGET, 생활비: 0, 교육: 0 }, 3);
  assert.deepEqual(r.variable.map(x => x.name), ['교육']);
  assert.equal(r.variable[0].left, -5000);
});

test('총예산은 0이 아닌 예산 합, 남은 돈 = 총예산 − 쓴 돈', () => {
  const r = budgetMonth(stmt([line('식비', '변동', 1, -84000)]), DEFAULT_BUDGET, 1);
  const total = Object.values(DEFAULT_BUDGET).reduce((a, b) => a + b, 0);
  assert.equal(r.budget, total);
  assert.equal(r.left, total - 84000);
});

test('하루 권장액: 이번 달이면 남은 변동비 예산 ÷ 오늘 포함 남은 날, 아니면 null', () => {
  const st = stmt([line('식비', '변동', 11, -84000), line('주거비', '고정', 11, -149000)]);
  const b = { ...Object.fromEntries(CATS.map(c => [c, 0])), 식비: 184000, 주거비: 149000 };
  // 11월은 30일, 오늘 21일 → 남은 날 10일, 남은 변동비 100,000
  assert.equal(budgetMonth(st, b, 11, { day: 21, days: 30 }).daily, 10000);
  assert.equal(budgetMonth(st, b, 11).daily, null);
  // 변동비를 이미 넘었으면 0
  const over = stmt([line('식비', '변동', 11, -200000)]);
  assert.equal(budgetMonth(over, b, 11, { day: 21, days: 30 }).daily, 0);
});

test('환불로 쓴 돈이 음수가 되면 그대로 반영해 남은 돈이 늘어난다', () => {
  const r = budgetMonth(stmt([line('쇼핑', '변동', 5, 10000)]), DEFAULT_BUDGET, 5);
  assert.equal(r.variable.find(x => x.name === '쇼핑').spent, -10000);
});

test('catDaily: 일별로 합산, 대변은 빼고, 행 순서와 상관없다', () => {
  const rows = [
    [11, 15, '식비', '', 3000, '', 'a'],
    [11, 13, '식비', '', 1000, '', 'b'],
    [11, 13, '', '삼성카드', '', 1000, ''],
    [11, 15, '', '식비', '', 500, 'a 할인'],
    [10, 13, '식비', '', 9999, '', ''],
  ];
  const d = catDaily(rows, 11, 30).get('식비');
  assert.equal(d.length, 30);
  assert.equal(d[12], 1000);
  assert.equal(d[14], 2500);
  d.forEach((v, i) => { if (i !== 12 && i !== 14) assert.equal(v, 0, `day ${i + 1}`); });
  assert.equal(d.reduce((a, b) => a + b, 0), 3500);
});

test('catDaily: 문자열 금액(₩ 1,000)과 빈 행, 데이트 통장 별칭', () => {
  const rows = [[11, 2, '식비', '', ' ₩ 1,000 ', '', ''], [], null, [11, 3, '데이트 통장', '', 700, '', '']];
  const m = catDaily(rows, 11, 30);
  assert.equal(m.get('식비')[1], 1000);
  assert.equal(m.get('생활비')[2], 700);
  assert.ok(!m.has('데이트 통장'));
  assert.equal(canon('데이트 통장'), '생활비');
  assert.equal(canon('식비'), '식비');
});

test('catDaily: 말일보다 큰 일(예: 2월 30일)은 무시', () => {
  const m = catDaily([[2, 30, '식비', '', 500, '', ''], [2, 28, '식비', '', 100, '', '']], 2, 28);
  assert.equal(m.get('식비').reduce((a, b) => a + b, 0), 100);
});

test('catDaily: 일이 비었거나 정수가 아닌 행은 그 달 1일로 센다', () => {
  const m = catDaily([[1, '', '식비', '', 2500, '', ''], [1, 'x', '식비', '', 100, '', ''], [1, 5, '식비', '', 1000, '', '']], 1, 31);
  assert.equal(m.get('식비')[0], 2600);
  assert.equal(m.get('식비')[4], 1000);
});

test('catDaily 전체 합 = subSpend 합 (일이 빈 행 포함)', () => {
  const R = [['month'], [1, '', '식비', '', 2500, '', '', '장보기'], [1, 3, '식비', '', 4000, '', '', '커피'], [1, 4, '', '식비', '', 500, '쿠폰', '']];
  const a = catDaily(R, 1, 31).get('식비').reduce((x, y) => x + y, 0);
  const b = subSpend(R, 1, '식비', 31).reduce((x, y) => x + y.amount, 0);
  assert.equal(a, 6000);
  assert.equal(a, b);
  assert.equal(subSpend(R, 1, '식비', 1).reduce((x, y) => x + y.amount, 0), 2500); // 일이 빈 행은 1일부터 보임
});

const arr = (days, ...pairs) => { const a = Array(days).fill(0); for (let i = 0; i < pairs.length; i += 2) a[pairs[i] - 1] = pairs[i + 1]; return a; };
const B = o => ({ ...Object.fromEntries(CATS.map(c => [c, 0])), ...o });

test('budgetAsOf: 말일이면 budgetMonth와 같은 spent·left', () => {
  const st = stmt([line('식비', '변동', 11, -150000), line('통신비', '고정', 11, -30000)]);
  const budget = B({ 식비: 184000, 통신비: 37000 });
  const daily = new Map([['식비', arr(30, 3, 100000, 20, 50000)], ['통신비', arr(30, 5, 30000)]]);
  const r = budgetAsOf(st, budget, daily, 11, 30, 30), m = budgetMonth(st, budget, 11);
  assert.equal(r.spent, m.spent);
  assert.equal(r.left, m.left);
  assert.equal(r.daily, null);
});

// 실제 모양의 1.Transaction 행으로 말일 합계 = budgetMonth, 하루 권장액은 말일에만 null
const realRows = m => [['month', 'day'],
  [m, 5, '식비', '', 12900, '', '우유', '장보기'], [m, 5, '', '식비', '', 1000, '우유 할인', '장보기'],
  [m, 3, '식비', '', 6000, '', '계란', '장보기'], [m, '', '식비', '', 2500, '', '날짜 빠짐', ''],
  [m, 20, '', '식비', '', 4000, '환급', ''], [m, 10, '통신비', '', 30000, '', '요금', ''],
  [m, 7, '데이트 통장', '', 10000, '', '옛 이름', ''], [m, 8, '생활비', '', 5000, '', '새 이름', ''],
  [m, 5, '', '신용카드', '', 11900, '결제', ''], [m, 10, '', '신용카드', '', 30000, '결제', '']];
for (const [m, days] of [[11, 30], [1, 31], [2, 29]]) {
  test(`budgetAsOf: 실제 모양 행, ${m}월(${days}일) 말일 = budgetMonth`, () => {
    const rows = realRows(m), daily = catDaily(rows, m, days);
    const st = stmt([line('식비', '변동', m, -16400), line('통신비', '고정', m, -30000), line('생활비', '변동', m, -15000)]);
    const budget = B({ 식비: 184000, 통신비: 37000, 생활비: 350000 });
    const last = budgetAsOf(st, budget, daily, m, days, days), mm = budgetMonth(st, budget, m);
    assert.equal(last.spent, mm.spent);
    assert.equal(last.left, mm.left);
    assert.equal(last.daily, null);
    assert.equal(typeof budgetAsOf(st, budget, daily, m, days - 1, days).daily, 'number');
  });
}

test('budgetAsOf: 고정비는 예산 전액을 미리 차감', () => {
  const st = stmt([line('통신비', '고정', 11, 0), line('주거비', '고정', 11, -800000)]);
  const budget = B({ 통신비: 37000, 주거비: 149000 });
  const daily = new Map([['주거비', arr(30, 1, 800000)]]);
  const r = budgetAsOf(st, budget, daily, 11, 15, 30);
  assert.equal(r.spent, 37000 + 800000);
  assert.equal(r.fixed.find(x => x.name === '주거비').spent, 800000);
  assert.equal(r.fixed.find(x => x.name === '통신비').spent, 0);
});

test('budgetAsOf: 변동비만 날짜별로 줄고 하루 권장액', () => {
  const st = stmt([line('식비', '변동', 11, 0), line('여가비', '변동', 11, 0)]);
  const budget = B({ 식비: 184000, 여가비: 116000 });
  const daily = new Map([['식비', arr(30, 2, 100000)], ['여가비', arr(30, 10, 20000, 20, 99999)]]);
  const r = budgetAsOf(st, budget, daily, 11, 15, 30);
  assert.equal(r.variableBudget, 300000);
  assert.equal(r.variableSpent, 120000);
  assert.equal(r.variableLeft, 180000);
  assert.equal(r.daily, 12000);
});

test('budgetAsOf: 말일이면 daily가 null, 초과는 daily 0', () => {
  const st = stmt([line('식비', '변동', 11, 0)]);
  const budget = B({ 식비: 100000 });
  const daily = new Map([['식비', arr(30, 2, 150000)]]);
  assert.equal(budgetAsOf(st, budget, daily, 11, 30, 30).daily, null);
  const r = budgetAsOf(st, budget, daily, 11, 10, 30);
  assert.equal(r.daily, 0);
  assert.equal(r.variable[0].left, -50000);
});

test('budgetAsOf: 대변(환급·할인)이 쓴 돈을 줄인다', () => {
  const st = stmt([line('식비', '변동', 11, 0)]);
  const daily = new Map([['식비', arr(30, 2, 50000, 5, -10000)]]);
  assert.equal(budgetAsOf(st, B({ 식비: 100000 }), daily, 11, 5, 30).variableSpent, 40000);
  assert.equal(budgetAsOf(st, B({ 식비: 100000 }), daily, 11, 3, 30).variableSpent, 50000);
});

test('budgetAsOf: 데이트 통장 줄은 생활비 일별 값을 쓴다', () => {
  const st = stmt([line('데이트 통장', '변동', 11, 0)]);
  const daily = new Map([['생활비', arr(30, 4, 70000)]]);
  const r = budgetAsOf(st, B({ '데이트 통장': 100000 }), daily, 11, 10, 30);
  assert.equal(r.variableSpent, 70000);
});

test('variableCum: 변동비만 누적, 고정비 제외', () => {
  const st = stmt([line('식비', '변동', 11, 0), line('통신비', '고정', 11, 0), line('데이트 통장', '변동', 11, 0)]);
  const daily = new Map([['식비', arr(5, 1, 1000, 3, 2000)], ['통신비', arr(5, 1, 99999)], ['생활비', arr(5, 2, 500)]]);
  const c = variableCum(st, daily, 5);
  assert.equal(c.length, 5);
  assert.deepEqual(c, [1000, 1500, 3500, 3500, 3500]);
  const refund = variableCum(stmt([line('식비', '변동', 11, 0)]), new Map([['식비', arr(3, 1, 1000, 2, -400)]]), 3);
  assert.deepEqual(refund, [1000, 600, 600]);
});

test('defaultDay: 이번 달이면 오늘, 아니면 말일', () => {
  assert.equal(defaultDay(2026, 11, '2026-11-25', 30), 25);
  assert.equal(defaultDay(2026, 10, '2026-11-25', 31), 31);
  assert.equal(defaultDay(2027, 11, '2026-11-25', 30), 30);
  assert.equal(defaultDay(2026, 2, '2026-11-25', 28), 28);
  assert.equal(defaultDay(2026, 2, '2026-02-10', 28), 10);
});

test('budgetAsOf: 시트 줄이 아직 데이트 통장이어도 생활비 예산을 쓴다', () => {
  const st = stmt([line('데이트 통장', '변동', 11, 0)]);
  const r = budgetAsOf(st, { 생활비: 350000 }, new Map(), 11, 10, 30);
  assert.equal(r.variable[0].budget, 350000);
});
