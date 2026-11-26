// 소분류: 카테고리마다 정해진 목록에서만 고른다. 시트 1.Transaction H열에 저장.
import { headerRow } from './sheet.js';

export const SUBCATS = {
  식비: ['식사', '커피', '간식', '술', '장보기', '대접'],
  생활비: ['장보기', '살림', '구독', '외식'],
  쇼핑: ['옷·신발', '생활용품', '화장품', '가전·디지털'],
  여가비: ['여행', '운동', '미용', '문화·취미'],
  병원비: ['피부', '카이로·통증', '한의원', '약국', '치과', '진료·검사'],
  교통비: ['기차·항공', '대중교통', '자동차', '택시'],
  주거비: ['관리비·공과금', '수리', '살림'],
  교육: ['강의', '책'],
  경조사비: ['선물', '축의·조의'],
  '기타 지출': ['해외여행', '이사', '기타'],
};
export const NO_SUB = '소분류 없음';

// 사본 시트의 옛 이름 '데이트 통장'은 생활비와 같다.
export const subsOf = cat => SUBCATS[cat === '데이트 통장' ? '생활비' : cat] || [];
export const fixSub = (cat, sub) => { const s = String(sub ?? '').trim(); return subsOf(cat).includes(s) ? s : ''; };

export const subcatLine = () => '- subcategory: 카테고리별 소분류 중 하나. 맞는 게 없거나 소분류가 없는 카테고리면 빈 문자열. '
  + Object.entries(SUBCATS).map(([c, l]) => `${c}(${l.join(', ')})`).join(' / ');

const num = v => (typeof v === 'number' ? v : Number(String(v ?? '').replace(/[^\d.-]/g, '')) || 0);

// 옛 시트 이름 '데이트 통장'은 '생활비'와 같은 카테고리로 본다.
export const canon = c => (c === '데이트 통장' ? '생활비' : c);

// 그 달·카테고리의 행을 소분류별로 합산(차변 E − 대변 F). 행마다 원본 줄 번호를 남겨 상세에 쓴다.
export function subSpend(rows, month, cat, maxDay = Infinity) {
  const out = new Map();
  const h = Math.max(0, headerRow(rows));
  rows.forEach((r, i) => {
    if (i < h || !r || num(r[0]) !== month || num(r[1]) > maxDay) return;
    const amt = canon(String(r[2] ?? '').trim()) === canon(cat) ? num(r[4]) : canon(String(r[3] ?? '').trim()) === canon(cat) ? -num(r[5]) : 0;
    if (!amt) return;
    const sub = fixSub(cat, r[7]) || NO_SUB;
    const e = out.get(sub) || { sub, amount: 0, rows: [] };
    const memo = String(r[6] ?? '').trim(), prev = e.rows.at(-1);
    e.amount += amt;
    // 품목 할인 줄(메모 '… 할인')은 바로 앞 품목에 합쳐 순액으로 보여 준다.
    if (amt < 0 && prev && memo === prev.memo + ' 할인' && prev.day === num(r[1])) { prev.amount += amt; prev.rowNums.push(i + 1); }
    else e.rows.push({ row: i + 1, day: num(r[1]), memo, amount: amt, rowNums: [i + 1] });
    out.set(sub, e);
  });
  return [...out.values()].filter(x => x.amount !== 0)
    .sort((a, b) => (a.sub === NO_SUB) - (b.sub === NO_SUB) || b.amount - a.amount);
}
