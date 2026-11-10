// fetch에 시간 제한과 재시도를 건다. 브라우저·Node 모두 같은 파일(fetch·sleep 주입).
// 429(분당 한도)와 네트워크 끊김·무응답은 waits 간격으로 다시 보낸다. 한도는 1분 단위로 풀리니 사다리가 1분을 넘긴다.
// 끊김·무응답은 요청이 실행됐는지 모르므로 POST는 다시 보내지 않는다(429는 거절된 것이라 POST도 다시).
export const WAITS = [3000, 10000, 30000, 60000];
const realSleep = ms => new Promise(r => setTimeout(r, ms));

export async function fetchRetry(fetchFn, url, init = {}, { waits = WAITS, sleep = realSleep, timeoutMs = 60000, label = '', onRetry } = {}) {
  const queue = [...waits], of = queue.length, post = init.method === 'POST';
  let used = 0;
  for (;;) {
    const ctl = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; ctl.abort(); }, timeoutMs);
    let res;
    try {
      res = await fetchFn(url, { ...init, signal: ctl.signal });
    } catch (e) {
      clearTimeout(timer);
      if (!post && queue.length) {
        const ms = queue.shift();
        used++; onRetry?.({ n: used, of, ms, reason: timedOut ? 'timeout' : 'network' });
        await sleep(ms); continue;
      }
      const why = timedOut ? '응답이 없어요 (시간 초과)' : e.message;
      throw new Error(`${label ? label + ' 실패: ' : ''}${why}${used ? ` (재시도 ${used}회 후)` : ''}`);
    }
    clearTimeout(timer);
    if (res.status === 429 && queue.length) {
      const ms = queue.shift();
      used++; onRetry?.({ n: used, of, ms, reason: '429' });
      await sleep(ms); continue;
    }
    return res;
  }
}
