import test from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_REAL, parseReal, realValues, dailyIncome, scheduleDates, useAmounts, inventory, realMonth } from '../src/real.js';

const debit = (m, d, cat, amt, memo = '', sub = '') => [m, d, cat, '', amt, '', memo, sub];
const pay = (m, d, how, amt, memo = '') => [m, d, '', how, '', amt, memo];
const both = (m, d, cat, amt, memo, how = '삼성카드', sub = '') => [debit(m, d, cat, amt, memo, sub), pay(m, d, how, amt, memo)];
const NOV = (skinAmt = 573000) => [['month'],
  ...both(11, 5, '기부금', 30000, '후원'), ...both(11, 17, '주거비', 800000, '월세', '현금'),
  ...both(11, 25, '주거비', 9730, '가스'), ...both(11, 23, '보험료', 51880, 'DB'), ...both(11, 25, '보험료', 50010, '메리츠'),
  ...both(11, 19, '통신비', 64290, 'KT'), ...both(11, 3, '식비', 3000, '김밥'),
  ...both(11, 27, '병원비', skinAmt, '여신티켓', '삼성카드', '피부')];

test('dailyIncome: 월급 ÷ 31 소수 버림', () => assert.equal(dailyIncome(4384120), 141423));

test('useAmounts: 합이 금액과 같고 나머지는 마지막 회', () => {
  assert.deepEqual(useAmounts(573000, 10), Array(10).fill(57300));
  const u = useAmounts(60300, 13);
  assert.deepEqual(u.slice(0, 12), Array(12).fill(4638));
  assert.equal(u[12], 4644);
  assert.equal(u.reduce((a, b) => a + b, 0), 60300);
});

test('scheduleDates: 간격·요일·날짜 목록', () => {
  const a = scheduleDates('11/27부터 14일마다', 2026, 10);
  assert.equal(a.length, 10); assert.equal(a[0], '2026-11-27'); assert.equal(a[9], '2027-04-02');
  assert.deepEqual(scheduleDates('12/1부터 월수금', 2026, 13),
    ['02', '04', '07', '09', '11', '14', '16', '18', '21', '23', '25', '28', '30'].map(d => `2026-12-${d}`));
  assert.deepEqual(scheduleDates('11/3,11/12, 11/19,11/28', 2026, 4), ['2026-11-03', '2026-11-12', '2026-11-19', '2026-11-28']);
  assert.deepEqual(scheduleDates('매주 화요일쯤', 2026, 4), []);
  assert.deepEqual(scheduleDates('13/40', 2026, 1), []);
});

test('inventory: 11/28 재고 합계 576,000', () => {
  const inv = inventory(DEFAULT_REAL, '2026-11-28');
  const by = Object.fromEntries(inv.items.map(x => [x.name, x]));
  assert.equal(inv.total, 576000);
  assert.deepEqual([by['피부과'].left, by['피부과'].usesLeft, by['피부과'].lastDate], [515700, 9, '2027-04-02']);
  assert.deepEqual([by['보컬레슨'].left, by['보컬레슨'].usesLeft], [0, 0]);
  assert.deepEqual([by['12월 수영'].left, by['12월 수영'].usesLeft], [60300, 13]);
  assert.deepEqual(inv.warnings, []);
});

test('inventory: 일정이 틀린 항목은 사용 0 + 경고, 결제일 이전은 제외', () => {
  const cfg = { ...DEFAULT_REAL, items: [
    { name: '이상한', month: 11, day: 1, amount: 1000, total: 4, schedule: '언젠가' },
    { name: '횟수안맞음', month: 11, day: 1, amount: 1000, total: 4, schedule: '11/3,11/4' },
    { name: '미래결제', month: 12, day: 5, amount: 9000, total: 3, schedule: '12/6,12/7,12/8' }] };
  const inv = inventory(cfg, '2026-11-28');
  assert.deepEqual(inv.items.map(x => x.name), ['이상한', '횟수안맞음']);
  assert.equal(inv.items[0].left, 1000);
  assert.equal(inv.warnings.length, 2);
  assert.match(inv.warnings[0], /이상한 사용일정을 확인해 주세요\./);
});

test('parseReal/realValues: 왕복, 빈 시트는 기본값', () => {
  assert.deepEqual(parseReal([]), DEFAULT_REAL);
  assert.deepEqual(parseReal(realValues(DEFAULT_REAL)), DEFAULT_REAL);
  const v = realValues(DEFAULT_REAL); v[0][1] = ' ₩ 5,000,000 ';
  assert.equal(parseReal(v).salary, 5000000);
  v[0][1] = '글자'; assert.equal(parseReal(v).salary, 4384120);
});

test('realMonth: 고정비 하루 몫과 쓸 수 있는 돈', () => {
  const r = realMonth({ rows: NOV(), cfg: DEFAULT_REAL, y: 2026, m: 11, todayStr: '2026-11-30' });
  assert.equal(r.days, 30); assert.equal(r.income, 141423);
  assert.equal(r.fixedPerDay, 33530); assert.equal(r.availablePerDay, 107893);
  assert.equal(r.daily[28].fixed, 33530); assert.equal(r.daily[29].fixed, 33540);
});

test('realMonth: 피부과 원 거래를 빼고 1회 몫을 더함, 보컬 4회는 월·일마다', () => {
  const r = realMonth({ rows: NOV(), cfg: DEFAULT_REAL, y: 2026, m: 11, todayStr: '2026-11-30' });
  assert.equal(r.daily[26].spend, 57300);
  assert.equal(r.daily[26].net, 141423 - 33530 - 57300);
  assert.equal(r.daily[2].spend, 3000 + 60000);
  for (const d of [12, 19, 28]) assert.equal(r.daily[d - 1].spend, 60000);
  assert.equal(r.saved, 3077910);
  assert.deepEqual(r.daily[26].lines.map(l => [l.kind, l.amount]).filter(x => x[0] !== 'fixed'), [['use', -57300]]);
});

test('realMonth: 시트 금액과 다르면 원 거래를 빼지 않는다', () => {
  const r = realMonth({ rows: NOV(570000), cfg: DEFAULT_REAL, y: 2026, m: 11, todayStr: '2026-11-30' });
  assert.equal(r.daily[26].spend, 570000 + 57300);
});

test('realMonth: 오늘 이후 날짜는 future, 저축에 안 넣는다', () => {
  const r = realMonth({ rows: NOV(), cfg: DEFAULT_REAL, y: 2026, m: 11, todayStr: '2026-11-10' });
  assert.deepEqual(r.daily[10], { day: 11, future: true });
  assert.equal(r.daily[9].future, undefined);
  const sum = r.daily.filter(x => !x.future).reduce((a, x) => a + x.net, 0);
  assert.equal(r.saved, sum + 141423 + 7);
});

test('realMonth: 고정비 카테고리는 지출 줄에서 빠지고 고정비 줄 하나로', () => {
  const r = realMonth({ rows: NOV(), cfg: DEFAULT_REAL, y: 2026, m: 11, todayStr: '2026-11-30' });
  const l17 = r.daily[16].lines;
  assert.deepEqual(l17.map(l => l.kind), ['fixed']);
  assert.equal(r.daily[16].spend, 0);
});

test('realMonth: 사용일정이 틀리면 원 거래를 그날 그대로 두고 경고를 돌려준다', () => {
  const cfg = { ...DEFAULT_REAL, items: DEFAULT_REAL.items.map(x => (x.name === '피부과' ? { ...x, schedule: '11/27부터 14일 마다x' } : x)) };
  const r = realMonth({ rows: NOV(), cfg, y: 2026, m: 11, todayStr: '2026-11-30' });
  assert.equal(r.daily[26].spend, 573000);
  assert.deepEqual(r.warnings, ['피부과 사용일정을 확인해 주세요.']);
  assert.deepEqual(realMonth({ rows: NOV(), cfg: DEFAULT_REAL, y: 2026, m: 11, todayStr: '2026-11-30' }).warnings, []);
});
