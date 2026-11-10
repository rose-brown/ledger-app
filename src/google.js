// 브라우저 전용: Google 로그인(Identity Services 토큰 모델) + Sheets API v4.
import { fetchRetry } from './retry.js';
const SCOPE = 'https://www.googleapis.com/auth/spreadsheets';
const API = 'https://sheets.googleapis.com/v4/spreadsheets';
const TOKEN_KEY = 'ledger.gtoken';

let client = null;
let waiting = null; // 지금 토큰을 기다리는 {resolve, reject}

export function initGoogle(clientId) {
  return new Promise((resolve, reject) => {
    const done = () => {
      client = google.accounts.oauth2.initTokenClient({
        client_id: clientId, scope: SCOPE,
        callback: r => {
          const w = waiting; waiting = null;
          if (!w) return;
          if (r.error) return w.reject(new Error(r.error_description || r.error));
          try { localStorage.setItem(TOKEN_KEY, JSON.stringify({ token: r.access_token, exp: Date.now() + r.expires_in * 1000 })); } catch {}
          w.resolve(r.access_token);
        },
        // 로그인 창을 닫거나 팝업이 막히면 여기로 온다.
        error_callback: e => { const w = waiting; waiting = null; if (w) w.reject(new Error(e?.type === 'popup_closed' ? '로그인 창이 닫혔어요' : 'Google 로그인 창을 열지 못했어요 (팝업 차단 확인)')); },
      });
      resolve();
    };
    if (window.google?.accounts?.oauth2) return done();
    const s = document.createElement('script');
    s.src = 'https://accounts.google.com/gsi/client';
    s.onload = done;
    s.onerror = () => reject(new Error('Google 로그인 스크립트를 불러오지 못했어요'));
    document.head.appendChild(s);
  });
}

function saved() {
  try {
    const t = JSON.parse(localStorage.getItem(TOKEN_KEY) || 'null');
    return t && t.exp > Date.now() + 60000 ? t.token : null;
  } catch { return null; }
}

// 저장된 토큰이 살아 있으면 그대로, 아니면 Google 창을 띄워 새로 받는다.
export function getToken(force = false) {
  const t = !force && saved();
  if (t) return Promise.resolve(t);
  return new Promise((resolve, reject) => {
    if (!client) return reject(new Error('Google 로그인이 준비되지 않았어요'));
    if (waiting) waiting.reject(new Error('다른 로그인 요청으로 바뀌었어요'));
    const timer = setTimeout(() => { waiting = null; reject(new Error('Google 로그인 응답이 없어요. 다시 시도해 주세요')); }, 120000);
    waiting = { resolve: v => { clearTimeout(timer); resolve(v); }, reject: e => { clearTimeout(timer); reject(e); } };
    client.requestAccessToken({ prompt: '' });
  });
}

export function signedIn() { return !!saved(); }

let notice = null;
// 재시도 중이라는 알림을 받을 곳(화면). 한 곳만 등록한다.
export function onRetryNotice(fn) { notice = fn; }

// 401은 토큰을 새로 받아 한 번 다시. 429·끊김·무응답의 재시도와 시간 제한은 fetchRetry가 한다.
async function call(url, init = {}, label = '시트 요청') {
  let force = false, reauthed = false;
  for (;;) {
    const token = await getToken(force); force = false;
    const res = await fetchRetry((u, i) => fetch(u, i), url,
      { ...init, headers: { ...(init.headers || {}), Authorization: `Bearer ${token}` } },
      { label, onRetry: e => notice?.(e) });
    if (res.status === 401 && !reauthed) { reauthed = true; force = true; continue; }
    const body = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(`${label} 실패: Sheets ${res.status}: ${body?.error?.message || ''}`);
    return body;
  }
}

const url = (id, a1, q) => `${API}/${encodeURIComponent(id)}/values/${encodeURIComponent(a1)}?${q}`;

// save.js가 쓰는 sheets 인터페이스
export const sheets = {
  async getValues(id, a1) {
    return (await call(url(id, a1, 'valueRenderOption=UNFORMATTED_VALUE'), {}, '시트 읽기')).values || [];
  },
  async getFormula(id, a1) {
    return ((await call(url(id, a1, 'valueRenderOption=FORMULA'), {}, '범위 확인')).values || [[]])[0][0] || '';
  },
  async setValues(id, a1, values) {
    await call(url(id, a1, 'valueInputOption=RAW'), {
      method: 'PUT', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ range: a1, majorDimension: 'ROWS', values }),
    }, '시트 쓰기');
  },
  async hasSheet(id, title) {
    const b = await call(`${API}/${encodeURIComponent(id)}?fields=sheets.properties.title`, {}, '시트 확인');
    return (b.sheets || []).some(s => s.properties.title === title);
  },
  async addSheet(id, title) {
    await call(`${API}/${encodeURIComponent(id)}:batchUpdate`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ requests: [{ addSheet: { properties: { title } } }] }),
    }, '시트 추가');
  },
};
