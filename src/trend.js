// 손익 탭 일자별 누적 그래프 계산 (순수 함수)

export function vsLastMonth(curCum, prevCum, day) {
  if (!prevCum || !prevCum.length) return null;
  const cur = curCum[Math.min(day, curCum.length) - 1] ?? 0;
  const prev = prevCum[Math.min(day, prevCum.length) - 1];
  return cur - prev;
}

const r1 = n => Math.round(n * 10) / 10;

export function trendPaths(curCum, prevCum, limit, day, days, w, h) {
  const cur = curCum.slice(0, day);
  const prev = prevCum || [];
  const max = Math.max(limit, ...cur, ...prev) * 1.05 || 1;
  const px = i => r1(days > 1 ? (i / (days - 1)) * w : 0);
  const py = v => r1(h - (v / max) * h);
  const line = a => a.map((v, i) => `${px(i)},${py(v)}`).join(' ');
  const last = cur.length ? cur.length - 1 : 0;
  return {
    cur: line(cur),
    prev: line(prev),
    limitY: py(limit),
    x: px(last),
    y: py(cur[last] ?? 0),
  };
}
