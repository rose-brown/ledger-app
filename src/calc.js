// 금액 계산식: + − * / 와 괄호만 허용하는 작은 파서 (eval 쓰지 않음).
const FAIL = { ok: false };

export function evalAmount(text) {
  const src = String(text ?? '').replace(/원\s*$/, '').replace(/−/g, '-').replace(/×/g, '*').replace(/÷/g, '/').replace(/[\s,]/g, '');
  if (!src) return FAIL;
  const tokens = src.match(/\d+(?:\.\d+)?|\.\d+|[-+*/()]|./g);
  let i = 0, bad = false;
  const peek = () => tokens[i];
  const expr = () => {
    let v = term();
    while (peek() === '+' || peek() === '-') v = tokens[i++] === '+' ? v + term() : v - term();
    return v;
  };
  const term = () => {
    let v = factor();
    while (peek() === '*' || peek() === '/') {
      const op = tokens[i++], r = factor();
      if (op === '/' && r === 0) bad = true;
      v = op === '*' ? v * r : v / r;
    }
    return v;
  };
  const factor = () => {
    const t = tokens[i++];
    if (t === '-') return -factor();
    if (t === '(') {
      const v = expr();
      if (tokens[i++] !== ')') bad = true;
      return v;
    }
    if (t !== undefined && /^(\d|\.\d)/.test(t)) return Number(t);
    bad = true;
    return 0;
  };
  const value = expr();
  if (bad || i !== tokens.length || !Number.isFinite(value)) return FAIL;
  return { ok: true, value: Math.round(value), plain: /^\d+(\.\d+)?$/.test(src) };
}

// J열에 새로 쓸 값. 비었거나 앱이 쓴 계산식(연산자가 있는 식)일 때만 바꾸고, 그 밖의 값(숫자·시트 수식·메모)은 그대로 둔다.
export function nextJ(oldJ, formula) {
  const old = oldJ ?? '';
  const mine = old === '' || (typeof old === 'string' && (() => { const r = evalAmount(old); return r.ok && !r.plain; })());
  return mine ? formula : old;
}
