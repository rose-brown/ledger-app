// 화면: 캘린더(첫 화면) · 손익 · 영수증 확인 · 설정. 캘린더·손익·설정은 하단 탭으로 오간다.
import { GOOGLE_CLIENT_ID } from './config.js';
import { CATS, DEFAULT_PAYS, balance, check } from './src/ledger.js';
import { normalize, chatPrompt, parseAnswer, receiptPrompt, receiptSchema } from './src/receipt.js';
import { rangeEnd, monthSpend, dayEntries, hasSame, dupFlags } from './src/sheet.js';
import { saveReceipt, saveMany, TX, IS_CELL } from './src/save.js';
import { tossPrompt, tossSchema, normalizeToss, tossDraft, payKey } from './src/toss.js';
import { recognize } from './src/claude.js';
import { recognize as geminiRecognize } from './src/gemini.js';
import { smsDraft } from './src/sms.js';
import { subsOf, fixSub, subSpend, canon, NO_SUB } from './src/subcat.js';
import { planRecat, verifyRecat } from './src/recat.js';
import { evalAmount, nextJ } from './src/calc.js';
import { REAL_SHEET, REAL_RANGE, DEFAULT_REAL, parseReal, realValues, inventory, realMonth } from './src/real.js';
import { initGoogle, getToken, signedIn, pickSheet, sheets, onRetryNotice, uploadReceiptToDrive, renameDriveFile } from './src/google.js';
import { IS_RANGE, parseStatement, visible } from './src/statement.js';
import { BUDGET_SHEET, BUDGET_RANGE, DEFAULT_BUDGET, parseBudget, budgetValues, budgetMonth, catDaily, variableCum, budgetAsOf, defaultDay } from './src/budget.js';
import { vsLastMonth, trendPaths } from './src/trend.js';

const $app = document.getElementById('app');
const $photo = document.getElementById('photo');

// ---------- 저장소 (이 기기 브라우저에만) ----------
const load = (k, d) => { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } };
const keep = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} };
let S = load('ledger.settings', { apiKey: '', years: {}, pays: DEFAULT_PAYS });
S.payMap ||= {}; // 토스 결제수단 표기 → 시트 계정 (한 번 고르면 기억)
S.geminiKey ||= ''; // 이 기능 이전에 저장된 설정에는 없다
const hasKey = () => !!(S.geminiKey || S.apiKey);
const txStore = {
  get: id => load('ledger.tx', {})[id],
  set: (id, rec) => { const m = load('ledger.tx', {}); m[id] = rec; keep('ledger.tx', m); },
  del: id => { const m = load('ledger.tx', {}); delete m[id]; keep('ledger.tx', m); },
  pending: () => Object.entries(load('ledger.tx', {})).find(([, r]) => r.status === 'pending' && r.draft),
};

// ---------- 공용 ----------
const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Seoul' }).format(new Date());
const fmt = n => Math.round(n).toLocaleString('ko-KR');
const spendLabel = n => (n > 0 ? '−' + fmt(n) : n < 0 ? '+' + fmt(-n) : '0'); // 지출은 −, 돌려받은(음수) 금액은 +
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const int = v => Math.max(0, Math.round(Number(String(v).replace(/[^\d.]/g, '')) || 0));
const sheetId = s => (/\/d\/([\w-]+)/.exec(s) || [])[1] || String(s).trim();
const ERR = {
  BAD_DATE: '날짜를 확인해 주세요.', NO_ITEMS: '품목을 하나 이상 넣어 주세요.',
  BAD_AMOUNT: '금액·할인을 확인해 주세요 (0원 품목, 할인이 금액보다 큰 품목).',
  BAD_CAT: '모든 품목의 카테고리를 골라 주세요.', BAD_SUB: '소분류가 카테고리와 맞지 않아요.', NO_PAY: '결제수단을 골라 주세요.',
  YEAR_FILE_MISSING: y => `${y}년 시트가 연결돼 있지 않아요. 설정에서 추가해 주세요.`,
  SHEET_RANGE_EXCEEDED: n => `Income Statement 수식 범위(${n}행)를 넘어요. 시트에서 범위를 늘린 뒤 다시 저장해 주세요.`,
  PENDING_CONFLICT: n => `이전에 저장하던 자리(${n}행)에 다른 행이 있어요. 시트를 확인해 주세요.`,
  IS_RANGE_UNKNOWN: '3. Income Statement의 E33 수식을 읽지 못했어요.',
};
const errText = (code, detail) => typeof ERR[code] === 'function' ? ERR[code](detail) : (ERR[code] || code);

const U = { screen: 'cal', y: 0, m: 0, d: 0, rows: {}, is: {}, budget: {}, sview: 'month', loading: false, error: '', draft: null, photoUrl: '', driveFileId: null, busy: '', note: '', editingTx: null, editModal: null, confirmModal: null, showItems: false, dayList: [] };
{ const t = today(); U.y = +t.slice(0, 4); U.m = +t.slice(5, 7); U.d = +t.slice(8, 10); }

const ready = () => GOOGLE_CLIENT_ID && Object.keys(S.years).length;

// ---------- 시트 읽기 ----------
const yearEnd = {}; // 연도 파일의 Income Statement 범위 끝: 거의 안 바뀌어서 기억한다
async function loadYear(y, force = false) {
  if (!S.years[y]) return null;
  if (U.rows[y] && !force) return U.rows[y];
  const id = S.years[y];
  const end = yearEnd[y] ||= rangeEnd(await sheets.getFormula(id, IS_CELL)) || 12074;
  U.rows[y] = await sheets.getValues(id, `${TX}!A1:J${end}`);
  return U.rows[y];
}

async function loadStmt(y, force = false) {
  if (!S.years[y]) return null;
  if (U.is[y] && !force) return U.is[y];
  const id = S.years[y];
  const [values, has] = await Promise.all([sheets.getValues(id, IS_RANGE), sheets.hasSheet(id, BUDGET_SHEET)]);
  // '예산' 시트가 없으면 추천값을 보여 주고, 예산 고치기에서 저장할 때 시트를 만든다.
  U.budget[y] = has ? { b: parseBudget(await sheets.getValues(id, BUDGET_RANGE)), saved: true } : { b: { ...DEFAULT_BUDGET }, saved: false };
  U.is[y] = parseStatement(values);
  return U.is[y];
}

async function saveBudget() {
  const y = U.y, id = S.years[y];
  const b = Object.fromEntries(CATS.map(c => [c, int(document.querySelector(`[data-bc="${c}"]`).value)]));
  U.saving = true; U.error = ''; render();
  try {
    await getToken();
    if (!(await sheets.hasSheet(id, BUDGET_SHEET))) await sheets.addSheet(id, BUDGET_SHEET);
    await sheets.setValues(id, `'${BUDGET_SHEET}'!A1:B${CATS.length + 1}`, budgetValues(b));
    U.budget[y] = { b, saved: true };
    U.saving = false; U.sview = 'month'; showStatement();
  } catch (e) {
    U.saving = false; U.error = `예산을 저장하지 못했어요: ${e.message}`; render();
  }
}

async function showStatement(force = false) {
  U.screen = 'stmt'; U.error = '';
  const skey = `${U.y}-${U.m}`; // 달이 바뀌면 선택일을 기본값(이번 달 오늘, 아니면 말일)으로, 같은 달이면 유지
  if (U.skey !== skey) { U.skey = skey; U.sday = defaultDay(U.y, U.m, today(), new Date(U.y, U.m, 0).getDate()); }
  if (!S.years[U.y] || !signedIn()) { render(); return; }
  U.loading = true; render();
  const py = U.m === 1 ? U.y - 1 : U.y; // 지난달 선(1월은 전년도 파일). 못 읽어도 화면은 계속
  try { await Promise.all([loadStmt(U.y, force), loadYear(U.y, force).catch(() => {}), py === U.y ? null : loadYear(py, force).catch(() => {})]); } catch (e) { U.error = e.message; }
  U.loading = false; render();
}

async function showCalendar(force = false) {
  U.screen = 'cal'; U.error = '';
  if (!S.years[U.y]) { render(); return; }
  if (!signedIn()) { render(); return; }
  U.loading = true; render();
  try { await loadYear(U.y, force); } catch (e) { U.error = e.message; }
  U.loading = false; render();
}

// 달력2: 2026년 11월 고정. 설정(월급·선결제)은 사본 시트 '실소비' 탭, 없으면 코드 기본값.
const REAL_YEAR = 2026; // '실소비' 탭(월급·시작 저축·선결제)은 이 연도 파일에 둔다. 다른 해·달도 같은 설정으로 본다.
async function loadReal(y, force = false) {
  if (U.real && !force) return U.real;
  const id = S.years[y];
  try {
    const has = await sheets.hasSheet(id, REAL_SHEET);
    U.real = { cfg: has ? parseReal(await sheets.getValues(id, REAL_RANGE)) : parseReal([]), saved: has };
  } catch (e) { U.real = { cfg: parseReal([]), saved: false }; }
  return U.real;
}

async function showCal2(force = false) {
  U.screen = 'cal2'; U.error = '';
  const t = today();
  if (!U.c2y) { U.c2y = +t.slice(0, 4); U.c2m = +t.slice(5, 7); }
  const key = `${U.c2y}-${U.c2m}`; // 달이 바뀌면 선택일을 기본값(이번 달 오늘, 아니면 말일)으로
  if (U.c2key !== key) { U.c2key = key; U.c2d = defaultDay(U.c2y, U.c2m, t, new Date(U.c2y, U.c2m, 0).getDate()); }
  if (!S.years[U.c2y] || !signedIn()) { render(); return; }
  U.loading = true; render();
  try { await Promise.all([loadYear(U.c2y, force), S.years[REAL_YEAR] ? loadReal(REAL_YEAR, force) : null]); } catch (e) { U.error = e.message; }
  U.loading = false; render();
}

// 달력2 설정(월급·시작 저축)을 시트 '실소비' 탭에 쓴다. 탭이 없으면 만든다.
async function persistReal(cfg) {
  const id = S.years[REAL_YEAR];
  if (!id) throw new Error(`${REAL_YEAR}년 시트가 연결돼 있지 않아요`);
  await getToken();
  if (await sheets.hasSheet(id, REAL_SHEET)) await sheets.setValues(id, `'${REAL_SHEET}'!A1:B3`, realValues(cfg).slice(0, 3).map(x => x.slice(0, 2)));
  else { await sheets.addSheet(id, REAL_SHEET); await sheets.setValues(id, `'${REAL_SHEET}'!A1:F${realValues(cfg).length}`, realValues(cfg)); }
  U.real = { cfg, saved: true };
}

async function saveSalary() {
  const e = U.c2edit;
  if (!e || e.busy || !S.years[REAL_YEAR]) return;
  const r = evalAmount(document.getElementById('c2Input')?.value || '');
  const cur = U.real?.cfg || parseReal([]);
  if (!r.ok || r.value <= 0) { e.error = '계산식을 확인해 주세요.'; render(); return; }
  if (cur.target >= r.value) { e.error = '월급은 시작 저축보다 커야 해요.'; render(); return; }
  e.busy = true; e.error = ''; render();
  try { await persistReal({ ...cur, salary: r.value }); U.c2edit = null; }
  catch (err) { e.busy = false; e.error = `월급을 저장하지 못했어요: ${err.message}`; }
  render();
}

// 상단의 시작 저축 입력: 칠 때마다 바로 계산하고(input), 입력을 마치면 시트에 저장(change)
// 시작 저축은 만원 단위로 입력한다(200 → 2,000,000원). 계산식·소수도 가능.
const man10k = won => String(+(won / 10000).toFixed(4));
function c2LiveTarget(text, caret) {
  const cfg = U.real?.cfg || parseReal([]), r = evalAmount(`(${text})*10000`);
  U.c2tText = text;
  U.c2tBad = !(r.ok && r.value >= 0 && r.value < cfg.salary);
  clearTimeout(U.c2tTimer);
  if (!U.c2tBad) { U.real = { ...(U.real || { saved: false }), cfg: { ...cfg, target: r.value } }; U.c2tTimer = setTimeout(c2SaveTarget, 800); }
  c2Rerender(caret);
}

async function c2SaveTarget() {
  clearTimeout(U.c2tTimer); U.c2tTimer = null;
  if (U.c2tBad || !U.real) return;
  try { await persistReal(U.real.cfg); U.c2tErr = ''; }
  catch (err) { U.c2tErr = `시작 저축을 저장하지 못했어요: ${err.message}`; }
  const el = document.activeElement, typing = el?.id === 'c2Start', caret = typing ? el.selectionStart : 0;
  if (!typing) U.c2tText = undefined; // 입력 중이면 친 글자를 그대로 둔다
  typing ? c2Rerender(caret) : render();
}

// 입력칸을 다시 그리면서 포커스·커서를 되돌린다. 이때 생기는 focusout은 저장 신호가 아니다.
function c2Rerender(caret) {
  U.c2tRendering = true;
  render();
  const el = document.getElementById('c2Start');
  if (el) { el.focus(); try { el.setSelectionRange(caret, caret); } catch {} }
  setTimeout(() => { U.c2tRendering = false; }, 0);
}

// ---------- 화면 그리기 ----------
function render() {
  $app.innerHTML = (U.screen === 'confirm' ? confirmView() : U.screen === 'settings' ? settingsView() : U.screen === 'paste' ? pasteView() : U.screen === 'list' ? listView() : U.screen === 'stmt' ? stmtView() : U.screen === 'cal2' ? cal2View() : U.screen === 'budget' ? budgetEditView() : U.screen === 'editTx' ? editTxView() : calView())
    + (['cal', 'cal2', 'stmt', 'settings'].includes(U.screen) ? tabBar() : '');
  if (U.screen === 'list') updateListFoot();
  if (U.screen === 'confirm') updateStatus();
  if (U.screen === 'stmt') { // 날짜 줄은 다시 그려지면 맨 앞으로 돌아가므로 선택일을 가운데로 (세로 스크롤은 건드리지 않음)
    const s = $app.querySelector('.dstrip'), b = s && s.querySelector('.dy[aria-pressed="true"]');
    if (b) s.scrollLeft = b.offsetLeft - (s.clientWidth - b.offsetWidth) / 2 - s.offsetLeft;
  }
}

function tabBar() {
  const tab = (id, icon, name) => `<button data-tab="${id}" ${U.screen === id ? 'aria-current="page"' : ''}><span aria-hidden="true">${icon}</span>${name}</button>`;
  return `<nav class="tabs" aria-label="화면 이동">${tab('cal', '📅', '달력')}${tab('cal2', '📆', '달력2')}${tab('stmt', '📊', '손익')}${tab('settings', '⚙', '설정')}</nav>`;
}

const sfmt = n => (n < 0 ? '−' + fmt(-n) : fmt(n)); // 지출은 음수(시트 그대로), 앞에 −

// 달력2: 월급 ÷ 31을 매일 +, 실제 소비를 −로 뺀 하루 손익 달력
function cal2View() {
  const y = U.c2y, m = U.c2m, sg = n => (n < 0 ? '−' : '+') + fmt(Math.abs(n));
  const head = `<div class="bar"><button class="ib" data-act="c2prev" aria-label="이전 달">‹</button><span class="t">${y}년 ${m}월 실소비</span><button class="ib" data-act="c2next" aria-label="다음 달">›</button><span class="r"><button class="ib" data-act="c2reload" aria-label="새로고침">↻</button></span></div>`;
  if (!ready()) return head + `<div class="pad"><div class="msg warn">처음 쓰려면 설정이 필요해요.</div><button class="btn p" data-act="settings">설정 열기</button></div>`;
  if (!S.years[y]) return head + `<div class="pad"><div class="msg warn">${y}년 시트가 연결돼 있지 않아요.</div><button class="btn" data-act="settings">설정에서 추가</button></div>`;
  if (!signedIn()) return head + `<div class="pad"><p class="mut">시트를 보려면 Google 로그인이 필요해요.</p><button class="btn p" data-act="login">Google 로그인</button></div>`;
  if (U.loading) return head + `<div class="spin">시트 읽는 중…</div>`;
  if (U.error) return head + `<div class="pad"><div class="msg err">${esc(U.error)}</div><button class="btn" data-act="c2reload">다시 시도</button></div>`;
  const rows = U.rows[y], cfg = (U.real || { cfg: parseReal([]) }).cfg;
  if (!rows) return head + `<div class="spin">불러오는 중…</div>`;
  const t = today(), r = realMonth({ rows, cfg, y, m, todayStr: t, baseYear: REAL_YEAR }), inv = inventory(cfg, t, REAL_YEAR);
  const first = new Date(y, m - 1, 1).getDay();
  let cells = '일월화수목금토'.split('').map(w => `<span class="w">${w}</span>`).join('') + '<span></span>'.repeat(first);
  r.daily.forEach(x => {
    if (x.future) { cells += `<button disabled><b>${x.day}</b></button>`; return; }
    const a = Math.abs(x.net), lab = `${x.net < 0 ? '−' : '+'}${a < 1000 ? a : Math.round(a / 1000) + '천'}`;
    cells += `<button data-d2="${x.day}" aria-pressed="${x.day === U.c2d}" class="${t === `${y}-${String(m).padStart(2, '0')}-${String(x.day).padStart(2, '0')}` ? 'today' : ''}"><b>${x.day}</b><i class="${x.net < 0 ? '' : 'pos'}">${lab}</i></button>`;
  });
  const sel = r.daily[(U.c2d || 1) - 1];
  const detail = !sel ? '' : sel.future ? `<p class="mut sm">아직 오지 않은 날이에요.</p>`
    : `<div class="c2h"><span>분류</span><span>내역</span></div>`
      + sel.groups.map((g, i) => `<div class="c2g ${g.kind === 'fixed' ? 'fixed' : ''}"><div class="c2c"><b>${esc(g.cat)}</b>${g.kind === 'fixed' ? '' : `<span class="sm mu2 num">${sg(g.total)}</span>`}</div><div class="c2rows">${g.lines.map(l =>
        `<div class="c2r"><span>${esc(l.label)}${l.sub ? `<span class="sm mu2"> · ${esc(l.sub)}</span>` : ''}</span><span class="num ${l.amount > 0 ? 'pos' : ''}">${sg(l.amount)}</span></div>`).join('')}</div></div>`
        + (g.kind === 'fixed' && sel.groups[i + 1]?.kind !== 'fixed' ? `<div class="c2sub"><span>하루 예산 − 고정비</span><b class="num">${sg(sel.afterFixed)}</b></div>` : '')).join('')
      + `<div class="li"><b>그날 손익</b><b class="num ${tone(sel.net)}">${sg(sel.net)}</b></div>`;
  const warn = r.warnings.map(w => `<div class="msg warn">${esc(w)}</div>`).join('');
  const invList = U.c2inv ? `<div class="sec">${inv.items.map(x =>
    `<div class="li sm"><span class="g"><span>${esc(x.name)}</span><span class="mut">남은 ${x.usesLeft}회${x.lastDate ? ` · 마지막 ${esc(x.lastDate.slice(5).replace('-', '/'))}` : ''}</span></span><span class="num">${fmt(x.left)}원</span></div>`).join('')}</div>` : '';
  return head + `<div class="pad"><div class="split"><div class="pane"><div class="c2top">
      <div class="c2start"><label class="sm mut" for="c2Start">시작 저축</label>
        <div class="c2in"><input type="text" id="c2Start" class="num ${U.c2tBad ? 'bad' : ''}" inputmode="text" autocomplete="off" value="${esc(U.c2tText ?? man10k(cfg.target ?? 0))}" aria-invalid="${!!U.c2tBad}" aria-describedby="c2Hint"><span class="sm mut">만원</span></div></div>
      <div class="c2saved"><div class="sm mut">오늘까지 저축 · 시작 저축 포함</div><div class="num c2big ${tone(r.saved)}">${sg(r.saved)}원</div></div></div>
    <div class="sm ${U.c2tBad || U.c2tErr ? 'neg' : 'mu2'}" id="c2Hint" aria-live="polite" style="margin-bottom:8px">${esc(U.c2tBad ? '계산식을 확인해 주세요. 월급보다 작아야 해요.' : U.c2tErr || '월초에 먼저 저축하는 금액이에요(만원 단위). 바꾸면 바로 계산해요.')}</div>
    ${warn}
    <div class="li"><span>하루 쓸 수 있는 돈</span><span class="num">${fmt(r.availablePerDay)}원</span></div>
    <button class="li" data-act="c2inv" aria-expanded="${!!U.c2inv}" style="width:100%;background:none;border:0;border-bottom:1px solid var(--line-soft);color:inherit;min-height:44px"><span>선결제 재고</span><span class="num">${fmt(inv.total)}원 ${U.c2inv ? '▴' : '▾'}</span></button>${invList}
    <div class="cal c2" style="margin-top:12px">${cells}</div></div>
    <div class="pane"><div class="list"><div class="sm mut" style="padding:10px 0 0">${m}월 ${U.c2d}일</div>${detail}</div>
    <p class="sm mut" style="margin:16px 0 8px">월급 ${fmt(cfg.salary)}원 − 목표 저축 ${fmt(r.target)}원 = ${fmt(cfg.salary - r.target)}원 ÷ 31 = 하루 ${fmt(r.income)}원. 고정비(${esc(cfg.fixedCats.join('·'))})는 그 달 일수로 나눠 매일 빼요. 선결제는 쓴 날에 회당 몫만 빼요. 항목·사용일정은 시트의 '${REAL_SHEET}' 탭에서 고쳐요.</p>
    <button class="btn" data-act="c2edit" style="width:100%">월급 고치기</button></div></div></div>` + c2Modal(cfg);
}

function c2Modal(cfg) {
  const e = U.c2edit;
  if (!e) return '';
  return `<div class="sheet-backdrop" data-act="c2editClose"><div class="sheet-content">
    <div class="sheet-handle"></div><div class="sheet-title">월급 고치기</div>
    <label class="sm mut" for="c2Input">월급</label>
    <input type="text" id="c2Input" inputmode="text" autocomplete="off" value="${esc(String(cfg.salary))}" style="font-size:22px;font-weight:700" aria-describedby="c2Preview">
    <div class="sm mut" id="c2Preview" aria-live="polite">${esc(amountPreview(String(cfg.salary)))}</div>

    ${e.error ? `<div class="msg err">${esc(e.error)}</div>` : ''}
    <button class="btn p" data-act="c2editSave" ${e.busy ? 'disabled' : ''}>${e.busy ? '저장하는 중…' : '저장'}</button>
    <button class="btn" data-act="c2editClose" ${e.busy ? 'disabled' : ''}>취소</button>
  </div></div>`;
}
const tone = n => (n < 0 ? 'neg' : n > 0 ? 'pos' : 'mut');

function stmtView() {
  const head = `<div class="bar"><button class="ib" data-act="${U.sview === 'month' ? 'sprev' : 'yprev'}" aria-label="이전">‹</button>
    <span class="t">${U.sview === 'month' ? `${U.y}년 ${U.m}월` : `${U.y}년`} 손익</span>
    <button class="ib" data-act="${U.sview === 'month' ? 'snext' : 'ynext'}" aria-label="다음">›</button>
    <span class="r"><button class="ib" data-act="sreload" aria-label="새로고침">↻</button></span></div>`;
  if (!ready()) return head + `<div class="pad"><div class="msg warn">처음 쓰려면 설정이 필요해요.</div><button class="btn p" data-act="settings">설정 열기</button></div>`;
  if (!S.years[U.y]) return head + `<div class="pad"><div class="msg warn">${U.y}년 시트가 연결돼 있지 않아요.</div><button class="btn" data-act="settings">설정에서 추가</button></div>`;
  if (!signedIn()) return head + `<div class="pad"><p class="mut">시트를 보려면 Google 로그인이 필요해요.</p><button class="btn p" data-act="login">Google 로그인</button></div>`;
  if (U.loading) return head + `<div class="spin">시트 읽는 중…</div>`;
  if (U.error) return head + `<div class="pad"><div class="msg err">${esc(U.error)}</div><button class="btn" data-act="sreload">다시 시도</button></div>`;
  const st = U.is[U.y];
  if (!st) return head + `<div class="spin">불러오는 중…</div>`;
  const seg = `<div class="seg" role="group" aria-label="보기 방식"><button data-sv="month" aria-pressed="${U.sview === 'month'}">월별 보기</button><button data-sv="year" aria-pressed="${U.sview === 'year'}">연간 표</button></div>`;
  return head + `<div class="pad stm">${seg}${U.sview === 'month' ? stmtMonth(st) : stmtYear(st)}
    <p class="sm mut" style="margin:16px 0">'3. Income Statement' 시트를 읽기만 해요. 지출은 −로 표시돼요.</p></div>` + recatModal();
}

// 손익 상세의 거래 줄을 눌러 계정(차변 카테고리)을 바꾸는 선택창
function recatModal() {
  const r = U.recat;
  if (!r) return '';
  const pc = r.pickCat, subs = subsOf(pc);
  const unchanged = canon(pc) === canon(r.cat) && fixSub(pc, r.pickSub) === fixSub(r.cat, r.sub); // 바꿀 게 없으면 버튼 비활성
  return `<div class="sheet-backdrop" data-act="recatClose"><div class="sheet-content">
    <div class="sheet-handle"></div>
    <div class="sheet-title">계정·소분류 바꾸기</div>
    <div class="li"><span class="g"><span>${U.m}/${r.day} ${esc(r.memo || '(메모 없음)')}</span><span class="sm mut">${esc(r.cat)}${r.sub ? ' · ' + esc(r.sub) : ''}</span></span><span class="num">${r.amount < 0 ? '−' : ''}${fmt(Math.abs(r.amount))}</span></div>
    ${r.error ? `<div class="msg err">${esc(r.error)}</div>` : ''}
    <div class="sm mut">계정</div>
    <div class="sheet-grid">${CATS.map(c => `<button class="sheet-grid-item ${canon(c) === canon(pc) ? 'selected' : ''}" data-act="recatPick" data-val="${esc(c)}" aria-pressed="${canon(c) === canon(pc)}" ${r.busy ? 'disabled' : ''}><span>${esc(c)}</span></button>`).join('')}</div>
    ${subs.length ? `<div class="sm mut">소분류</div>
    <div class="sheet-grid">${['', ...subs].map(sv => `<button class="sheet-grid-item ${fixSub(pc, r.pickSub) === sv ? 'selected' : ''}" data-act="recatSub" data-val="${esc(sv)}" aria-pressed="${fixSub(pc, r.pickSub) === sv}" ${r.busy ? 'disabled' : ''}><span>${sv ? esc(sv) : '소분류 없음'}</span></button>`).join('')}</div>` : ''}
    ${r.busy ? '<div class="sm mut">시트에 쓰는 중…</div>' : ''}
    <button class="btn p" data-act="recatApply" ${r.busy || unchanged ? 'disabled' : ''}>바꾸기</button>
    <button class="btn" data-act="recatClose" ${r.busy ? 'disabled' : ''}>취소</button>
  </div></div>`;
}

async function recatApply(newCat, newSub = '') {
  const r = U.recat, y = U.y, id = S.years[y];
  if (!r || r.busy || !id) return;
  r.busy = true; r.error = ''; render();
  try {
    const { writes, expect } = planRecat(U.rows[y], r.rowNums, newCat, newSub);
    const lo = Math.min(...r.rowNums), hi = Math.max(...r.rowNums);
    const fresh = [];
    (await sheets.getValues(id, `${TX}!A${lo}:I${hi}`)).forEach((row, i) => { fresh[lo - 1 + i] = row; });
    if (!verifyRecat(fresh, expect)) throw new Error('시트가 바뀌었어요. ↻ 새로고침 후 다시 해 주세요');
    for (const w of writes) await sheets.setValues(id, w.a1, [[w.value]]);
    U.recat = null;
    await Promise.all([loadYear(y, true), loadStmt(y, true)]);
  } catch (e) { if (U.recat) { r.busy = false; r.error = e.message; } else U.error = e.message; }
  if (U.recat) r.busy = false;
  render();
}

// 월별 보기: 예산 대비 쓴 돈. 수익·Surplus는 맨 아래에 작게.
const pct = (a, b) => (b > 0 ? Math.min(100, Math.max(0, (a / b) * 100)) : a > 0 ? 100 : 0);

function stmtMonth(st) {
  const m = U.m, t = today(), cur = +t.slice(0, 4) === U.y && +t.slice(5, 7) === m;
  const days = new Date(U.y, m, 0).getDate(), day = +t.slice(8, 10);
  const { b, saved } = U.budget[U.y] || { b: DEFAULT_BUDGET, saved: false };
  const rows = U.rows[U.y];
  const daily = rows ? catDaily(rows, m, days) : null; // 행을 못 읽었으면 기존 월 합계 화면
  const sday = Math.min(cur ? day : days, Math.max(1, U.sday || days));
  const r = daily ? budgetAsOf(st, b, daily, m, sday, days) : budgetMonth(st, b, m, cur ? { day, days } : null);
  const over = r.left < 0;
  const tree = name => {
    const list = subSpend(rows, m, name, daily ? sday : Infinity);
    return `<div class="tree">` + (list.map((x, i) => {
      const key = name + '|' + x.sub, open = U.subRow === key;
      const det = open ? `<div class="det">${x.rows.slice().sort((a, b) => b.day - a.day).map(r =>
        `<button class="li sm rc" data-recat="${r.rowNums.join(',')}" data-rcat="${esc(name)}" data-rday="${r.day}" data-ramt="${r.amount}" data-rmemo="${esc(r.memo)}" data-rsub="${esc(x.sub === NO_SUB ? '' : x.sub)}"><span class="g"><span>${m}/${r.day} ${esc(r.memo || '(메모 없음)')}</span></span><span class="num">${r.amount < 0 ? '−' : ''}${fmt(Math.abs(r.amount))}</span></button>`).join('')}</div>` : '';
      return `<button class="tr" data-subrow="${esc(key)}" aria-expanded="${open}"><span>${i === list.length - 1 ? '└' : '├'} ${esc(x.sub)} ${open ? '▾' : '▸'}</span><span class="num">${fmt(x.amount)}</span></button>${det}`;
    }).join('') || '<div class="sm mut" style="padding:8px">이 달 기록이 없어요.</div>') + `</div>`;
  };
  const gauge = x => {
    const o = x.left < 0, canOpen = !!rows, open = canOpen && U.subOpen === x.name;
    return `<div class="bg">${canOpen ? `<button class="gh" data-sub="${esc(x.name)}" aria-expanded="${open}">` : '<div>'}<div class="rh"><span>${esc(x.name)}</span><span class="num ${o ? 'neg' : 'mu2'}">${o ? `${fmt(-x.left)} 초과` : `${fmt(x.left)} 남음`}</span></div>
      <div class="trk" aria-hidden="true"><span class="${o ? 'o' : ''}" style="width:${pct(x.spent, x.budget)}%"></span></div>
      <div class="sm mu2 num">${x.spent < 0 ? '−' : ''}${fmt(Math.abs(x.spent))} / ${fmt(x.budget)}${canOpen ? ` · 소분류 ${open ? '닫기 ▴' : '보기 ▾'}` : ''}</div>${canOpen ? '</button>' : '</div>'}${open ? tree(x.name) : ''}</div>`;
  };
  const group = (title, list) => list.length ? `<h2>${title}</h2>${list.map(gauge).join('')}` : '';
  const inc = st.income.sum.months[m - 1], sp = st.surplus.months[m - 1];
  const tail = `<button class="btn" data-act="editBudget" style="width:100%;margin-top:16px">예산 고치기</button>
    <div class="sec"><div class="li"><span>수익</span><span class="num ${tone(inc)}">${sfmt(inc)}</span></div>
      <div class="li"><span>Surplus / Loss</span><span class="num ${tone(sp)}">${sfmt(sp)}</span></div></div>`;
  const warn = saved ? '' : `<div class="msg warn">아직 시트에 예산이 없어서 지난 기록 평균(추천값)으로 보여 줘요. 예산 고치기에서 저장하면 '예산' 시트가 생겨요.</div>`;
  if (daily) {
    const cum = variableCum(st, daily, days);
    const strip = cum.map((c, i) => {
      const d = i + 1, v = c - (i ? cum[i - 1] : 0), future = cur && d > day;
      const a = Math.abs(v), lab = v ? `${v < 0 ? '+' : '−'}${a < 1000 ? a : Math.round(a / 1000) + '천'}` : ''; // 1,000원 미만은 정확한 원
      return `<button class="dy" data-sday="${d}" aria-pressed="${d === sday}" ${future ? 'disabled' : ''}><span>${d}</span><i${v < 0 ? ' class="rf"' : ''}>${lab}</i></button>`;
    }).join('');
    const py = m === 1 ? U.y - 1 : U.y, pm = m === 1 ? 12 : m - 1, prows = U.rows[py];
    let prev = null;
    if (prows) {
      const pc = variableCum(st, catDaily(prows, pm, new Date(py, pm, 0).getDate()), new Date(py, pm, 0).getDate());
      if (pc.at(-1)) prev = pc; // 지난달 변동비 기록이 없으면 비교하지 않는다
    }
    const tp = trendPaths(cum, prev, r.variableBudget, sday, Math.max(days, prev ? prev.length : 0), 300, 100);
    const diff = vsLastMonth(cum, prev, sday);
    const man = n => (n >= 10000 ? `${+(n / 10000).toFixed(1)}만원` : `${fmt(n)}원`);
    const vs = diff === null ? '' : diff === 0 ? '지난달과 같은 속도로 쓰는 중' : `지난달보다 ${man(Math.abs(diff))} ${diff < 0 ? '덜' : '더'} 쓰는 중`;
    const vo = r.variableLeft < 0;
    return `<div class="split"><div class="pane"><div class="dstrip" role="group" aria-label="날짜 선택">${strip}</div>
    <div class="sm mu2">${m}/${sday}까지 변동비 예산 ${fmt(r.variableBudget)}원 중</div>
    <div class="big num ${vo ? 'neg' : ''}">${vo ? `${fmt(-r.variableLeft)}원 더 썼어요` : `${fmt(r.variableLeft)}원 남았어요`}</div>
    <div class="trk big-trk" aria-hidden="true"><span class="${vo ? 'o' : ''}" style="width:${pct(r.variableSpent, r.variableBudget)}%"></span></div>
    <div class="sm mu2">${fmt(r.variableSpent)}원 썼어요</div>
    ${typeof r.daily === 'number' ? `<div class="sm" style="margin-top:4px">${m}/${sday + 1}부터 하루 <b class="num">${fmt(r.daily)}원</b>까지 쓸 수 있어요 (변동비, ${days - sday}일 남음)</div>` : ''}
    <div class="sm mu2" style="margin-top:4px">고정비는 월 예산에서 미리 차감됨 · 월 전체 ${fmt(r.budget)}원 중 ${r.left < 0 ? `${fmt(-r.left)}원 초과` : `${fmt(r.left)}원 남음`}</div>
    <svg class="trend" viewBox="-6 -6 312 112" role="img" aria-label="변동비 누적 그래프">
      ${prev ? `<polyline class="tp" points="${tp.prev}"/>` : ''}
      <line class="tl" x1="0" x2="300" y1="${tp.limitY}" y2="${tp.limitY}"/>
      <polyline class="tc" points="${tp.cur}"/>
      <line class="ts" x1="${tp.x}" x2="${tp.x}" y1="0" y2="100"/>
      <circle class="td" cx="${tp.x}" cy="${tp.y}" r="3.5"/>
    </svg>
    <div class="sm mut">${prev ? '<span class="lg c">이번 달</span> <span class="lg p">지난달</span> ' : ''}<span class="lg l">변동비 예산</span></div>
    ${vs ? `<div class="sm" style="margin-top:4px"><b>${vs}</b></div>` : ''}</div>
    <div class="pane">${warn}
    ${group('변동비', r.variable)}${group('고정비', r.fixed)}
    ${tail}</div></div>`;
  }
  return `<div class="sm mut">${m}월 예산 ${fmt(r.budget)}원 중</div>
    <div class="big num ${over ? 'neg' : ''}">${over ? `${fmt(-r.left)}원 더 썼어요` : `${fmt(r.left)}원 남았어요`}</div>
    <div class="trk big-trk" aria-hidden="true"><span class="${over ? 'o' : ''}" style="width:${pct(r.spent, r.budget)}%"></span>${cur ? `<i style="left:${(day / days) * 100}%"></i>` : ''}</div>
    <div class="sm mut">${fmt(r.spent)}원 썼어요${cur ? ' · 검은 선은 오늘까지 쓸 만큼' : ''}</div>
    ${cur ? `<div class="sm" style="margin-top:4px">오늘부터 하루 <b class="num">${fmt(r.daily)}원</b>까지 쓸 수 있어요 (변동비, ${days - day + 1}일 남음)</div>` : ''}
    ${warn}
    ${group('변동비', r.variable)}${group('고정비', r.fixed)}
    ${tail}`;
}

function budgetEditView() {
  const { b } = U.budget[U.y] || { b: DEFAULT_BUDGET };
  const rows = CATS.map(c => `<label class="f"><span>${esc(c)} <span class="mut">· 추천 ${fmt(DEFAULT_BUDGET[c])}</span></span>
    <input data-bc="${esc(c)}" inputmode="numeric" value="${b[c] || 0}"></label>`).join('');
  return `<div class="bar"><button class="ib" data-act="budgetBack" aria-label="뒤로">‹</button><span class="t">${U.y}년 예산</span></div><div class="pad">
    ${U.error ? `<div class="msg err">${esc(U.error)}</div>` : ''}
    <p class="sm mut">카테고리마다 한 달 예산이에요. 매달 같은 금액을 써요. 추천은 2022~2026 기록에서 가장 많은·적은 달 2개씩 빼고 낸 평균이에요. 0원이면 쓰지 않은 달엔 화면에서 숨겨요.</p>
    ${rows}
    <div style="margin:16px 0"><button class="btn p" data-act="saveBudget" style="width:100%" ${U.saving ? 'disabled' : ''}>${U.saving ? '저장 중…' : '시트에 저장'}</button></div>
  </div>`;
}

function stmtYear(st) {
  const cols = Array.from({ length: 12 }, (_, i) => `<th scope="col" class="${i + 1 === U.m ? 'cur' : ''}">${i + 1}월</th>`).join('');
  const tr = (ln, cls = '') => `<tr class="${cls}"><th scope="row">${esc(ln.name)}</th>${ln.months.map((v, i) => `<td class="num ${tone(v)} ${i + 1 === U.m ? 'cur' : ''}">${v ? sfmt(v) : ''}</td>`).join('')}<td class="num ${tone(ln.total)}">${ln.total ? sfmt(ln.total) : ''}</td></tr>`;
  const part = sec => tr(sec.sum, 'sum') + visible(sec.rows, 'all').map(r => tr(r)).join('');
  return `<div class="tw"><table class="yt"><thead><tr><th scope="col"></th>${cols}<th scope="col">합계</th></tr></thead>
    <tbody>${part(st.income)}${part(st.expense)}${tr(st.surplus, 'sum')}</tbody></table></div>`;
}

function calView() {
  const head = `<div class="bar"><button class="ib" data-act="prev" aria-label="이전 달">‹</button>
    <span class="t">${U.y}년 ${U.m}월</span><button class="ib" data-act="next" aria-label="다음 달">›</button>
    <span class="r">${hasKey() ? '<button class="ib" data-act="sms" aria-label="카드 문자">✉</button>' : ''}${S.geminiKey ? '<button class="ib" data-act="shootToss" aria-label="토스 캡처">📱</button>' : ''}<button class="ib" data-act="reload" aria-label="새로고침">↻</button><button class="ib" data-act="settings" aria-label="설정">⚙</button></span></div>`;
  const fab = `<button class="fab" data-act="shoot">${hasKey() ? '📷 영수증 찍기·올리기' : '🧾 영수증·토스 넣기'}</button>`;
  if (!ready()) return head + `<div class="pad"><div class="msg warn">처음 쓰려면 설정이 필요해요.</div><button class="btn p" data-act="settings">설정 열기</button></div>`;
  if (!S.years[U.y]) return head + `<div class="pad"><div class="msg warn">${U.y}년 시트가 연결돼 있지 않아요.</div><button class="btn" data-act="settings">설정에서 추가</button></div>` + fab;
  if (!signedIn()) return head + `<div class="pad"><p class="mut">시트를 보려면 Google 로그인이 필요해요.</p><button class="btn p" data-act="login">Google 로그인</button></div>` + fab;
  if (U.loading) return head + `<div class="spin">시트 읽는 중…</div>`;
  if (U.error) return head + `<div class="pad"><div class="msg err">${esc(U.error)}</div><button class="btn" data-act="reload">다시 시도</button></div>` + fab;

  const rows = U.rows[U.y] || [];
  const { total, byDay } = monthSpend(rows, U.m);
  const first = new Date(U.y, U.m - 1, 1).getDay(), days = new Date(U.y, U.m, 0).getDate();
  const t = today(), isToday = d => t === `${U.y}-${String(U.m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
  let cells = '일월화수목금토'.split('').map(w => `<span class="w">${w}</span>`).join('');
  for (let i = 0; i < first; i++) cells += '<span></span>';
  for (let d = 1; d <= days; d++) {
    cells += `<button data-day="${d}" aria-pressed="${d === U.d}" class="${isToday(d) ? 'today' : ''}"><b>${d}</b>${byDay[d] ? `<i>${spendLabel(byDay[d])}</i>` : ''}</button>`;
  }
  const list = dayEntries(rows, U.m, U.d, { withRows: true });
  U.dayList = list;
  const items = list.length ? list.map((e, idx) => `<div class="li clickable" data-act="openEditTx" data-i="${idx}" role="button" tabindex="0">
      <span class="g"><span>${esc(e.merchant || '(메모 없음)')}</span>
      <span class="sm mut">${esc(e.cat)}${e.pay ? ' · ' + esc(e.pay) : ''}${e.counted ? '' : '<span class="badge">집계 안 됨</span>'}</span></span>
      <span class="row-right"><span class="num">${spendLabel(e.amount)}</span><span class="arr">›</span></span></div>`).join('') : `<p class="mut sm">이날 지출이 없어요.</p>`;
  return head + `<div class="pad"><div class="split"><div class="pane"><div class="sm mut">이번 달 지출</div><div class="big num">${spendLabel(total)}원</div>
    ${U.note ? `<div class="msg ok">${esc(U.note)}</div>` : ''}
    <div class="cal">${cells}</div></div>
    <div class="pane"><div class="list"><div class="sm mut" style="padding:10px 0 0">${U.m}월 ${U.d}일</div>${items}</div></div></div></div>` + fab;
}

const CAT_ICONS = {
  '식비': '🍚', '외식': '🍽️', '카페': '☕', '주거비': '🏠', '통신비': '📱', '교통비': '🚌',
  '보험료': '🛡️', '기부금': '🎁', '세금과공과': '📄', '경조사비': '💌',
  '여가비': '🎬', '쇼핑': '🛍️', '생활비': '🛒', '병원비': '💊', '교육': '📚',
  '미분류': '❓'
};
const getCatIcon = cat => {
  const c = (cat || '').replace(/ 외 \d+$/, '');
  return CAT_ICONS[c] || '💳';
};

// 계산식이 지금 금액과 같을 때만 식을 보여 준다(시트에서 금액만 고쳤다면 식은 낡은 것)
const validFormula = tx => { const r = tx.formula ? evalAmount(tx.formula) : null; return !!(r && r.ok && r.value === tx.amount); };
const amountInit = tx => (validFormula(tx) ? tx.formula : String(tx.amount));
const amountPreview = (text, anyAmount = false) => { const r = evalAmount(text); return r.ok && (anyAmount || r.value > 0) ? `= ${r.value < 0 ? '−' : ''}${fmt(Math.abs(r.value))}원` : '계산식을 확인해 주세요.'; };

function editTxView() {
  const tx = U.editingTx;
  if (!tx) { U.screen = 'cal'; return calView(); }
  const catVal = tx.cat ? tx.cat.replace(/ 외 \d+$/, '') : '';
  const merchantTitle = tx.merchant || catVal || '지출';
  const icon = getCatIcon(catVal);

  const modalHtml = !U.editModal ? '' : `
    <div class="sheet-backdrop" data-act="closeModal">
      <div class="sheet-content">
        <div class="sheet-handle"></div>
        ${U.editModal === 'amount' ? `
          <div class="sheet-title">금액 수정</div>
          <input type="text" id="modalInput" inputmode="text" autocomplete="off" value="${esc(amountInit(tx))}" style="font-size:22px;font-weight:700" aria-describedby="amtPreview">
          <div class="op-row">${['+', '-', '*', '/'].map(o => `<button type="button" class="op" data-act="amtOp" data-op="${o}" aria-label="${{ '+': '더하기', '-': '빼기', '*': '곱하기', '/': '나누기' }[o]}">${{ '+': '+', '-': '−', '*': '×', '/': '÷' }[o]}</button>`).join('')}</div>
          <div class="sm mut" id="amtPreview" aria-live="polite">${esc(amountPreview(amountInit(tx), true))}</div>
          <button class="btn p" data-act="applyModal" data-modal="amount">확인</button>
        ` : U.editModal === 'cat' ? `
          <div class="sheet-title">카테고리 설정</div>
          <div class="sheet-grid">
            ${CATS.map(c => `<button class="sheet-grid-item ${c === catVal ? 'selected' : ''}" data-act="selectModalCat" data-val="${c}">
              <span class="icon">${getCatIcon(c)}</span>
              <span>${esc(c)}</span>
            </button>`).join('')}
          </div>
        ` : U.editModal === 'pay' ? `
          <div class="sheet-title">결제수단 선택</div>
          <div class="sheet-options">
            ${S.pays.map(p => `<button class="sheet-opt ${p === tx.pay ? 'selected' : ''}" data-act="selectModalPay" data-val="${p}">
              <span>💳 ${esc(p)}</span>
              ${p === tx.pay ? '<span>✓</span>' : ''}
            </button>`).join('')}
          </div>
        ` : U.editModal === 'memo' ? `
          <div class="sheet-title">메모 남기기</div>
          <input type="text" id="modalInput" value="${esc(tx.memo || '')}" placeholder="메모를 입력하세요" autofocus>
          <button class="btn p" data-act="applyModal" data-modal="memo">확인</button>
        ` : U.editModal === 'merchant' ? `
          <div class="sheet-title">사용처 수정</div>
          <input type="text" id="modalInput" value="${esc(tx.merchant || '')}" placeholder="가맹점 이름" autofocus>
          <button class="btn p" data-act="applyModal" data-modal="merchant">확인</button>
        ` : ''}
      </div>
    </div>
  `;

  return `<div class="detail-view">
    <div class="detail-top-bar">
      <div class="left-group">
        <button class="ib" data-act="closeEditTx" aria-label="뒤로가기">←</button>
        <span class="title">상세내역</span>
      </div>
      <button class="del-btn" data-act="deleteTx">삭제</button>
    </div>

    ${U.error ? `<div class="pad"><div class="msg err">${esc(U.error)}</div></div>` : ''}

    <div class="detail-header">
      <div class="detail-badge">
        <span class="detail-icon">${icon}</span>
        <span>${esc(merchantTitle)}</span>
      </div>
      <div class="detail-amt-box" data-act="editTxModal" data-modal="amount">
        <span class="detail-amt">${spendLabel(tx.amount)}원</span>
        <span class="detail-pencil">✎</span>
      </div>
      ${validFormula(tx) ? `<div class="sm mut" style="text-align:right">계산식 ${esc(tx.formula)}</div>` : ''}
    </div>

    <div class="detail-section">
      <div class="detail-item" data-act="editTxModal" data-modal="cat">
        <span class="lbl">카테고리 설정</span>
        <span class="val">${esc(catVal || '선택')} <span class="arr">›</span></span>
      </div>
      ${subsOf(catVal).length ? `<div class="detail-item static"><span class="lbl">소분류</span>${subSel(catVal, tx.sub, 'data-etsub="1"')}</div>` : ''}
      <div class="detail-item" data-act="editTxModal" data-modal="memo">
        <span class="lbl">메모</span>
        <span class="val ${tx.memo ? '' : 'highlight'}">${esc(tx.memo || '메모를 남겨보세요')} <span class="arr">›</span></span>
      </div>
      <div class="detail-item static">
        <span class="lbl">지출 합계에 포함</span>
        <label class="toggle-switch">
          <input type="checkbox" id="countedToggle" ${tx.counted !== false ? 'checked' : ''} data-act="toggleCounted">
          <span class="toggle-slider"></span>
        </label>
      </div>

      <div class="detail-divider"></div>

      <div class="detail-item" data-act="editTxModal" data-modal="pay">
        <span class="lbl">결제수단</span>
        <span class="val">${esc(tx.pay || '선택')} <span class="arr">›</span></span>
      </div>
      <div class="detail-item static">
        <span class="lbl">결제일시</span>
        <span class="val static">${U.y}년 ${U.m}월 ${U.d}일</span>
      </div>
      <div class="detail-item" data-act="editTxModal" data-modal="merchant">
        <span class="lbl">사용처</span>
        <span class="val">${esc(tx.merchant || '(없음)')} <span class="arr">›</span></span>
      </div>

      <!-- 영수증 사진 영역 -->
      ${tx.photoUrl ? `
        <div class="receipt-photo-box">
          <img src="${tx.photoUrl}" class="receipt-photo-preview" alt="영수증 사진">
          <button class="btn s" data-act="takeTxPhoto">📷 사진 다시 찍기</button>
        </div>
      ` : `
        <div style="margin:16px 0 8px">
          <button class="btn s" data-act="takeTxPhoto" style="width:100%;display:flex;align-items:center;justify-content:center;gap:6px">📷 영수증 사진 찍어서 넣기</button>
        </div>
      `}
    </div>

    <div class="detail-foot">
      <button class="detail-save-btn" data-act="saveEditTx" ${U.saving ? 'disabled' : ''}>${U.saving ? '저장 중…' : '수정 내용 저장'}</button>
    </div>

    ${modalHtml}
  </div>`;
}

// 소분류 선택. 소분류가 없는 카테고리면 그리지 않는다.
const subSel = (cat, v, attr) => subsOf(cat).length
  ? `<select ${attr} data-k="sub" aria-label="소분류"><option value="">소분류 선택 안 함</option>${subsOf(cat).map(x => `<option ${x === v ? 'selected' : ''}>${esc(x)}</option>`).join('')}</select>` : '';

function confirmView() {
  const d = U.draft;
  if (!d) { U.screen = 'cal'; return calView(); }

  const head = `<div class="detail-top-bar">
    <div class="left-group">
      <button class="ib" data-act="cancel" aria-label="닫기">←</button>
      <span class="title">영수증 확인 및 입력</span>
    </div>
    <button class="ib" data-act="settings" aria-label="설정">⚙</button>
  </div>`;

  if (U.busy) {
    return `<div class="detail-view">${head}${U.photoUrl ? `<div class="receipt-photo-box" style="margin:12px 20px"><img class="receipt-photo-preview" src="${U.photoUrl}" alt="영수증 사진"></div>` : ''}<div class="spin">${esc(U.busy)}</div></div>`;
  }

  const mainCat = (d.items[0]?.cat || '식비').replace(/ 외 \d+$/, '');
  const merchantTitle = d.merchant || mainCat || '지출';
  const icon = getCatIcon(mainCat);
  const dateStr = d.date ? `${d.date.slice(0, 4)}년 ${Number(d.date.slice(5, 7))}월 ${Number(d.date.slice(8, 10))}일` : today();

  const b = balance(d), errs = check(d, S.pays);

  const modalHtml = !U.confirmModal ? '' : `
    <div class="sheet-backdrop" data-act="closeConfirmModal">
      <div class="sheet-content">
        <div class="sheet-handle"></div>
        ${U.confirmModal === 'amount' ? `
          <div class="sheet-title">금액 수정</div>
          <input type="number" id="confirmModalInput" inputmode="numeric" value="${d.amount || ''}" style="font-size:24px;font-weight:700" placeholder="0" autofocus>
          <button class="btn p" data-act="applyConfirmModal" data-modal="amount">확인</button>
        ` : U.confirmModal === 'cat' ? `
          <div class="sheet-title">카테고리 설정</div>
          <div class="sheet-grid">
            ${CATS.map(c => `<button class="sheet-grid-item ${c === mainCat ? 'selected' : ''}" data-act="selectConfirmCat" data-val="${c}">
              <span class="icon">${getCatIcon(c)}</span>
              <span>${esc(c)}</span>
            </button>`).join('')}
          </div>
        ` : U.confirmModal === 'pay' ? `
          <div class="sheet-title">결제수단 선택</div>
          <div class="sheet-options">
            ${S.pays.map(p => `<button class="sheet-opt ${p === d.pay ? 'selected' : ''}" data-act="selectConfirmPay" data-val="${p}">
              <span>💳 ${esc(p)}</span>
              ${p === d.pay ? '<span>✓</span>' : ''}
            </button>`).join('')}
          </div>
        ` : U.confirmModal === 'memo' ? `
          <div class="sheet-title">메모 남기기</div>
          <input type="text" id="confirmModalInput" value="${esc(d.memo || '')}" placeholder="메모를 입력하세요" autofocus>
          <button class="btn p" data-act="applyConfirmModal" data-modal="memo">확인</button>
        ` : U.confirmModal === 'merchant' ? `
          <div class="sheet-title">사용처 (가맹점) 수정</div>
          <input type="text" id="confirmModalInput" value="${esc(d.merchant || '')}" placeholder="가맹점 이름" autofocus>
          <button class="btn p" data-act="applyConfirmModal" data-modal="merchant">확인</button>
        ` : U.confirmModal === 'date' ? `
          <div class="sheet-title">결제일자 수정</div>
          <input type="date" id="confirmModalInput" value="${esc(d.date || today())}" style="font-size:17px;padding:12px" autofocus>
          <button class="btn p" data-act="applyConfirmModal" data-modal="date">확인</button>
        ` : ''}
      </div>
    </div>
  `;

  const opt = (list, v) => `<option value="">선택</option>` + list.map(x => `<option ${x === v ? 'selected' : ''}>${esc(x)}</option>`).join('');
  const isMulti = d.items.length > 1;
  const itemsHtml = d.items.map((x, i) => `<div class="item ${x.unsure ? 'unsure' : ''}">
      <input data-it="${i}" data-k="name" value="${esc(x.name)}" placeholder="품목 이름 (선택사항)" aria-label="품목 이름">
      <div class="row">
        <label class="f" style="margin:0">금액<input data-it="${i}" data-k="amt" inputmode="numeric" value="${x.amt || ''}"></label>
        <label class="f" style="margin:0">할인<input data-it="${i}" data-k="disc" inputmode="numeric" value="${x.disc || ''}"></label>
      </div>
      ${isMulti ? `<div class="row">
        <select data-it="${i}" data-k="cat" aria-label="품목별 카테고리" class="${x.cat ? '' : 'unsure'}">${opt(CATS, x.cat)}</select>
        <button class="btn s" data-act="delItem" data-i="${i}" style="flex:none">삭제</button>
      </div>` : ''}
      ${isMulti ? subSel(x.cat, x.sub, `data-it="${i}"`) : ''}
    </div>`).join('');

  return `<div class="detail-view">
    ${head}

    ${U.photoUrl ? `
      <div class="receipt-photo-box" style="margin:8px 20px 12px">
        <div class="sm mut" style="margin-bottom:6px;font-weight:600">📸 촬영된 영수증 사진</div>
        <img class="receipt-photo-preview" src="${U.photoUrl}" alt="영수증 사진">
        ${U.driveFileId ? `<div class="sm" style="color:#3182f6;margin-top:4px;font-weight:500">✓ Google 드라이브 저장됨 (저장 시 파일명 업데이트)</div>` : ''}
      </div>` : ''}

    ${U.note ? `<div class="pad" style="padding:4px 20px"><div class="msg ok">${esc(U.note)}</div></div>` : ''}
    ${U.error ? `<div class="pad" style="padding:4px 20px"><div class="msg warn">${esc(U.error)}</div></div>` : ''}

    <div class="detail-header">
      <div class="detail-badge" data-act="confirmModal" data-modal="merchant" style="cursor:pointer">
        <span class="detail-icon">${icon}</span>
        <span>${esc(merchantTitle)}</span>
      </div>
      <div class="detail-amt-box" data-act="confirmModal" data-modal="amount">
        <span class="detail-amt">−${fmt(d.amount)}원</span>
        <span class="detail-pencil">✎</span>
      </div>
    </div>

    <div class="detail-section">
      <div class="detail-item" data-act="confirmModal" data-modal="cat">
        <span class="lbl">카테고리 설정</span>
        <span class="val">${esc(mainCat || '선택')} <span class="arr">›</span></span>
      </div>
      ${!isMulti && subsOf(mainCat).length ? `<div class="detail-item static"><span class="lbl">소분류</span>${subSel(mainCat, d.items[0].sub, 'data-it="0"')}</div>` : ''}
      <div class="detail-item" data-act="confirmModal" data-modal="memo">
        <span class="lbl">메모</span>
        <span class="val ${d.memo ? '' : 'highlight'}">${esc(d.memo || '메모를 남겨보세요')} <span class="arr">›</span></span>
      </div>
      <div class="detail-item static">
        <span class="lbl">지출 합계에 포함</span>
        <label class="toggle-switch">
          <input type="checkbox" id="confirmCountedToggle" ${d.counted !== false ? 'checked' : ''} data-act="toggleConfirmCounted">
          <span class="toggle-slider"></span>
        </label>
      </div>

      <div class="detail-divider"></div>

      <div class="detail-item" data-act="confirmModal" data-modal="pay">
        <span class="lbl">결제수단</span>
        <span class="val">${esc(d.pay || '선택')} <span class="arr">›</span></span>
      </div>
      <div class="detail-item" data-act="confirmModal" data-modal="date">
        <span class="lbl">결제일시</span>
        <span class="val">${dateStr} <span class="arr">›</span></span>
      </div>
      <div class="detail-item" data-act="confirmModal" data-modal="merchant">
        <span class="lbl">사용처</span>
        <span class="val">${esc(d.merchant || '(없음)')} <span class="arr">›</span></span>
      </div>

      <!-- 다중 품목 / 할인 상세 (필요 시 펼치기) -->
      <div style="margin:16px 0 8px;padding-top:8px;border-top:1px solid var(--line-soft)">
        <div style="display:flex;justify-content:space-between;align-items:center;cursor:pointer" data-act="toggleConfirmItems">
          <span class="sm mut" style="font-weight:600">품목·할인 상세</span>
          <span class="sm mut" style="color:#3182f6">${U.showItems ? '▲ 접기' : '▼ 펼치기 (' + d.items.length + '개)'}</span>
        </div>
        ${U.showItems ? `
          <div style="margin-top:12px">
            ${itemsHtml}
            <button class="btn s" data-act="addItem" style="margin-top:8px;width:100%">+ 품목 추가</button>
            <div class="row" style="margin-top:10px">
              <label class="f">쿠폰·할인<input data-f="coupon" inputmode="numeric" value="${d.coupon || ''}"></label>
            </div>
          </div>
        ` : ''}
      </div>
    </div>

    <div class="detail-foot">
      <div id="status" style="margin-bottom:8px"></div>
      <button class="detail-save-btn" data-act="save" id="saveBtn" ${errs.length > 0 || U.saving ? 'disabled' : ''}>${U.saving ? '저장 중…' : '시트에 저장'}</button>
    </div>

    ${modalHtml}
  </div>`;
}

function updateStatus() {
  const box = document.getElementById('status'), btn = document.getElementById('saveBtn');
  if (!box || !U.draft) return;
  const d = U.draft, b = balance(d), errs = check(d, S.pays);
  const lines = errs.filter(e => e !== 'BAD_BALANCE').map(e => `<div class="sm" style="color:var(--neg-fg)">${esc(errText(e))}</div>`);
  if (errs.includes('BAD_BALANCE')) lines.push(`<div class="sm" style="color:var(--neg-fg)">품목 합계 − 할인 − 쿠폰(${fmt(b.debit - b.credit + d.amount)})과 결제금액(${fmt(d.amount)})이 ${fmt(Math.abs(b.diff))}원 달라요.</div>`);
  const rows = U.rows[+String(d.date).slice(0, 4)];
  if (!errs.length && rows && hasSame(rows, d)) lines.push(`<div class="sm" style="color:var(--warn-fg)">같은 날짜·결제수단·금액 거래가 시트에 이미 있어요. 중복이 아닌지 확인해 주세요.</div>`);
  box.innerHTML = lines.join('');
  btn.disabled = errs.length > 0 || !!U.saving;
  btn.textContent = U.saving ? '저장 중…' : '시트에 저장';
}

// API 키가 없을 때: Claude 앱(구독)에서 읽힌 답을 붙여넣는다.
function pasteView() {
  return `<div class="bar"><button class="ib" data-act="cancel" aria-label="닫기">✕</button><span class="t">영수증·토스 넣기</span></div><div class="pad">
    ${U.error ? `<div class="msg warn">${esc(U.error)}</div>` : ''}
    <div class="receipt-banner" style="background:#f2f7ff;border:1.5px solid #3182f6;border-radius:14px;padding:16px;margin:8px 0 16px;text-align:center;box-shadow:0 3px 10px rgba(49,130,246,0.08)">
      <button class="btn p" data-act="shootReceipt" style="width:100%;height:52px;font-size:17px;font-weight:700;display:flex;align-items:center;justify-content:center;gap:8px;background:#3182f6;color:#ffffff;border:none;border-radius:12px;box-shadow:0 3px 8px rgba(49,130,246,0.3)">📷 영수증 사진 찍기·올리기</button>
      <p class="sm" style="color:#4e5968;margin-top:8px;margin-bottom:0;line-height:1.4">사진을 찍거나 보관함에서 고르면 Google 드라이브에 자동 저장되고,<br>상단에서 사진을 보며 편리하게 입력할 수 있어요.</p>
    </div>
    <div class="sec" style="margin-top:12px;padding-top:12px">
      <ol class="sm" style="padding-left:20px;line-height:1.7">
        <li>영수증이면 <b>영수증 질문</b>, 토스 지출 캡처면 <b>토스 질문</b>을 복사하세요.</li>
        <li>Claude 앱에서 사진·캡처를 첨부하고 질문을 붙여넣어 보내세요.</li>
        <li>Claude 답을 통째로 복사해 아래에 붙여넣으세요.</li>
      </ol>
      <p class="sm mut">삼성카드 승인 문자(온누리상품권 결제 포함)는 그대로 붙여넣으면 됩니다.</p>
      <div class="row"><button class="btn" data-act="copyPrompt" data-p="receipt">영수증 질문 복사</button>
        <button class="btn" data-act="copyPrompt" data-p="toss">토스 질문 복사</button></div>
      <textarea id="answer" placeholder="Claude 답 또는 카드 승인 문자 붙여넣기" style="margin-top:12px">${esc(U.answer)}</textarea>
      <button class="btn p" data-act="loadAnswer" style="width:100%;margin-top:8px">불러오기</button>
      <button class="btn s" data-act="manual" style="width:100%;margin-top:8px">직접 입력</button>
    </div>
  </div>`;
}

// 토스 캡처: 거래 여러 건을 체크해서 한 번에 저장.
const txBad = x => x.on && !x.done && check(tossDraft(x), S.pays).length > 0;

function listView() {
  const opt = (list, v) => `<option value="">선택</option>` + list.map(x => `<option ${x === v ? 'selected' : ''}>${esc(x)}</option>`).join('');
  const flags = dupFlags(U.list, U.rows);
  const items = U.list.map((x, i) => {
    const dup = flags[i];
    return `<div class="item ${txBad(x) ? 'unsure' : ''}">
      <div class="row"><input type="checkbox" data-tx="${i}" data-k="on" ${x.on ? 'checked' : ''} ${x.done ? 'disabled' : ''} aria-label="저장할 거래" style="flex:none;width:22px;min-height:22px">
        <input data-tx="${i}" data-k="merchant" value="${esc(x.merchant)}" aria-label="가맹점">
        <input data-tx="${i}" data-k="amount" inputmode="numeric" value="${x.amount || ''}" aria-label="금액" style="flex:0 0 96px;text-align:right"></div>
      <div class="sm mut">${esc(x.payText || '결제수단 표시 없음')}${x.done ? '<span class="badge">저장됨</span>' : ''}${dup ? '<span class="badge">시트에 같은 거래 있음</span>' : ''}</div>
      <div class="row"><input type="date" data-tx="${i}" data-k="date" value="${esc(x.date)}" aria-label="날짜">
        <select data-tx="${i}" data-k="cat" aria-label="카테고리">${opt(CATS, x.cat)}</select></div>
      ${subSel(x.cat, x.sub, `data-tx="${i}"`)}
      <select data-tx="${i}" data-k="pay" aria-label="결제수단">${opt(S.pays, x.pay)}</select>
    </div>`;
  }).join('');
  return `<div class="bar"><button class="ib" data-act="cancel" aria-label="닫기">✕</button><span class="t">토스 내역 확인</span></div><div class="pad">
    ${U.error ? `<div class="msg warn">${esc(U.error)}</div>` : ''}${U.listNote ? `<div class="msg warn">${esc(U.listNote)}</div>` : ''}
    <p class="sm mut">입금·내 계좌 간 이체는 체크가 빠져 있어요. 결제수단은 한 번 고르면 다음부터 자동으로 채워져요.</p>${items}</div>
  <div class="foot"><div id="status"></div><button class="btn p" data-act="saveList" id="saveBtn">저장</button></div>`;
}

function updateListFoot() {
  const box = document.getElementById('status'), btn = document.getElementById('saveBtn');
  if (!box) return;
  const on = U.list.filter(x => x.on && !x.done), bad = U.list.filter(txBad).length;
  box.innerHTML = `<div class="sum sm"><span class="mut">${on.length}건 선택</span><b class="num">${fmt(on.reduce((a, x) => a + x.amount, 0))}원</b></div>` +
    (bad ? `<div class="sm" style="color:var(--neg-fg)">노란 테두리 ${bad}건의 날짜·금액·카테고리·결제수단을 확인해 주세요.</div>` : '');
  btn.disabled = !on.length || bad > 0 || !!U.saving;
  btn.textContent = U.saving ? (U.savePhase || '저장 중…') : `체크한 ${on.length}건 저장`;
}

const PHASE = { recover: '이전 저장 확인 중…', range: '시트 범위 확인 중…', read: '시트 읽는 중…', write: '시트에 쓰는 중…' };

async function saveList() {
  U.saving = true; U.error = ''; U.savePhase = '로그인 확인 중…'; updateListFoot();
  try {
    await getToken();
    const todo = U.list.filter(x => x.on && !x.done);
    // 목록을 열 때 시트를 못 읽었으면 여기서 읽는다. 시트에 이미 있는 거래가 체크돼 있으면 풀고 멈춘다.
    const ys = [...new Set(todo.map(x => +x.date.slice(0, 4)))].filter(y => S.years[y] && !U.rows[y]);
    if (ys.length) { U.savePhase = '시트 확인 중…'; updateListFoot(); await Promise.all(ys.map(y => loadYear(y))); }
    const dups = uncheckDups();
    if (dups) {
      U.saving = false; U.savePhase = '';
      U.listNote = `시트에 이미 있는 거래 ${dups}건의 체크를 풀었어요. 확인하고 다시 눌러 주세요.`;
      render(); window.scrollTo(0, 0); return;
    }
    const r = await saveMany({ items: todo.map(x => ({ draft: tossDraft(x), clientId: x.id })), sheets, store: txStore, yearIds: S.years, pays: S.pays,
      onPhase: p => { U.savePhase = PHASE[p] || ''; updateListFoot(); } });
    todo.forEach(x => { if (r.saved.includes(x.id)) x.done = true; });
    if (!r.ok) {
      const x = U.list.find(x => x.id === r.id);
      throw new Error(`${x ? x.merchant + ': ' : ''}${r.error === 'INVALID' ? r.detail.map(e => errText(e)).join(' ') : errText(r.error, r.detail)}`);
    }
  } catch (e) {
    U.list.forEach(x => { if (txStore.get(x.id)?.status === 'done') x.done = true; }); // 쓰기 뒤에 끊겨도 끝난 건은 표시
    U.saving = false; U.savePhase = ''; U.error = `저장하지 못했어요 — ${e.message}. 다시 누르면 남은 건만 이어서 저장해요.`; render(); window.scrollTo(0, 0); return;
  }
  U.savePhase = '';
  const done = U.list.filter(x => x.done), d = done[0].date;
  U.y = +d.slice(0, 4); U.m = +d.slice(5, 7); U.d = +d.slice(8, 10);
  U.note = `토스 내역 ${done.length}건을 저장했어요.`;
  U.list = null; U.saving = false; U.is = {};
  await showCalendar(true);
}

function settingsView() {
  const years = Object.keys(S.years).sort().map(y => `<div class="li"><span class="g"><span>${y}년</span><span class="sm mut">${esc(S.years[y])}</span></span>
    <button class="btn s" data-act="pickYear" data-y="${y}">다시 고르기</button><button class="btn s" data-act="delYear" data-y="${y}">삭제</button></div>`).join('') || '<p class="sm mut">연결된 시트가 없어요.</p>';
  return `<div class="bar"><button class="ib" data-act="back" aria-label="뒤로">‹</button><span class="t">설정</span></div><div class="pad">
    ${GOOGLE_CLIENT_ID ? '' : '<div class="msg err">config.js에 Google OAuth 클라이언트 ID가 없어요. README를 참고해 넣어 주세요.</div>'}
    <h2>Google 계정</h2>
    <p class="sm mut">${signedIn() ? '로그인돼 있어요.' : '로그인 전이에요.'}</p>
    <button class="btn" data-act="login" ${GOOGLE_CLIENT_ID ? '' : 'disabled'}>Google 로그인</button>
    <h2>Gemini API 키 (선택)</h2>
    <p class="sm mut">넣으면 영수증 사진과 토스 캡처(📱)를 바로 읽어요. 이 휴대폰 브라우저에만 저장돼요. 무료 등급은 입력한 사진이 Google 제품 개선에 쓰일 수 있어요.</p>
    <input type="password" id="geminiKey" value="${esc(S.geminiKey)}" placeholder="AIza..." autocomplete="off">
    <h2>Claude API 키 (선택)</h2>
    <p class="sm mut">비워 두면 Claude 앱에서 읽힌 답을 붙여넣어요. 넣으면 사진만 찍어도 바로 읽어요(사용량만큼 과금). 이 휴대폰 브라우저에만 저장돼요.</p>
    <input type="password" id="apiKey" value="${esc(S.apiKey)}" placeholder="sk-ant-..." autocomplete="off">
    <h2>연도별 시트</h2>
    <p class="sm mut">개발·확인 중에는 원본이 아닌 <b>사본</b>을 연결하세요. 앱은 여기서 <b>고른 파일만</b> 열 수 있어요. 한 번 고른 파일은 다른 기기에서는 URL만 넣어도 돼요.</p>
    <div class="list" style="margin-top:0">${years}</div>
    <div class="row" style="margin-top:8px"><input id="newYear" inputmode="numeric" placeholder="2026" style="flex:0 0 80px"><input id="newSheet" placeholder="시트 URL 또는 ID (이미 고른 파일)"></div>
    <div class="row" style="margin-top:8px"><button class="btn s" data-act="pickYear">파일 고르기</button><button class="btn s" data-act="addYear">+ URL로 추가</button></div>
    <h2>Google API 키 (파일 고르기용)</h2>
    <p class="sm mut">Google Cloud에서 Picker API를 켠 브라우저 키. 이 기기 브라우저에만 저장돼요.</p>
    <input type="password" id="pickerKey" value="${esc(S.pickerKey)}" placeholder="AIza..." autocomplete="off">
    <h2>결제수단 (시트 계정명, 한 줄에 하나)</h2>
    <textarea id="pays">${esc(S.pays.join('\n'))}</textarea>
    <div style="margin:16px 0"><button class="btn p" data-act="saveSettings" style="width:100%">저장</button></div>
  </div>`;
}

// ---------- 사진 → 인식 ----------
function shrink(file) {
  return new Promise((resolve, reject) => {
    const img = new Image(), url = URL.createObjectURL(file);
    img.onload = () => {
      const k = Math.min(1, 1600 / Math.max(img.naturalWidth, img.naturalHeight));
      const c = document.createElement('canvas');
      c.width = Math.round(img.naturalWidth * k); c.height = Math.round(img.naturalHeight * k);
      c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
      URL.revokeObjectURL(url);
      resolve(c.toDataURL('image/jpeg', 0.85));
    };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('사진을 읽지 못했어요')); };
    img.src = url;
  });
}

const defaultPay = (pays) => (pays || []).find(p => p.includes('삼성카드')) || (pays || [])[0] || '삼성카드';
const emptyDraft = () => ({ merchant: '', date: today(), pay: defaultPay(S.pays), payUnsure: false, coupon: 0, amount: 0,
  memo: '', counted: true,
  items: [{ name: '', amt: 0, disc: 0, cat: '식비', unsure: false }] });

async function onPhoto(file) {
  U.screen = 'confirm'; U.error = ''; U.clientId = crypto.randomUUID(); U.saving = false;
  U.driveFileId = null;
  U.busy = '사진 줄이는 중…'; U.photoUrl = ''; render();
  try {
    U.photoUrl = await shrink(file);

    // 1. 일단 사진을 찍어서 구글 드라이브에 저장
    if (signedIn()) {
      U.busy = 'Google 드라이브에 사진 저장 중…'; render();
      try {
        const driveRes = await uploadReceiptToDrive({
          date: today(),
          merchant: '영수증_촬영',
          amount: 0,
          dataUrl: U.photoUrl
        });
        if (driveRes?.fileId) {
          U.driveFileId = driveRes.fileId;
        }
      } catch (err) {
        console.warn('Drive upload error:', err);
      }
    }

    // 2. API 키가 있는 경우: 자동 인식
    if (hasKey()) {
      U.busy = '영수증 읽는 중…'; render();
      const b64 = U.photoUrl.split(',')[1];
      const r = S.geminiKey ? await geminiRecognize(b64, S.geminiKey, receiptPrompt(CATS), receiptSchema(CATS)) : await recognize(b64, S.apiKey, CATS);
      const n = r.ok ? normalize(r.json, { cats: CATS, pays: S.pays, today: today() }) : r;
      if (n.ok) {
        U.draft = n.draft;
      } else {
        U.draft = emptyDraft();
        U.error = `자동 인식을 못 했어요 (${n.error}). 상단 사진을 보고 직접 채워 주세요.`;
      }
    } else {
      // 3. API 키가 아직 없는 경우: 사진을 보며 사용자가 직접 입력
      U.draft = emptyDraft();
      U.note = '상단 영수증 사진을 확인하며 가맹점과 금액을 입력해 주세요.';
    }
  } catch (e) {
    U.draft = emptyDraft(); U.error = e.message;
  }
  U.busy = '';
  toConfirm();
}

function toConfirm() {
  U.screen = 'confirm';
  const y = +U.draft.date.slice(0, 4);
  render();
  if (S.years[y] && signedIn() && !U.rows[y]) loadYear(y).then(updateStatus).catch(() => {});
}

// 토스 거래 JSON → 거래 목록 화면. 거래가 읽히면 true.
function openTossList(json) {
  const n = normalizeToss(json, { cats: CATS, pays: S.pays, today: today(), payMap: S.payMap });
  if (!n.ok) return false;
  U.list = n.list.map(x => ({ ...x, id: crypto.randomUUID() }));
  U.screen = 'list'; U.saving = false; U.error = ''; U.answer = ''; U.listNote = ''; render();
  // 시트를 새로 읽어, 이미 시트에 있는 거래는 체크를 풀어 둔다(다시 올린 캡처가 중복 저장되지 않게). 로그인 전이면 저장할 때 한다.
  if (signedIn()) checkDups().then(n => {
    if (U.screen !== 'list') return;
    if (n) U.listNote = `시트에 이미 있는 거래 ${n}건은 체크를 풀어 두었어요. 다른 거래라면 다시 체크하세요.`;
    render();
  }).catch(() => {});
  return true;
}

// 시트에 이미 있는데 체크된 거래의 체크를 푼다(사용자가 직접 다시 켠 것은 그대로). 푼 개수를 돌려준다.
function uncheckDups() {
  const flags = dupFlags(U.list, U.rows);
  let n = 0;
  U.list.forEach((x, i) => { if (flags[i] && x.on && !x.done && !x.force) { x.on = false; n++; } });
  return n;
}
async function checkDups() {
  const ys = [...new Set(U.list.map(x => +x.date.slice(0, 4)))].filter(y => S.years[y]);
  await Promise.all(ys.map(y => loadYear(y, true)));
  return uncheckDups();
}

// 토스 캡처 1장 → Gemini → 거래 목록. 실패하면 붙여넣기 화면으로 돌려보낸다.
async function onTossPhoto(file) {
  U.screen = 'confirm'; U.draft = null; U.error = ''; U.busy = '사진 줄이는 중…'; U.photoUrl = ''; render();
  let err = '';
  try {
    const url = await shrink(file);
    U.busy = '토스 내역 읽는 중…'; render();
    const r = await geminiRecognize(url.split(',')[1], S.geminiKey, tossPrompt(CATS), tossSchema(CATS));
    if (r.ok && openTossList(r.json)) { U.busy = ''; return; }
    err = r.ok ? 'NOT_TOSS' : r.error;
  } catch (e) { err = e.message; }
  U.busy = ''; U.screen = 'paste';
  U.error = `토스 캡처를 자동으로 읽지 못했어요 (${err}). 아래 방법으로 다시 시도해 보세요.`;
  render();
}

function onAnswer(text) {
  const sms = smsDraft(text, { pays: S.pays, today: today() });
  if (sms.ok) {
    if (!S.pays.includes(sms.draft.pay)) { S.pays = [...S.pays, sms.draft.pay]; keep('ledger.settings', S); }
    U.clientId = crypto.randomUUID(); U.saving = false; U.error = ''; U.answer = ''; U.photoUrl = '';
    U.draft = sms.draft; toConfirm(); return;
  }
  const p = parseAnswer(text);
  if (p.ok && Array.isArray(p.json.transactions)) {
    if (!openTossList(p.json)) { U.answer = text; U.error = '토스 거래가 읽히지 않았어요. 캡처를 다시 보내 보세요.'; render(); }
    return;
  }
  const n = p.ok ? normalize(p.json, { cats: CATS, pays: S.pays, today: today() }) : p;
  if (!n.ok) { U.answer = text; U.error = n.error === 'NOT_RECEIPT' ? '영수증으로 읽히지 않았어요. 사진을 다시 보내 보세요.' : 'Claude 답에서 JSON을 찾지 못했어요. 답 전체를 복사했는지 확인해 주세요.'; render(); return; }
  U.clientId = crypto.randomUUID(); U.saving = false; U.error = ''; U.answer = ''; U.photoUrl = '';
  U.draft = n.draft; toConfirm();
}

async function save() {
  const draft = U.draft, clientId = U.clientId;
  U.saving = true; updateStatus();
  try {
    await getToken();
    const r = await saveReceipt({ draft, clientId, sheets, store: txStore, yearIds: S.years, pays: S.pays });
    if (!r.ok) {
      U.saving = false;
      U.error = r.error === 'INVALID' ? r.detail.map(e => errText(e)).join(' ') : errText(r.error, r.detail);
      render(); window.scrollTo(0, 0); return;
    }
    const d = draft.date;
    U.y = +d.slice(0, 4); U.m = +d.slice(5, 7); U.d = +d.slice(8, 10);
    U.note = r.already ? '이미 저장된 영수증이에요.' : `${r.year}년 시트 ${r.start}~${r.start + r.count - 1}행에 저장했어요.`;
    let driveMsg = '';
    if (U.driveFileId) {
      try {
        const dStr = (draft.date || '').replace(/-/g, '');
        const mStr = (draft.merchant || '영수증').replace(/[/\\?%*:|"<>]/g, '_');
        const aStr = draft.amount ? `${draft.amount}원` : '';
        const newName = `${dStr}_${mStr}${aStr ? '_' + aStr : ''}.jpg`;
        await renameDriveFile(U.driveFileId, newName);
        driveMsg = ` (드라이브 '${newName}' 업데이트 완료)`;
      } catch (err) {
        console.warn('Drive rename failed:', err);
      }
      U.driveFileId = null;
    } else if (U.photoUrl) {
      try {
        const driveRes = await uploadReceiptToDrive({
          date: draft.date,
          merchant: draft.merchant || '영수증',
          amount: draft.amount,
          dataUrl: U.photoUrl
        });
        if (driveRes?.fileName) {
          driveMsg = ` (드라이브 '${driveRes.fileName}' 저장 완료)`;
        }
      } catch (err) {
        console.warn('Drive upload failed:', err);
      }
    }
    U.note += driveMsg;
    U.draft = null; U.photoUrl = ''; U.saving = false; U.is = {};
    await showCalendar(true);
  } catch (e) {
    U.saving = false; U.error = `저장하지 못했어요: ${e.message}. 다시 누르면 이어서 저장해요(중복 없이).`; render();
  }
}

async function saveEditTx() {
  const tx = U.editingTx;
  if (!tx || U.saving) return;

  const merchant = (tx.merchant || '').trim();
  const memo = (tx.memo || '').trim();
  const amount = Math.round(Number(tx.amount || 0));
  const cat = (tx.cat || '').replace(/ 외 \d+$/, '').trim();
  const pay = (tx.pay || '').trim();

  if (!Number.isFinite(amount)) { // 0원·음수도 허용(예: 친구에게 현금으로 돌려받은 경우)
    U.error = '금액을 확인해 주세요.';
    render(); return;
  }
  if (!cat) {
    U.error = '카테고리를 선택해 주세요.';
    render(); return;
  }
  if (!pay) {
    U.error = '결제수단을 선택해 주세요.';
    render(); return;
  }

  const id = S.years[U.y];
  if (!id) {
    U.error = `${U.y}년 시트가 연결돼 있지 않아요.`;
    render(); return;
  }

  U.saving = true; U.error = ''; render();
  try {
    await getToken();
    const raw = tx.rawRows || [];
    let updatedRows = [];
    const m = U.m, d = U.d;
    const sub = fixSub(cat, tx.sub); // H열 소분류 (I열이 메모)
    const newFormula = validFormula({ formula: tx.formula, amount }) ? tx.formula : ''; // J열 계산식
    const firstRaw = raw.find(x => x.row[2] && !x.row[3]);
    const formula = nextJ(firstRaw?.row[9], newFormula); // J열의 다른 데이터는 보존
    const keepJ = i => raw[i]?.row[9] ?? '';

    if (raw.length === 2) {
      updatedRows = [
        [m, d, cat, '', amount, '', merchant, sub, memo, formula],
        [m, d, '', pay, '', amount, merchant, '', memo, keepJ(1)],
      ];
    } else if (raw.length === 1) {
      updatedRows = [
        [m, d, cat, pay, amount, amount, merchant, sub, memo, formula],
      ];
    } else {
      updatedRows = raw.map(x => {
        const row = [...x.row];
        while (row.length < 10) row.push('');
        return row;
      });
      const firstDebit = updatedRows.find(r => r[2] && !r[3]);
      if (firstDebit) {
        firstDebit[2] = cat;
        firstDebit[4] = amount;
        firstDebit[6] = merchant;
        firstDebit[7] = sub;
        firstDebit[8] = memo;
        firstDebit[9] = formula;
      }
      const payRow = updatedRows.find(r => !r[2] && r[3] && !CATS.includes(r[3]));
      if (payRow) {
        payRow[3] = pay;
        payRow[5] = amount;
        payRow[6] = merchant;
        payRow[8] = memo;
      }
    }

    await sheets.setValues(id, `${TX}!A${tx.startRow}:J${tx.endRow}`, updatedRows);

    let driveMsg = '';
    if (tx.photoUrl) {
      try {
        const driveRes = await uploadReceiptToDrive({
          date: `${U.y}-${String(U.m).padStart(2, '0')}-${String(U.d).padStart(2, '0')}`,
          merchant: merchant || cat,
          amount,
          dataUrl: tx.photoUrl
        });
        if (driveRes?.fileName) {
          driveMsg = ` (드라이브 '${driveRes.fileName}' 저장 완료)`;
        }
      } catch (err) {
        console.warn('Drive upload failed:', err);
      }
    }

    U.saving = false;
    U.editingTx = null;
    U.editModal = null;
    U.screen = 'cal';
    U.note = `${tx.startRow}~${tx.endRow}행 거래를 수정했어요.${driveMsg}`;
    await showCalendar(true);
  } catch (e) {
    U.saving = false;
    U.error = `수정하지 못했어요: ${e.message}`;
    render();
  }
}

async function deleteTx() {
  const tx = U.editingTx;
  if (!tx || U.saving) return;
  if (!confirm(`시트 ${tx.startRow}~${tx.endRow}행의 이 지출 내역(${tx.merchant || tx.cat}, ${fmt(tx.amount)}원)을 완전히 삭제할까요?\n삭제 후에는 복구할 수 없습니다.`)) return;

  const id = S.years[U.y];
  if (!id) {
    U.error = `${U.y}년 시트가 연결돼 있지 않아요.`;
    render(); return;
  }

  U.saving = true; U.error = ''; render();
  try {
    await getToken();
    await sheets.deleteRows(id, '1.Transaction', tx.startRow, tx.endRow);
    U.saving = false;
    U.editingTx = null;
    U.screen = 'cal';
    U.note = `${tx.startRow}~${tx.endRow}행 지출을 삭제했어요.`;
    await showCalendar(true);
  } catch (e) {
    U.saving = false;
    U.error = `삭제하지 못했어요: ${e.message}`;
    render();
  }
}

// ---------- 이벤트 ----------
$photo.addEventListener('change', async () => {
  const f = $photo.files[0];
  $photo.value = '';
  if (!f) return;
  if (U.kind === 'txPhoto') {
    if (U.editingTx) {
      U.editingTx.photoUrl = await shrink(f);
      render();
    }
  } else {
    (U.kind === 'toss' ? onTossPhoto : onPhoto)(f);
  }
});

$app.addEventListener('click', async e => {
  const t = e.target.closest('[data-act],[data-day],[data-d2],[data-sday],[data-tab],[data-sv],[data-sub],[data-subrow],[data-recat]');
  if (!t) return;
  if (t.dataset.recat) {
    const d = t.dataset;
    U.recat = { rowNums: d.recat.split(',').map(Number), cat: d.rcat, sub: d.rsub || '', pickCat: d.rcat, pickSub: d.rsub || '', day: +d.rday, amount: +d.ramt, memo: d.rmemo, busy: false, error: '' };
    render(); return;
  }
  if (t.dataset.act === 'recatClose') { if (U.recat && !U.recat.busy && (e.target === t || t.tagName === 'BUTTON')) { U.recat = null; render(); } return; }
  if (t.dataset.act === 'recatPick' && U.recat && !U.recat.busy) { // 계정을 고르면 소분류 목록이 그 계정 것으로 바뀐다
    const r = U.recat; r.pickCat = t.dataset.val;
    r.pickSub = canon(r.pickCat) === canon(r.cat) ? r.sub : '';
    render(); return;
  }
  if (t.dataset.act === 'recatSub' && U.recat && !U.recat.busy) { U.recat.pickSub = t.dataset.val; render(); return; }
  if (t.dataset.act === 'recatApply' && U.recat) { recatApply(U.recat.pickCat, U.recat.pickSub); return; }
  if (t.dataset.sv) { U.sview = t.dataset.sv; render(); return; }
  if (t.dataset.sub) { U.subOpen = U.subOpen === t.dataset.sub ? '' : t.dataset.sub; U.subRow = ''; render(); return; }
  if (t.dataset.subrow) { U.subRow = U.subRow === t.dataset.subrow ? '' : t.dataset.subrow; render(); return; }
  if (t.dataset.tab) {
    const tab = t.dataset.tab;
    if (tab === U.screen) return;
    if (tab === 'cal') showCalendar(); else if (tab === 'cal2') showCal2(); else if (tab === 'stmt') showStatement(); else { U.screen = 'settings'; render(); }
    return;
  }
  if (t.dataset.sday) {
    const tt = today(), isCur = +tt.slice(0, 4) === U.y && +tt.slice(5, 7) === U.m;
    if (isCur && +t.dataset.sday > +tt.slice(8, 10)) return;
    U.sday = +t.dataset.sday; U.subRow = ''; render(); return; }
  if (t.dataset.d2) { U.c2d = +t.dataset.d2; render(); return; }
  if (t.dataset.act === 'c2editClose') { if (U.c2edit && !U.c2edit.busy && (e.target === t || t.tagName === 'BUTTON')) { U.c2edit = null; render(); } return; }
  if (t.dataset.day) { U.d = +t.dataset.day; U.note = ''; render(); return; }
  const act = t.dataset.act;
  if (U.saving && act !== 'save') return;
  if (act === 'sprev' || act === 'snext' || act === 'yprev' || act === 'ynext') {
    if (act === 'yprev' || act === 'ynext') U.y += act === 'yprev' ? -1 : 1;
    else { U.m += act === 'sprev' ? -1 : 1; if (U.m < 1) { U.m = 12; U.y--; } if (U.m > 12) { U.m = 1; U.y++; } }
    U.d = 1; U.note = ''; showStatement();
  } else if (act === 'sreload') showStatement(true);
  else if (act === 'c2reload') showCal2(true);
  else if (act === 'c2prev' || act === 'c2next') {
    U.c2m += act === 'c2prev' ? -1 : 1;
    if (U.c2m < 1) { U.c2m = 12; U.c2y--; } if (U.c2m > 12) { U.c2m = 1; U.c2y++; }
    U.c2inv = false; showCal2();
  }
  else if (act === 'c2inv') { U.c2inv = !U.c2inv; render(); }
  else if (act === 'c2edit') { U.c2edit = { busy: false, error: '' }; render(); setTimeout(() => document.getElementById('c2Input')?.select(), 50); }
  else if (act === 'c2editSave') saveSalary();
  else if (act === 'editBudget') { U.screen = 'budget'; U.error = ''; render(); window.scrollTo(0, 0); }
  else if (act === 'budgetBack') showStatement();
  else if (act === 'saveBudget') saveBudget();
  else if (act === 'prev' || act === 'next') {
    U.m += act === 'prev' ? -1 : 1;
    if (U.m < 1) { U.m = 12; U.y--; } if (U.m > 12) { U.m = 1; U.y++; }
    U.d = 1; U.note = ''; showCalendar();
  } else if (act === 'reload') showCalendar(true);
  else if (act === 'settings') { U.screen = 'settings'; render(); }
  else if (act === 'openEditTx') {
    const idx = +t.dataset.i;
    if (U.dayList && U.dayList[idx]) {
      U.editingTx = { ...U.dayList[idx] };
      U.screen = 'editTx';
      U.error = '';
      render();
      window.scrollTo(0, 0);
    }
  } else if (act === 'closeEditTx') {
    U.editingTx = null;
    U.editModal = null;
    U.screen = 'cal';
    U.error = '';
    render();
  } else if (act === 'saveEditTx') {
    saveEditTx();
  } else if (act === 'deleteTx') {
    deleteTx();
  } else if (act === 'takeTxPhoto') {
    U.kind = 'txPhoto';
    $photo.click();
  } else if (act === 'editTxModal') {
    U.editModal = t.dataset.modal;
    render();
    setTimeout(() => document.getElementById('modalInput')?.focus(), 50);
  } else if (act === 'closeModal') {
    if (e.target.classList.contains('sheet-backdrop') || e.target.dataset.act === 'closeModal') {
      U.editModal = null;
      render();
    }
  } else if (act === 'selectModalCat') {
    if (U.editingTx) { U.editingTx.cat = t.dataset.val; U.editingTx.sub = fixSub(t.dataset.val, U.editingTx.sub); }
    U.editModal = null;
    render();
  } else if (act === 'selectModalPay') {
    if (U.editingTx) U.editingTx.pay = t.dataset.val;
    U.editModal = null;
    render();
  } else if (act === 'applyModal') {
    const modalType = t.dataset.modal;
    const val = document.getElementById('modalInput')?.value;
    if (U.editingTx) {
      if (modalType === 'amount') {
        const r = evalAmount(val || '');
        if (!r.ok) {
          const pv = document.getElementById('amtPreview');
          if (pv) { pv.textContent = '계산식을 확인해 주세요.'; pv.classList.add('neg'); }
          return;
        }
        U.editingTx.amount = r.value;
        U.editingTx.formula = r.plain ? '' : String(val).trim();
      } else if (modalType === 'memo') {
        U.editingTx.memo = (val || '').trim();
      } else if (modalType === 'merchant') {
        U.editingTx.merchant = (val || '').trim();
      }
    }
    U.editModal = null;
    render();
  } else if (act === 'amtOp') {
    const inp = document.getElementById('modalInput');
    if (inp) {
      const a = inp.selectionStart ?? inp.value.length, b = inp.selectionEnd ?? a;
      inp.value = inp.value.slice(0, a) + t.dataset.op + inp.value.slice(b);
      inp.focus(); inp.setSelectionRange(a + 1, a + 1);
      inp.dispatchEvent(new Event('input', { bubbles: true }));
    }
  } else if (act === 'toggleCounted') {
    if (U.editingTx) {
      const chk = document.getElementById('countedToggle')?.checked ?? true;
      U.editingTx.counted = chk;
    }
  } else if (act === 'confirmModal') {
    U.confirmModal = t.dataset.modal;
    render();
    setTimeout(() => document.getElementById('confirmModalInput')?.focus(), 50);
  } else if (act === 'closeConfirmModal') {
    if (e.target.classList.contains('sheet-backdrop') || e.target.dataset.act === 'closeConfirmModal') {
      U.confirmModal = null;
      render();
    }
  } else if (act === 'selectConfirmCat') {
    const cat = t.dataset.val;
    if (U.draft && U.draft.items[0]) {
      U.draft.items[0].cat = cat;
      U.draft.items[0].sub = fixSub(cat, U.draft.items[0].sub);
      U.draft.items[0].unsure = false;
    }
    U.confirmModal = null;
    render();
    updateStatus();
  } else if (act === 'selectConfirmPay') {
    const pay = t.dataset.val;
    if (U.draft) {
      U.draft.pay = pay;
      U.draft.payUnsure = false;
    }
    U.confirmModal = null;
    render();
    updateStatus();
  } else if (act === 'applyConfirmModal') {
    const modalType = t.dataset.modal;
    const val = document.getElementById('confirmModalInput')?.value;
    if (U.draft) {
      if (modalType === 'amount') {
        const num = Math.round(Number(val || 0));
        U.draft.amount = num;
        if (U.draft.items.length === 1) U.draft.items[0].amt = num;
      } else if (modalType === 'memo') {
        U.draft.memo = (val || '').trim();
      } else if (modalType === 'merchant') {
        U.draft.merchant = (val || '').trim();
        if (U.draft.items.length === 1 && !U.draft.items[0].name) U.draft.items[0].name = U.draft.merchant;
      } else if (modalType === 'date') {
        if (val) U.draft.date = val;
      }
    }
    U.confirmModal = null;
    render();
    updateStatus();
  } else if (act === 'toggleConfirmItems') {
    U.showItems = !U.showItems;
    render();
  } else if (act === 'toggleConfirmCounted') {
    if (U.draft) {
      const chk = document.getElementById('confirmCountedToggle')?.checked ?? true;
      U.draft.counted = chk;
    }
  }
  else if (act === 'back') { if (U.draft) { U.screen = 'confirm'; U.error = ''; render(); } else showCalendar(); }
  else if (act === 'cancel') {
    if (txStore.get(U.clientId)?.status === 'pending') txStore.del(U.clientId);
    U.list?.forEach(x => { if (txStore.get(x.id)?.status === 'pending') txStore.del(x.id); });
    U.draft = null; U.list = null; U.photoUrl = ''; U.error = ''; U.answer = ''; showCalendar();
  }
  else if (act === 'shootReceipt') {
    U.kind = 'receipt';
    $photo.click();
  } else if (act === 'pasteScreen') {
    U.screen = 'paste';
    U.error = '';
    render();
  } else if (act === 'shoot') {
    if (!ready()) { U.screen = 'settings'; render(); return; }
    // capture를 빼면 휴대폰이 카메라·사진 보관함 중 고르게 해 준다.
    if (hasKey()) { U.kind = 'receipt'; $photo.click(); } else { U.screen = 'paste'; U.error = ''; render(); }
  } else if (act === 'sms') {
    if (!ready()) { U.screen = 'settings'; render(); return; }
    U.screen = 'paste'; U.error = ''; render();
  } else if (act === 'shootToss') {
    if (!ready()) { U.screen = 'settings'; render(); return; }
    U.kind = 'toss'; $photo.click();
  } else if (act === 'copyPrompt') {
    navigator.clipboard.writeText((t.dataset.p === 'toss' ? tossPrompt : chatPrompt)(CATS)).then(() => { t.textContent = '복사했어요 ✓'; }, () => alert('복사하지 못했어요.'));
  } else if (act === 'loadAnswer') onAnswer(document.getElementById('answer').value);
  else if (act === 'manual') {
    U.clientId = crypto.randomUUID(); U.saving = false; U.error = ''; U.answer = ''; U.photoUrl = '';
    U.draft = emptyDraft(); toConfirm();
  } else if (act === 'login') {
    try { await getToken(true); } catch (err) { alert(err.message); }
    U.screen === 'settings' ? render() : U.screen === 'stmt' ? showStatement(true) : showCalendar(true);
  } else if (act === 'addItem') { U.draft.items.push({ name: '', amt: 0, disc: 0, cat: '', unsure: true }); render(); }
  else if (act === 'delItem') { U.draft.items.splice(+t.dataset.i, 1); render(); }
  else if (act === 'save') save();
  else if (act === 'saveList') saveList();
  else if (act === 'addYear') {
    const y = int(document.getElementById('newYear').value), id = sheetId(document.getElementById('newSheet').value);
    if (y >= 2000 && id) { S.years[y] = id; keep('ledger.settings', S); U.rows = {}; U.is = {}; render(); }
  } else if (act === 'pickYear') {
    // 고른 파일만 앱이 열 수 있다(drive.file). 연도는 그 줄의 연도, 없으면 입력칸.
    const y = int(t.dataset.y || document.getElementById('newYear').value);
    const apiKey = (document.getElementById('pickerKey')?.value || S.pickerKey || '').trim();
    if (y < 2000) { alert('연도를 먼저 넣어 주세요.'); return; }
    if (!apiKey) { alert('아래 "Google API 키 (파일 고르기용)"를 먼저 넣어 주세요.'); return; }
    try {
      const f = await pickSheet({ apiKey, appId: GOOGLE_CLIENT_ID.split('-')[0] });
      if (!f) return;
      S.pickerKey = apiKey; S.years[y] = f.id; keep('ledger.settings', S); U.rows = {}; U.is = {}; render();
    } catch (err) { alert(err.message); }
  } else if (act === 'delYear') { delete S.years[t.dataset.y]; keep('ledger.settings', S); render(); }
  else if (act === 'saveSettings') {
    // + 연도 추가를 안 누르고 저장해도 입력한 시트를 연결한다.
    const y = int(document.getElementById('newYear').value), id = sheetId(document.getElementById('newSheet').value);
    if (y >= 2000 && id) { S.years[y] = id; U.rows = {}; U.is = {}; }
    S.geminiKey = document.getElementById('geminiKey').value.trim();
    S.apiKey = document.getElementById('apiKey').value.trim();
    S.pickerKey = document.getElementById('pickerKey').value.trim();
    S.pays = document.getElementById('pays').value.split('\n').map(s => s.trim()).filter(Boolean);
    keep('ledger.settings', S);
    if (U.draft) { U.screen = 'confirm'; U.error = ''; render(); } else showCalendar(true);
  }
});

function onField(e) {
  const t = e.target, d = U.draft;
  if (t.dataset.tx && U.list) {
    const x = U.list[+t.dataset.tx], k = t.dataset.k;
    x[k] = k === 'on' ? t.checked : k === 'amount' ? int(t.value) : t.value;
    if (k === 'cat') { x.sub = fixSub(x.cat, x.sub); if (e.type === 'change') { render(); return; } }
    if (k === 'on' && t.checked) x.force = true; // 중복으로 보여도 직접 켠 거래는 저장한다
    if (k === 'pay' && e.type === 'change') {
      // 같은 결제수단 표기는 기억하고, 이 목록의 빈 칸에도 채운다.
      if (x.payText && x.pay) { S.payMap[payKey(x.payText)] = x.pay; keep('ledger.settings', S); }
      U.list.forEach(y => { if (!y.pay && payKey(y.payText) === payKey(x.payText)) y.pay = x.pay; });
      render(); return;
    }
    t.closest('.item').classList.toggle('unsure', txBad(x));
    updateListFoot(); return;
  }
  if (t.dataset.etsub && U.editingTx) { U.editingTx.sub = t.value; return; }
  if (t.id === 'c2Input') { const pv = document.getElementById('c2Preview'); if (pv) pv.textContent = amountPreview(t.value); return; }
  if (t.id === 'c2Start') { if (e.type === 'input') c2LiveTarget(t.value, t.selectionStart ?? t.value.length); return; } // 저장은 입력을 멈춘 뒤·칸을 벗어날 때(change는 다시 그릴 때도 떠서 쓰지 않음)
  if (t.id === 'modalInput' && U.editModal === 'amount') { // 금액 계산식 미리보기
    const pv = document.getElementById('amtPreview');
    if (pv) { pv.textContent = amountPreview(t.value, true); pv.classList.remove('neg'); }
    return;
  }
  if (!d) return;
  if (t.dataset.f) {
    const k = t.dataset.f;
    d[k] = k === 'coupon' || k === 'amount' ? int(t.value) : t.value;
    if (k === 'amount' && d.items.length === 1 && (!d.items[0].amt || d.items[0].amt === 0)) {
      d.items[0].amt = int(t.value);
      const amtInput = document.querySelector('input[data-it="0"][data-k="amt"]');
      if (amtInput) amtInput.value = t.value;
    }
    if (k === 'merchant' && d.items.length === 1 && !d.items[0].name) {
      d.items[0].name = t.value;
      const nameInput = document.querySelector('input[data-it="0"][data-k="name"]');
      if (nameInput) nameInput.value = t.value;
    }
    if (k === 'pay') { d.payUnsure = false; t.classList.toggle('unsure', !t.value); }
  } else if (t.dataset.it) {
    const it = d.items[+t.dataset.it], k = t.dataset.k;
    it[k] = k === 'amt' || k === 'disc' ? int(t.value) : t.value;
    if (k === 'cat') {
      it.unsure = false; it.sub = fixSub(it.cat, it.sub);
      if (e.type === 'change') { render(); return; } // 소분류 목록이 카테고리마다 달라 다시 그린다
      t.classList.toggle('unsure', !t.value); t.closest('.item').classList.remove('unsure');
    }
  }
  updateStatus();
}
// iOS Safari는 select·date에서 input 이벤트를 안 낼 때가 있어 change도 듣는다.
$app.addEventListener('input', onField);
$app.addEventListener('change', onField);
$app.addEventListener('focusout', e => { if (e.target.id === 'c2Start' && U.c2tTimer && !U.c2tRendering && document.activeElement?.id !== 'c2Start') c2SaveTarget(); }); // 입력칸을 벗어나면 바로 저장
$app.addEventListener('keydown', e => {
  if (e.key === 'Enter' && (e.target.id === 'modalInput' || e.target.id === 'confirmModalInput')) {
    e.preventDefault();
    const btn = document.querySelector('button[data-act="applyModal"], button[data-act="applyConfirmModal"]');
    if (btn) btn.click();
  }
});

// ---------- 시작 ----------
onRetryNotice(e => { if (U.saving && U.screen === 'list' && U.list) { U.savePhase = `연결이 불안정해요 — ${Math.round(e.ms / 1000)}초 뒤 다시 시도 (${e.n}/${e.of})`; updateListFoot(); } });
(async () => {
  if (GOOGLE_CLIENT_ID) { try { await initGoogle(GOOGLE_CLIENT_ID); } catch (e) { U.error = e.message; } }
  if (!ready()) { U.screen = 'settings'; render(); return; }
  const p = txStore.pending();
  if (p) {
    [U.clientId, { draft: U.draft }] = p;
    U.screen = 'confirm';
    U.error = '저장이 끝났는지 확인하지 못한 영수증이에요. 저장을 누르면 시트를 확인해 중복 없이 마무리해요. ✕를 누르면 이 기록을 지워요.';
    render(); return;
  }
  showCalendar();
})();
