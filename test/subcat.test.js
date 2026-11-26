import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SUBCATS, subsOf, fixSub, subSpend, subcatLine } from '../src/subcat.js';

test('subsOf: 식비 list incl. 대접, 통신비 empty, 데이트 통장 = 생활비', () => {
  assert.deepEqual(subsOf('식비'), ['식사', '커피', '간식', '술', '장보기', '대접']);
  assert.deepEqual(subsOf('통신비'), []);
  assert.deepEqual(subsOf('데이트 통장'), SUBCATS['생활비']);
});
test('fixSub: keeps valid, trims, drops other-category value', () => {
  assert.equal(fixSub('식비', ' 커피'), '커피');
  assert.equal(fixSub('식비', '피부'), '');
  assert.equal(fixSub('통신비', '기타'), '');
});
const ROWS = [['month'], [11, 1, '식비', '', 5000, '', '스벅', ' 커피'],
  [11, 1, '', '식비', '', 500, '스벅 할인', '커피'], [11, 2, '식비', '', 9000, '', '김밥', ''],
  [11, 2, '식비', '', 20000, '', '마트', '장보기'], [10, 3, '식비', '', 7000, '', '', '커피'],
  [11, 3, '', '식비', '', 300, '쿠폰 할인 배분', '']];
test('subSpend: debit minus discount, trimmed H, missing → 소분류 없음 last', () => {
  assert.deepEqual(subSpend(ROWS, 11, '식비').map(({ sub, amount }) => ({ sub, amount })), [
    { sub: '장보기', amount: 20000 }, { sub: '커피', amount: 4500 }, { sub: '소분류 없음', amount: 8700 }]);
});
test('subSpend: detail rows carry sheet row/day/memo; item discount folded into the item', () => {
  const c = subSpend(ROWS, 11, '식비').find(x => x.sub === '커피');
  assert.deepEqual(c.rows, [{ row: 2, day: 1, memo: '스벅', amount: 4500, rowNums: [2, 3] }]);
});
test('subSpend: maxDay 이후 행 제외', () => {
  const c = subSpend(ROWS, 11, '식비', 1);
  assert.deepEqual(c.map(({ sub, amount }) => ({ sub, amount })), [{ sub: '커피', amount: 4500 }]);
  assert.equal(subSpend(ROWS, 11, '식비', 2).reduce((a, x) => a + x.amount, 0), 33500);
  assert.deepEqual(subSpend(ROWS, 11, '식비'), subSpend(ROWS, 11, '식비', 31));
});
test('subSpend: 데이트 통장과 생활비는 같은 카테고리로 합산', () => {
  const R = [['month'], [10, 1, '데이트 통장', '', 1000, '', 'a', ''], [10, 2, '생활비', '', 2000, '', 'b', ''],
    [10, 3, '', '생활비', '', 300, 'c 할인', ''], [10, 4, '', '데이트 통장', '', 100, 'd', '']];
  const total = c => subSpend(R, 10, c).reduce((a, x) => a + x.amount, 0);
  assert.equal(total('생활비'), 2600);
  assert.equal(total('데이트 통장'), 2600);
});
test('subcatLine lists every category', () => assert.match(subcatLine(), /병원비\(피부, 카이로·통증/));
