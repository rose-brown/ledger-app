import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CATS, DEFAULT_PAYS, balance, toRows, check } from '../src/ledger.js';
import { smsDraft } from '../src/sms.js';

const CTX = { pays: DEFAULT_PAYS, today: '2026-11-21' };
const ONNURI = '[Web발신]\n[삼성카드] 13,000원 승인(온누리상품권 13,000원 사용)\n* 결제대금에 미포함';

test('온누리상품권 sms → 액면 13,000 / 할인 1,300 / 상품권 대변 11,700', () => {
  const r = smsDraft(ONNURI, CTX);
  assert.equal(r.ok, true);
  const d = r.draft;
  assert.equal(d.pay, '온누리상품권'); assert.equal(d.date, '2026-11-21');
  assert.equal(d.amount, 11700); assert.equal(d.coupon, 0);
  assert.deepEqual(d.items.map(x => [x.amt, x.disc, x.cat, x.unsure]), [[13000, 1300, '', true]]);
  assert.equal(balance(d).diff, 0);
  d.items[0].cat = '식비';
  assert.deepEqual(check(d, [...DEFAULT_PAYS, '온누리상품권']), []);
  assert.deepEqual(toRows(d).map(r => [r[2], r[3], r[4], r[5]]),
    [['식비', '', 13000, ''], ['', '식비', '', 1300], ['', '온누리상품권', '', 11700]]);
});

test('일반 카드 승인 sms → 그 카드로 한 줄, 날짜는 오늘', () => {
  const r = smsDraft('[삼성카드] 4,500원 승인', CTX);
  assert.equal(r.ok, true);
  assert.equal(r.draft.pay, '삼성카드'); assert.equal(r.draft.amount, 4500);
  assert.deepEqual(r.draft.items.map(x => [x.amt, x.disc]), [[4500, 0]]);
});

test('문자가 아니면 거절', () => {
  assert.equal(smsDraft('안녕하세요', CTX).ok, false);
  assert.equal(smsDraft('{"items":[]}', CTX).ok, false);
});
