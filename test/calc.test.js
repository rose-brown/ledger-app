import test from 'node:test';
import assert from 'node:assert/strict';
import { evalAmount } from '../src/calc.js';

test('evalAmount: 사칙연산과 괄호', () => {
  assert.deepEqual(evalAmount('573000/10'), { ok: true, value: 57300, plain: false });
  assert.equal(evalAmount('1,000+2,500*2').value, 6000);
  assert.equal(evalAmount('(100+50)/3').value, 50);
  assert.equal(evalAmount('10/3').value, 3);
  assert.equal(evalAmount('573,000÷10').value, 57300);
  assert.equal(evalAmount('3×4−2').value, 10);
  assert.equal(evalAmount('-5+10').value, 5);
});

test('evalAmount: 숫자 하나는 plain', () => {
  assert.deepEqual(evalAmount('12000'), { ok: true, value: 12000, plain: true });
  assert.deepEqual(evalAmount('12000원'), { ok: true, value: 12000, plain: true });
});

test('evalAmount: 잘못된 식은 ok:false', () => {
  for (const bad of ['1/0', '5+', '2*(3', 'abc', 'alert(1)', '', '  ', '1+*2'])
    assert.deepEqual(evalAmount(bad), { ok: false }, bad);
});
