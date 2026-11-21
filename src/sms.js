// 카드 승인 문자 → 영수증 초안. 가맹점·카테고리는 문자에 없으니 확인 화면에서 고른다.
import { mapPay } from './receipt.js';

export const ONNURI = '온누리상품권';
export const ONNURI_RATE = 0.1; // 충전할 때 받는 할인율: 9만원 내고 10만원 받음

const won = s => Number(String(s).replace(/,/g, ''));

export function smsDraft(text, ctx) {
  const s = String(text || '');
  const m = s.match(/\[([^\]]*카드[^\]]*)\]\s*([\d,]+)원\s*승인/);
  if (!m) return { ok: false, error: 'NOT_SMS' };
  const total = won(m[2]);
  const gift = s.match(/온누리상품권\s*([\d,]+)원\s*사용/);
  let pay, face = total, disc = 0, unsure = false;
  if (gift) {
    face = won(gift[1]); pay = ONNURI; disc = Math.round(face * ONNURI_RATE);
  } else ({ pay, unsure } = mapPay(m[1], ctx.pays));
  if (!(face > 0)) return { ok: false, error: 'NOT_SMS' };
  return { ok: true, draft: {
    merchant: '가맹점', date: ctx.today, pay, coupon: 0, amount: face - disc, payUnsure: unsure,
    items: [{ name: gift ? '온누리상품권 결제' : '카드 승인', amt: face, disc, cat: '', unsure: true }],
  } };
}
