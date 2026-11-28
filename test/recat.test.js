import { test } from 'node:test';
import assert from 'node:assert/strict';
import { planRecat, verifyRecat } from '../src/recat.js';
import { subSpend } from '../src/subcat.js';

const rows = () => [['month'], [11, 1, '식비', '', 5000, '', '스벅', '커피'],
  [11, 1, '', '식비', '', 500, '스벅 할인', '커피'], [11, 2, '식비', '', 9000, '', '김밥', '']];

test('planRecat: item + discount → C,H,D,H writes with new category', () => {
  const { writes, expect } = planRecat(rows(), [2, 3], '쇼핑');
  assert.deepEqual(writes, [
    { a1: "'1.Transaction'!C2", value: '쇼핑' }, { a1: "'1.Transaction'!H2", value: '' },
    { a1: "'1.Transaction'!D3", value: '쇼핑' }, { a1: "'1.Transaction'!H3", value: '' }]);
  assert.deepEqual(expect[0], { row: 2, month: 11, day: 1, memo: '스벅', debit: 5000, credit: 0 });
  assert.equal(expect.length, 2);
});
test('planRecat: item without discount → 2 writes', () => {
  assert.equal(planRecat(rows(), [4], '여가비').writes.length, 2);
});
test('planRecat: invalid or same category throws', () => {
  assert.throws(() => planRecat(rows(), [4], '미분류'));
  assert.throws(() => planRecat(rows(), [4], '잡비'));
  assert.throws(() => planRecat(rows(), [4], '식비'));
});
test('verifyRecat: true when unchanged, false when memo/amount shifted', () => {
  const { expect } = planRecat(rows(), [2, 3], '쇼핑');
  assert.equal(verifyRecat(rows(), expect), true);
  const f = rows(); f[1][6] = '다른';
  assert.equal(verifyRecat(f, expect), false);
  const g = rows(); g[2][5] = 400;
  assert.equal(verifyRecat(g, expect), false);
  assert.equal(verifyRecat([['month']], expect), false);
});
test('subSpend rows carry rowNums incl. folded discount', () => {
  const c = subSpend(rows(), 11, '식비').find(x => x.sub === '커피');
  assert.deepEqual(c.rows, [{ row: 2, day: 1, memo: '스벅', amount: 4500, rowNums: [2, 3] }]);
});

test('planRecat: 새 카테고리 + 소분류 → H에 소분류', () => {
  const { writes } = planRecat(rows(), [2, 3], '쇼핑', '화장품');
  assert.deepEqual(writes.map(w => w.value), ['쇼핑', '화장품', '쇼핑', '화장품']);
});
test('planRecat: 같은 카테고리에서 소분류만 바꾸면 C·D는 건드리지 않고 H만 쓴다', () => {
  const { writes } = planRecat(rows(), [2, 3], '식비', '간식');
  assert.deepEqual(writes, [{ a1: "'1.Transaction'!H2", value: '간식' }, { a1: "'1.Transaction'!H3", value: '간식' }]);
  // 소분류 없음으로 되돌리기(H 비움)도 같은 카테고리 안에서 가능
  assert.deepEqual(planRecat(rows(), [2, 3], '식비', '').writes.map(w => w.value), ['', '']);
});
test('planRecat: 같은 카테고리·같은 소분류(앞 공백 무시)면 바꿀 게 없어 throw', () => {
  assert.throws(() => planRecat(rows(), [2, 3], '식비', '커피'));
  const r = rows(); r[1][7] = ' 커피';
  assert.throws(() => planRecat(r, [2, 3], '식비', '커피'));
  assert.throws(() => planRecat(rows(), [4], '식비', '')); // 소분류 비어 있던 거래를 그대로
});
test('planRecat: 그 카테고리에 없는 소분류는 빈칸으로(목록 밖 값 금지)', () => {
  assert.deepEqual(planRecat(rows(), [4], '쇼핑', '식사').writes.map(w => w.value), ['쇼핑', '']);
  assert.throws(() => planRecat(rows(), [4], '식비', '술이아님')); // 식비+빈칸 → 이미 그대로
});
