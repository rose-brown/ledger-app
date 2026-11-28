import test from 'node:test';
import assert from 'node:assert/strict';
import { evalAmount, nextJ } from '../src/calc.js';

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

test('nextJ: J열의 다른 사람 데이터는 덮어쓰지 않는다', () => {
  assert.equal(nextJ('', '573000/10'), '573000/10');           // 빈 칸이면 새 식
  assert.equal(nextJ('1+2', ''), '');                           // 앱이 쓴 옛 식은 지울 수 있다
  assert.equal(nextJ('1+2', '3*4'), '3*4');
  assert.equal(nextJ(undefined, ''), '');
  assert.equal(nextJ(1430000, '10/2'), 1430000);                // 숫자는 사용자 데이터 → 보존
  assert.equal(nextJ(1430000, ''), 1430000);
  assert.equal(nextJ('=15000/2', ''), '=15000/2');              // 시트 수식(읽으면 글자 '=…')도 보존
  assert.equal(nextJ('메모', '1+1'), '메모');
});

test('evalAmount: 0원과 음수도 계산된다(돌려받은 돈)', () => {
  assert.deepEqual(evalAmount('51000-51000'), { ok: true, value: 0, plain: false });
  assert.deepEqual(evalAmount('0'), { ok: true, value: 0, plain: true });
  assert.equal(evalAmount('51000-60000').value, -9000);
  assert.equal(evalAmount('-51,000').value, -51000);
});
