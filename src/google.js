// 브라우저 전용: Google 로그인(Identity Services 토큰 모델) + Sheets API v4 + Drive API v3 + 파일 선택 창(Picker).
// 권한은 drive.file 하나: 앱이 만든 파일과 사용자가 파일 선택 창에서 고른 파일만 열 수 있다(계정의 다른 시트는 못 봄).
import { fetchRetry } from './retry.js';
const SCOPE = 'https://www.googleapis.com/auth/drive.file';
const API = 'https://sheets.googleapis.com/v4/spreadsheets';
const TOKEN_KEY = 'ledger.gtoken';

let client = null;
let waiting = null; // 지금 토큰을 기다리는 {resolve, reject}
let needConsent = false; // 권한이 빠진 채 로그인했으면 다음엔 동의 화면을 강제로

export function initGoogle(clientId) {
  return new Promise((resolve, reject) => {
    const done = () => {
      client = google.accounts.oauth2.initTokenClient({
        client_id: clientId, scope: SCOPE,
        include_granted_scopes: false, // 예전에 받은 넓은 권한(spreadsheets)을 토큰에 섞지 않는다
        callback: r => {
          const w = waiting; waiting = null;
          if (!w) return;
          if (r.error) return w.reject(new Error(r.error_description || r.error));
          // 권한 체크를 풀면 토큰은 오지만 시트 요청이 404/403이 된다 → 저장하지 않고 다음엔 동의 화면을 다시 띄운다.
          if (!google.accounts.oauth2.hasGrantedAllScopes(r, SCOPE)) {
            needConsent = true;
            try { localStorage.removeItem(TOKEN_KEY); } catch {}
            return w.reject(new Error('"이 앱으로 연 Google Drive 파일" 권한이 필요해요. 다시 로그인해서 그 항목을 체크해 주세요.'));
          }
          needConsent = false;
          try { localStorage.setItem(TOKEN_KEY, JSON.stringify({ token: r.access_token, exp: Date.now() + r.expires_in * 1000, scope: SCOPE })); } catch {}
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
    // 권한이 바뀌기 전에 저장된 토큰은 버리고 다시 받는다.
    return t && t.scope === SCOPE && t.exp > Date.now() + 60000 ? t.token : null;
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
    client.requestAccessToken({ prompt: needConsent ? 'consent' : '' });
  });
}

export function signedIn() { return !!saved(); }

let pickerLoad = null;
function loadPicker() {
  return pickerLoad ||= new Promise((resolve, reject) => {
    const fail = () => { pickerLoad = null; reject(new Error('Google 파일 선택 창을 불러오지 못했어요')); };
    const go = () => window.gapi.load('picker', { callback: resolve, onerror: fail });
    if (window.gapi) return go();
    const s = document.createElement('script');
    s.src = 'https://apis.google.com/js/api.js';
    s.onload = go; s.onerror = fail;
    document.head.appendChild(s);
  });
}

// Google 파일 선택 창에서 시트 하나를 고른다. 고른 파일은 이 앱이 계속 열 수 있게 된다(drive.file).
// apiKey: Picker API를 켠 브라우저 API 키, appId: Cloud 프로젝트 번호. 취소하면 null.
export async function pickSheet({ apiKey, appId }) {
  const token = await getToken();
  await loadPicker();
  const P = google.picker;
  return new Promise(resolve => {
    new P.PickerBuilder()
      .addView(P.ViewId.SPREADSHEETS)
      .setOAuthToken(token).setDeveloperKey(apiKey).setAppId(appId)
      .setTitle('가계부 시트 고르기')
      .setCallback(d => {
        const a = d[P.Response.ACTION];
        if (a === P.Action.PICKED) {
          const doc = d[P.Response.DOCUMENTS][0];
          resolve({ id: doc[P.Document.ID], name: doc[P.Document.NAME] });
        } else if (a === P.Action.CANCEL) resolve(null);
      })
      .build().setVisible(true);
  });
}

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
    // drive.file 권한이라 파일 선택 창에서 고르지 않은 시트는 404(또는 403)가 난다.
    const hint = res.status === 404 || res.status === 403 ? ' — 이 시트를 열 권한이 없어요. 설정 → 연도별 시트에서 "파일 고르기"로 골라 주세요.' : '';
    if (!res.ok) throw new Error(`${label} 실패: Sheets ${res.status}: ${body?.error?.message || ''}${hint}`);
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
  async getSheetId(id, title) {
    const b = await call(`${API}/${encodeURIComponent(id)}?fields=sheets.properties(sheetId,title)`, {}, '시트 정보 확인');
    const s = (b.sheets || []).find(x => x.properties.title === title);
    return s ? s.properties.sheetId : null;
  },
  async deleteRows(id, title, startRow, endRow) {
    const sheetId = await this.getSheetId(id, title);
    if (sheetId == null) throw new Error(`${title} 시트를 찾을 수 없어요`);
    await call(`${API}/${encodeURIComponent(id)}:batchUpdate`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        requests: [{
          deleteDimension: {
            range: {
              sheetId,
              dimension: 'ROWS',
              startIndex: startRow - 1,
              endIndex: endRow,
            },
          },
        }],
      }),
    }, '행 삭제');
  },
};

// Google Drive에 영수증 사진 업로드 (날짜_가맹점_금액 규칙)
export async function uploadReceiptToDrive({ date, merchant, amount, dataUrl, folderName = '영수증 가계부' }) {
  const token = await getToken();
  const DRIVE_API = 'https://www.googleapis.com/drive/v3/files';
  const UPLOAD_API = 'https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart';

  // 1. 폴더 검색
  const q = `name = '${folderName}' and mimeType = 'application/vnd.google-apps.folder' and trashed = false`;
  const listRes = await fetch(`${DRIVE_API}?q=${encodeURIComponent(q)}&fields=files(id,name)`, {
    headers: { Authorization: `Bearer ${token}` }
  });
  const listData = await listRes.json().catch(() => ({}));
  let folderId = listData.files?.[0]?.id;

  // 없으면 폴더 생성
  if (!folderId) {
    const createRes = await fetch(DRIVE_API, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        name: folderName,
        mimeType: 'application/vnd.google-apps.folder'
      })
    });
    const folderData = await createRes.json().catch(() => ({}));
    folderId = folderData.id;
  }

  // 2. 파일명 규칙: YYYYMMDD_가맹점_금액.jpg (예: 20261114_까치네분식_13000원.jpg)
  const dStr = (date || '').replace(/-/g, '');
  const mStr = (merchant || '영수증').replace(/[/\\?%*:|"<>]/g, '_');
  const aStr = amount ? `${amount}원` : '';
  const fileName = `${dStr}_${mStr}${aStr ? '_' + aStr : ''}.jpg`;

  // 3. DataURL -> Blob
  const res = await fetch(dataUrl);
  const blob = await res.blob();

  // 4. Multipart upload
  const metadata = {
    name: fileName,
    parents: folderId ? [folderId] : []
  };

  const boundary = 'foo_bar_baz_' + Date.now();
  const delimiter = '\r\n--' + boundary + '\r\n';
  const closeDelimiter = '\r\n--' + boundary + '--';

  const reader = new FileReader();
  const base64Data = await new Promise((resolve) => {
    reader.onload = () => resolve(String(reader.result).split(',')[1]);
    reader.readAsDataURL(blob);
  });

  const multipartRequestBody =
    delimiter +
    'Content-Type: application/json; charset=UTF-8\r\n\r\n' +
    JSON.stringify(metadata) +
    delimiter +
    'Content-Type: image/jpeg\r\n' +
    'Content-Transfer-Encoding: base64\r\n\r\n' +
    base64Data +
    closeDelimiter;

  const uploadRes = await fetch(UPLOAD_API, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': `multipart/related; boundary=${boundary}`
    },
    body: multipartRequestBody
  });

  if (!uploadRes.ok) {
    const err = await uploadRes.json().catch(() => ({}));
    throw new Error(`Drive 업로드 실패: ${err.error?.message || uploadRes.statusText}`);
  }

  const uploadedFile = await uploadRes.json();
  return { ok: true, fileName, fileId: uploadedFile.id };
}

// Google Drive에 저장된 파일 이름 수정
export async function renameDriveFile(fileId, newName) {
  if (!fileId || !newName) return;
  const token = await getToken();
  const DRIVE_API = `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}`;
  const res = await fetch(DRIVE_API, {
    method: 'PATCH',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({ name: newName })
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    console.warn('Drive 파일 이름 변경 실패:', err.error?.message || res.statusText);
  }
}
