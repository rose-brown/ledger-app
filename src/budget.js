// 예산: 가계부 파일의 '예산' 시트(A=카테고리, B=월 예산)와 손익 시트의 그 달 지출을 비교한다.
import { CATS } from './ledger.js';
import { headerRow } from './sheet.js';
import { canon } from './subcat.js';

export const BUDGET_SHEET = '예산';
export const BUDGET_RANGE = `'${BUDGET_SHEET}'!A1:B30`;

// 추천값: 참고자료 2022~2026(8월까지) Income Statement의 카테고리별 월 지출에서
// 가장 많은 달 2개·가장 적은 달 2개를 빼고 낸 평균 (천 원 단위 반올림).
// 생활비는 옛 '데이트 통장' 기록의 평균. 이월금·기타 지출은 기록이 없어 0원.
export const DEFAULT_BUDGET = {
  통신비: 37000, 보험료: 94000, 교통비: 60000, 주거비: 149000, 기부금: 45000, 세금과공과: 20000,
  식비: 184000, 경조사비: 73000, 여가비: 157000, 쇼핑: 90000, 생활비: 350000, 병원비: 82000,
  교육: 43000, 이월금: 0, '기타 지출': 0,
};

const num = v => (typeof v === 'number' ? v : Number(String(v ?? '').replace(/[^\d.-]/g, '')) || 0);

export function parseBudget(values) {
  const got = new Map(values.map(r => [String(r?.[0] ?? '').trim(), num(r?.[1])]));
  return Object.fromEntries(CATS.map(c => [c, Math.max(0, Math.round(got.get(c) || 0))]));
}

export const budgetValues = b => [['카테고리', '월 예산'], ...CATS.map(c => [c, b[c] || 0])];

// st: parseStatement 결과, month: 1~12, today: 이번 달이면 { day, days } (하루 권장액용)
export function budgetMonth(st, budget, month, today = null) {
  const items = st.expense.rows.map(r => {
    const b = budget[r.name] || 0, spent = -r.months[month - 1];
    return { name: r.name, fixed: r.group === '고정', budget: b, spent, left: b - spent };
  }).filter(x => x.budget || x.spent);
  const order = list => [...list.filter(x => x.left < 0).sort((a, b) => a.left - b.left), ...list.filter(x => x.left >= 0)];
  const sum = (list, k) => list.reduce((a, x) => a + x[k], 0);
  const variable = order(items.filter(x => !x.fixed)), fixed = order(items.filter(x => x.fixed));
  const budgetTotal = Object.values(budget).reduce((a, b) => a + b, 0), spent = sum(items, 'spent');
  const daily = today ? Math.max(0, sum(variable, 'left')) / (today.days - today.day + 1) : null;
  return { budget: budgetTotal, spent, left: budgetTotal - spent, daily, variable, fixed };
}

export { canon };

// rows: 1.Transaction 값. 카테고리 → 길이 days 배열(인덱스 = 일-1)의 그날 순지출(차변 - 대변)
export function catDaily(rows, month, days) {
  const out = new Map();
  const h = Math.max(0, headerRow(rows));
  rows.forEach((r, i) => {
    if (i < h || !r || num(r[0]) !== month) return;
    // 일이 비었거나 정수가 아닌 행은 Income Statement가 월 합계에 넣으므로 1일로 센다.
    // 정수인데 1..days 밖(예: 2월 30일)인 행은 버린다.
    let day = num(r[1]);
    if (!Number.isInteger(day) || day === 0) day = 1;
    if (day < 1 || day > days) return;
    for (const [col, amt] of [[2, num(r[4])], [3, -num(r[5])]]) {
      const cat = canon(String(r[col] ?? '').trim());
      if (!cat || !amt) continue;
      if (!out.has(cat)) out.set(cat, Array(days).fill(0));
      out.get(cat)[day - 1] += amt;
    }
  });
  return out;
}

const sumTo = (arr, day) => (arr || []).slice(0, day).reduce((a, x) => a + x, 0);

// 변동비(group !== '고정') 카테고리의 일별 순지출 누적 (길이 days)
export function variableCum(st, daily, days) {
  const out = Array(days).fill(0);
  for (const r of st.expense.rows) {
    if (r.group === '고정') continue;
    (daily.get(canon(r.name)) || []).forEach((v, i) => { if (i < days) out[i] += v; });
  }
  let run = 0;
  return out.map(v => (run += v));
}

// 선택한 날(day)까지의 예산 현황. 고정비는 말일 전엔 max(예산, 실제 지출)을 미리 차감한다.
export function budgetAsOf(st, budget, daily, month, day, days) {
  const items = st.expense.rows.map(r => {
    const b = budget[r.name] ?? budget[canon(r.name)] ?? 0, spent = sumTo(daily.get(canon(r.name)), day);
    return { name: r.name, fixed: r.group === '고정', budget: b, spent, left: b - spent };
  }).filter(x => x.budget || x.spent);
  const order = list => [...list.filter(x => x.left < 0).sort((a, b) => a.left - b.left), ...list.filter(x => x.left >= 0)];
  const sum = (list, k) => list.reduce((a, x) => a + x[k], 0);
  const variable = order(items.filter(x => !x.fixed)), fixed = order(items.filter(x => x.fixed));
  const charged = fixed.reduce((a, x) => a + (day === days ? x.spent : Math.max(x.budget, x.spent)), 0);
  const budgetTotal = Object.values(budget).reduce((a, b) => a + b, 0);
  const variableBudget = sum(variable, 'budget'), variableSpent = sum(variable, 'spent');
  const variableLeft = variableBudget - variableSpent, spent = variableSpent + charged;
  const perDay = day < days ? Math.max(0, variableLeft) / (days - day) : null;
  return { budget: budgetTotal, spent, left: budgetTotal - spent, variableBudget, variableSpent, variableLeft, daily: perDay, variable, fixed };
}

export function defaultDay(y, m, todayStr, days) {
  const [ty, tm, td] = String(todayStr).split('-').map(Number);
  return ty === y && tm === m ? td : days;
}
