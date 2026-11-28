// 달력2: 월급을 하루 수입으로 나눠 +, 실제 소비를 −로 빼 매일의 저축을 본다. (순수 계산)
import { CATS } from './ledger.js';
import { catDaily } from './budget.js';
import { dayEntries } from './sheet.js';

export const REAL_SHEET = '실소비';
export const REAL_RANGE = `'${REAL_SHEET}'!A1:F30`;
export const DIVISOR = 31; // 하루 수입은 항상 월급 ÷ 31

export const DEFAULT_REAL = {
  salary: 4384120,
  fixedCats: ['주거비', '보험료', '통신비', '기부금'],
  items: [
    { name: '피부과', month: 11, day: 27, amount: 573000, total: 10, schedule: '11/27부터 14일마다' },
    { name: '보컬레슨', month: 10, day: 31, amount: 240000, total: 4, schedule: '11/3,11/12,11/19,11/28' },
    { name: '12월 수영', month: 11, day: 18, amount: 60300, total: 13, schedule: '12/1부터 월수금' },
  ],
};

const num = v => (typeof v === 'number' ? v : Number(String(v ?? '').replace(/[^\d.-]/g, '')) || 0);
const pad = n => String(n).padStart(2, '0');

// 시트 모양: 1행 [월급, 금액] / 2행 [고정비 카테고리, a,b,c] / 4행 머리글 / 5행부터 항목. 빈 부분은 기본값.
export function parseReal(values = []) {
  const salary = num(values[0]?.[1]) > 0 ? Math.round(num(values[0][1])) : DEFAULT_REAL.salary;
  const cats = String(values[1]?.[1] ?? '').split(',').map(s => s.trim()).filter(Boolean);
  const items = values.slice(4).map(r => ({
    name: String(r?.[0] ?? '').trim(), month: num(r?.[1]), day: num(r?.[2]),
    amount: Math.round(num(r?.[3])), total: Math.round(num(r?.[4])), schedule: String(r?.[5] ?? '').trim(),
  })).filter(x => x.name && x.month >= 1 && x.month <= 12 && x.day >= 1 && x.amount > 0 && x.total > 0);
  return { salary, fixedCats: cats.length ? cats : [...DEFAULT_REAL.fixedCats], items: items.length ? items : DEFAULT_REAL.items.map(x => ({ ...x })) };
}

export const realValues = cfg => [
  ['월급', cfg.salary], ['고정비 카테고리', cfg.fixedCats.join(',')], [],
  ['항목', '결제월', '결제일', '금액', '총 횟수', '사용일정'],
  ...cfg.items.map(x => [x.name, x.month, x.day, x.amount, x.total, x.schedule]),
];

export const dailyIncome = salary => Math.floor(salary / DIVISOR);

export function useAmounts(amount, total) {
  const unit = Math.floor(amount / total), out = Array(total).fill(unit);
  out[total - 1] += amount - unit * total;
  return out;
}

const utc = (y, m, d) => new Date(Date.UTC(y, m - 1, d));
const iso = dt => `${dt.getUTCFullYear()}-${pad(dt.getUTCMonth() + 1)}-${pad(dt.getUTCDate())}`;
const validMD = (y, m, d) => { const dt = utc(y, m, d); return dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d; };

// 사용일정 글자 → 날짜(YYYY-MM-DD) 목록, 최대 total개. 모르는 형식·없는 날짜는 [].
export function scheduleDates(schedule, year, total) {
  const s = String(schedule ?? '').trim();
  let m;
  if ((m = s.match(/^(\d{1,2})\/(\d{1,2})\s*부터\s*(\d+)\s*일\s*마다$/))) {
    const [mo, d, step] = [+m[1], +m[2], +m[3]];
    if (!validMD(year, mo, d) || step < 1) return [];
    const out = [], start = utc(year, mo, d);
    for (let i = 0; i < total; i++) out.push(iso(new Date(start.getTime() + i * step * 864e5)));
    return out;
  }
  if ((m = s.match(/^(\d{1,2})\/(\d{1,2})\s*부터\s*([월화수목금토일]+)$/))) {
    const [mo, d] = [+m[1], +m[2]], days = [...m[3]].map(c => '일월화수목금토'.indexOf(c));
    if (!validMD(year, mo, d)) return [];
    const out = [], start = utc(year, mo, d);
    for (let i = 0; i < 1500 && out.length < total; i++) {
      const dt = new Date(start.getTime() + i * 864e5);
      if (days.includes(dt.getUTCDay())) out.push(iso(dt));
    }
    return out;
  }
  if (/^\d{1,2}\/\d{1,2}(\s*,\s*\d{1,2}\/\d{1,2})*$/.test(s)) {
    const out = s.split(',').map(x => x.trim().split('/').map(Number));
    if (!out.every(([mo, d]) => validMD(year, mo, d))) return [];
    return out.map(([mo, d]) => `${year}-${pad(mo)}-${pad(d)}`).sort().slice(0, total);
  }
  return [];
}

// 항목마다 {dates, amounts}. 일정을 못 읽거나 횟수가 안 맞으면 ok=false.
function plan(item, year) {
  const dates = scheduleDates(item.schedule, year, item.total);
  const ok = dates.length === item.total;
  return { dates: ok ? dates : [], amounts: useAmounts(item.amount, item.total), ok };
}

export function inventory(cfg, todayStr, year = +String(todayStr).slice(0, 4)) {
  const items = [], warnings = [];
  for (const it of cfg.items) {
    if (`${year}-${pad(it.month)}-${pad(it.day)}` > todayStr) continue; // 아직 결제 전
    const p = plan(it, year);
    if (!p.ok) warnings.push(`${it.name} 사용일정을 확인해 주세요.`);
    const usedIdx = p.dates.map((d, i) => (d <= todayStr ? i : -1)).filter(i => i >= 0);
    const used = usedIdx.reduce((a, i) => a + p.amounts[i], 0);
    items.push({ name: it.name, paid: it.amount, used, left: it.amount - used, usesLeft: it.total - usedIdx.length, lastDate: p.dates.at(-1) ?? null });
  }
  return { total: items.reduce((a, x) => a + x.left, 0), warnings, items };
}

const hasPaidRow = (rows, it) => rows.some(r => r && num(r[0]) === it.month && num(r[1]) === it.day && CATS.includes(r[2]) && num(r[4]) === it.amount);
const sumArr = a => (a || []).reduce((x, y) => x + y, 0);

export function realMonth({ rows, cfg, y, m, todayStr }) {
  const days = new Date(y, m, 0).getDate(), income = dailyIncome(cfg.salary);
  const cd = catDaily(rows, m, days), fixed = new Set(cfg.fixedCats);
  const skip = c => fixed.has(c) || c === '이월금';
  const fixedTotal = cfg.fixedCats.reduce((a, c) => a + sumArr(cd.get(c)), 0);
  const fixedPerDay = Math.floor(fixedTotal / days), lastExtra = fixedTotal - fixedPerDay * days;
  const spend = Array(days).fill(0);
  for (const c of CATS) if (!skip(c)) (cd.get(c) || []).forEach((v, i) => { spend[i] += v; });

  const useLines = Array.from({ length: days }, () => []);
  const originals = [], warnings = [];
  for (const it of cfg.items) {
    const p = plan(it, y);
    if (!p.ok) warnings.push(`${it.name} 사용일정을 확인해 주세요.`); // 일정을 못 읽으면 원 거래를 그날 그대로 둔다
    if (p.ok && it.month === m && hasPaidRow(rows, it)) { spend[it.day - 1] -= it.amount; originals.push(it); }
    p.dates.forEach((d, i) => {
      if (!d.startsWith(`${y}-${pad(m)}-`)) return;
      const day = +d.slice(8);
      spend[day - 1] += p.amounts[i];
      useLines[day - 1].push({ label: `${it.name} ${i + 1}/${it.total}회`, amount: -p.amounts[i], kind: 'use' });
    });
  }

  const daily = [];
  for (let d = 1; d <= days; d++) {
    if (`${y}-${pad(m)}-${pad(d)}` > todayStr) { daily.push({ day: d, future: true }); continue; }
    const fx = fixedPerDay + (d === days ? lastExtra : 0);
    const spendLines = dayEntries(rows, m, d)
      .filter(e => e.counted && !skip(e.cat.replace(/ 외 \d+$/, '')) && !originals.some(o => o.day === d && o.amount === e.amount))
      .map(e => ({ label: e.merchant || e.cat, amount: -e.amount, kind: 'spend' }));
    daily.push({
      day: d, income, fixed: fx, spend: spend[d - 1], net: income - fx - spend[d - 1],
      lines: [...spendLines, ...useLines[d - 1], { label: '고정비 몫', amount: -fx, kind: 'fixed' }],
    });
  }
  const saved = daily.reduce((a, x) => a + (x.future ? 0 : x.net), 0) + (DIVISOR - days) * income + (cfg.salary - DIVISOR * income);
  return { days, income, fixedPerDay, availablePerDay: income - fixedPerDay, saved, daily, warnings };
}
