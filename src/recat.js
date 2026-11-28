// 거래 줄의 계정 바꾸기: 쓸 칸 계산과 쓰기 직전 확인. 시트 읽기·쓰기는 app.js가 한다.
import { CATS } from './ledger.js';
import { canon, fixSub } from './subcat.js';
import { TX } from './save.js';

const num = v => (typeof v === 'number' ? v : Number(String(v ?? '').replace(/[^\d.-]/g, '')) || 0);
const txt = v => String(v ?? '').trim();
const snap = (r, row) => ({ row, month: num(r[0]), day: num(r[1]), memo: txt(r[6]), debit: num(r[4]), credit: num(r[5]) });

// rowNums(시트 줄 번호)의 차변 줄은 C, 대변 줄은 D를 newCat으로, H를 newSub(그 카테고리 목록에 없으면 빈칸)로 바꾸는 쓰기 목록.
// 카테고리가 그대로면 C·D는 쓰지 않고 소분류 H만 바꾼다.
export function planRecat(rows, rowNums, newCat, newSub = '') {
  if (!CATS.includes(newCat)) throw new Error(`계정 후보가 아니에요: ${newCat}`);
  const writes = [], expect = [], sub = fixSub(newCat, newSub);
  let old = null, oldRaw = null;
  for (const n of rowNums) {
    const r = rows[n - 1];
    if (!r) throw new Error(`${n}줄이 없어요`);
    const isDebit = txt(r[2]) !== '';
    const col = isDebit ? 'C' : 'D', cur = canon(txt(isDebit ? r[2] : r[3]));
    old ??= cur;
    oldRaw ??= txt(r[7]);
    if (cur !== old) throw new Error('같은 거래의 계정이 서로 달라요');
    if (canon(newCat) !== cur) writes.push({ a1: `${TX}!${col}${n}`, value: newCat });
    writes.push({ a1: `${TX}!H${n}`, value: sub });
    expect.push(snap(r, n));
  }
  if (canon(newCat) === old && sub === fixSub(old, oldRaw)) throw new Error('바꿀 내용이 없어요');
  return { writes, expect };
}

// 쓰기 직전에 다시 읽은 값이 화면에서 본 것과 같은지.
export const verifyRecat = (freshRows, expect) => expect.every(e => {
  const r = freshRows[e.row - 1];
  if (!r) return false;
  const s = snap(r, e.row);
  return s.month === e.month && s.day === e.day && s.memo === e.memo && s.debit === e.debit && s.credit === e.credit;
});
