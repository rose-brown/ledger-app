import test from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_REAL, parseReal, realValues, dailyIncome, scheduleDates, useAmounts, inventory, realMonth } from '../src/real.js';

const debit = (m, d, cat, amt, memo = '', sub = '') => [m, d, cat, '', amt, '', memo, sub];
const pay = (m, d, how, amt, memo = '') => [m, d, '', how, '', amt, memo];
const both = (m, d, cat, amt, memo, how = '삼성카드', sub = '') => [debit(m, d, cat, amt, memo, sub), pay(m, d, how, amt, memo)];
const NOTARGET = { ...DEFAULT_REAL, target: 0 }; // 목표 저축 0이면 월급 전체 ÷ 31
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
  const r = realMonth({ rows: NOV(), cfg: NOTARGET, y: 2026, m: 11, todayStr: '2026-11-30' });
  assert.equal(r.days, 30); assert.equal(r.income, 141423);
  // 고정비 항목마다(월세·가스·보험 2건·통신·후원) 월 금액 ÷ 30, 소수는 버리고 나머지는 말일
  assert.equal(r.fixedPerDay, 33529); assert.equal(r.availablePerDay, 141423 - 33529);
  assert.equal(r.daily[28].fixed, 33529); assert.equal(r.daily[29].fixed, 33529 + 40);
});

test('realMonth: 피부과 원 거래를 빼고 1회 몫을 더함, 보컬 4회는 월·일마다', () => {
  const r = realMonth({ rows: NOV(), cfg: NOTARGET, y: 2026, m: 11, todayStr: '2026-11-30' });
  assert.equal(r.daily[26].spend, 57300);
  assert.equal(r.daily[26].net, 141423 - 33529 - 57300);
  assert.equal(r.daily[2].spend, 3000 + 60000);
  for (const d of [12, 19, 28]) assert.equal(r.daily[d - 1].spend, 60000);
  assert.equal(r.saved, 3077910);
  assert.deepEqual(r.daily[26].groups.find(g => g.cat === '병원비').lines, [{ label: '피부과 1/10회', amount: -57300, sub: '피부' }]);
});

test('realMonth: 시트 금액과 다르면 원 거래를 빼지 않는다', () => {
  const r = realMonth({ rows: NOV(570000), cfg: NOTARGET, y: 2026, m: 11, todayStr: '2026-11-30' });
  assert.equal(r.daily[26].spend, 570000 + 57300);
});

test('realMonth: 오늘 이후 날짜는 future, 저축에 안 넣는다', () => {
  const r = realMonth({ rows: NOV(), cfg: NOTARGET, y: 2026, m: 11, todayStr: '2026-11-10' });
  assert.deepEqual(r.daily[10], { day: 11, future: true });
  assert.equal(r.daily[9].future, undefined);
  const sum = r.daily.filter(x => !x.future).reduce((a, x) => a + x.net, 0);
  assert.equal(r.saved, sum + 141423 + 7);
});

test('realMonth: 사용일정이 틀리면 원 거래를 그날 그대로 두고 경고를 돌려준다', () => {
  const cfg = { ...DEFAULT_REAL, items: DEFAULT_REAL.items.map(x => (x.name === '피부과' ? { ...x, schedule: '11/27부터 14일 마다x' } : x)) };
  const r = realMonth({ rows: NOV(), cfg, y: 2026, m: 11, todayStr: '2026-11-30' });
  assert.equal(r.daily[26].spend, 573000);
  assert.deepEqual(r.warnings, ['피부과 사용일정을 확인해 주세요.']);
  assert.deepEqual(realMonth({ rows: NOV(), cfg: NOTARGET, y: 2026, m: 11, todayStr: '2026-11-30' }).warnings, []);
});

test('dailyIncome: 목표 저축을 뺀 월급 ÷ 31', () => {
  assert.equal(dailyIncome(4384120, 2000000), 76907);
  assert.equal(dailyIncome(4384120, 0), 141423);
});

test('parseReal/realValues: 목표 저축 3행, 비면 기본 200만, 0도 허용', () => {
  assert.equal(DEFAULT_REAL.target, 2000000);
  assert.deepEqual(realValues(DEFAULT_REAL)[2], ['목표 저축', 2000000]);
  const v = realValues(DEFAULT_REAL);
  v[2] = ['목표 저축', 0]; assert.equal(parseReal(v).target, 0);
  v[2] = []; assert.equal(parseReal(v).target, 2000000);
  v[2] = ['목표 저축', '글자']; assert.equal(parseReal(v).target, 2000000);
});

test('realMonth: 목표 저축 200만 — 하루 월급 몫 76,907, 시작 저축 포함', () => {
  const r = realMonth({ rows: NOV(), cfg: DEFAULT_REAL, y: 2026, m: 11, todayStr: '2026-11-30' });
  assert.equal(r.income, 76907); assert.equal(r.availablePerDay, 76907 - 33529);
  assert.equal(r.saved, 2000000 + 30 * 76907 - 1005910 - 300300 + 76907 + 3);
  assert.equal(r.daily[0].income, 76907);
});

test('realMonth: 분류별 묶음 — 수입, 고정비(큰 금액순, 월세 먼저), 그 아래 자주 쓰는 순', () => {
  const rows = [...NOV(), ...[1, 2, 3, 4, 5, 6, 7, 8, 9, 10].flatMap(d => both(11, d, '식비', 5000, '식사')),
    ...[1, 2, 3].flatMap(d => both(11, d, '쇼핑', 7000, '잡화'))];
  const cfg = { ...NOTARGET, items: NOTARGET.items.filter(x => x.name === '피부과') };
  const r = realMonth({ rows, cfg, y: 2026, m: 11, todayStr: '2026-11-30' });
  assert.deepEqual(r.daily[2].groups.map(g => g.cat), ['수입', '주거비', '보험료', '통신비', '기부금', '식비', '쇼핑']);
  assert.deepEqual(r.daily[26].groups.map(g => g.cat), ['수입', '주거비', '보험료', '통신비', '기부금', '병원비']);
  const g = Object.fromEntries(r.daily[16].groups.map(x => [x.cat, x]));
  assert.equal(g['주거비'].kind, 'fixed'); assert.equal(g['주거비'].total, -(26666 + 324));
  assert.deepEqual(g['주거비'].lines, [{ label: '월세', amount: -26666 }, { label: '가스', amount: -324 }]);
  assert.deepEqual(g['보험료'].lines.map(l => l.label), ['DB', '메리츠']);
  assert.ok(Object.values(g).every(x => x.lines.every(l => !l.label.includes('일할'))));
  assert.equal(g['수입'].total, 141423);
  assert.deepEqual(r.daily[2].groups.find(x => x.cat === '식비').lines.map(l => [l.label, l.amount]), [['김밥', -3000], ['식사', -5000]]);
  assert.equal(r.daily[29].groups.find(x => x.cat === '보험료').total, -3406); // 말일에 나머지 10원
  const net = r.daily[2]; assert.equal(net.net, net.groups.reduce((a, x) => a + x.total, 0));
});

test('realMonth: 선결제 사용 줄은 결제 때 카테고리 아래에 (보컬레슨은 10월 결제 → 기타 지출)', () => {
  const rows = [...NOV(), ...both(10, 31, '기타 지출', 240000, '보컬레슨 4회')];
  const r = realMonth({ rows, cfg: NOTARGET, y: 2026, m: 11, todayStr: '2026-11-30' });
  assert.deepEqual(r.daily[2].groups.find(x => x.cat === '기타 지출').lines, [{ label: '보컬레슨 1/4회', amount: -60000 }]);
});

test('realMonth: 다른 해의 달도 항목 일정은 기준 연도로 계산 (2027년 1월에 피부과 1/8, 1/22)', () => {
  const cfg = { ...NOTARGET, items: NOTARGET.items.filter(x => x.name === '피부과') };
  const jan = { rows: [['month']], cfg, y: 2027, m: 1, todayStr: '2027-01-31' };
  const r = realMonth({ ...jan, baseYear: 2026 });
  assert.equal(r.daily[7].spend, 57300); assert.equal(r.daily[21].spend, 57300);
  assert.equal(r.daily.reduce((a, x) => a + x.spend, 0), 57300 * 2);
  assert.equal(realMonth(jan).daily.reduce((a, x) => a + x.spend, 0), 0); // 기준 연도를 안 주면 보는 해 기준
});

test('realMonth: 고정비를 뺀 중간 합계(afterFixed)와 소분류(sub)', () => {
  const rows = [...NOV(), ...both(11, 4, '식비', 900, '자판기', '삼성카드', '간식')];
  const r = realMonth({ rows, cfg: NOTARGET, y: 2026, m: 11, todayStr: '2026-11-30' });
  assert.equal(r.daily[3].afterFixed, 141423 - 33529);
  assert.equal(r.daily[29].afterFixed, 141423 - (33529 + 40)); // 말일은 고정비 나머지 포함
  const l = r.daily[3].groups.find(g => g.cat === '식비').lines;
  assert.deepEqual(l, [{ label: '자판기', amount: -900, sub: '간식' }]);
  assert.equal(r.daily[2].groups.find(g => g.cat === '식비').lines[0].sub, undefined); // 소분류 없으면 키 없음
});
