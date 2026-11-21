// 영수증 1건 저장. 같은 clientId는 몇 번 불러도 시트에 한 번만 들어간다.
import { toRows, check } from './ledger.js';
import { lastDataRow, rangeEnd } from './sheet.js';

export const TX = "'1.Transaction'";
export const IS_CELL = "'3. Income Statement'!E33";

// 시트는 서식 때문에 H에 앞 공백을 붙이거나 빈 H를 빼고 돌려줄 수 있어 trim해서 비교한다.
const cellText = v => String(v ?? '').trim();
const same = (a, b) => a.length === b.length &&
  a.every((r, i) => b[i].every((v, k) => cellText(v) === cellText((r || [])[k])));

export async function saveReceipt({ draft, clientId, sheets, store, yearIds, pays }) {
  const bad = check(draft, pays);
  if (bad.length) return { ok: false, error: 'INVALID', detail: bad };
  const year = Number(draft.date.slice(0, 4));
  const id = yearIds[year];
  if (!id) return { ok: false, error: 'YEAR_FILE_MISSING', detail: year };

  const rows = toRows(draft), count = rows.length;
  const rec = store.get(clientId);
  if (rec && rec.status === 'done') return { ok: true, year: rec.year, start: rec.start, count: rec.count, already: true };

  const write = async start => {
    const end = start + count - 1;
    store.set(clientId, { status: 'pending', year, start, count, draft });
    await sheets.setValues(id, `${TX}!A${start}:H${end}`, rows);
    store.set(clientId, { status: 'done', year, start, count });
    return { ok: true, year, start, count, already: false };
  };

  // 끝났는지 모르는 이전 저장: 그때 쓴 연도 파일·자리를 본다. 비어 있으면 처음부터 다시.
  if (rec && rec.status === 'pending') {
    const prevId = yearIds[rec.year];
    const got = prevId ? await sheets.getValues(prevId, `${TX}!A${rec.start}:H${rec.start + rec.count - 1}`) : [];
    // F열은 미리 채워진 수식(값 0)이 있으니 빈 줄 판정에서 뺀다.
    const empty = got.every(r => !r || r.every((v, k) => k === 5 || v === '' || v == null));
    if (!empty) {
      if (rec.year === year && same(got, rows)) {
        store.set(clientId, { status: 'done', year, start: rec.start, count });
        return { ok: true, year, start: rec.start, count, already: true };
      }
      return { ok: false, error: 'PENDING_CONFLICT', detail: rec.start };
    }
  }

  const limit = rangeEnd(await sheets.getFormula(id, IS_CELL));
  if (!limit) return { ok: false, error: 'IS_RANGE_UNKNOWN' };
  const start = lastDataRow(await sheets.getValues(id, `${TX}!A1:G${limit}`)) + 1;
  if (start + count - 1 > limit) return { ok: false, error: 'SHEET_RANGE_EXCEEDED', detail: limit };
  return write(start);
}

// F열은 미리 채워진 수식(값 0)이 있으니 빈 줄 판정에서 뺀다.
const emptyRows = got => got.every(r => !r || r.every((v, k) => k === 5 || v === '' || v == null));

// 여러 건(토스 캡처)을 저장한다. 연도 파일마다 수식·시트를 한 번만 읽고 한 번에 쓴다
// (건마다 읽으면 Sheets API 분당 읽기 한도 60회에 걸린다).
// 반환 saved = 이미 끝났거나 이번에 끝난 clientId 전부. 실패하면 { ok:false, error, detail, id, saved }.
export async function saveMany({ items, sheets, store, yearIds, pays, onPhase = () => {} }) {
  const saved = [];
  const fail = (error, detail, id) => ({ ok: false, error, detail, id, saved });
  for (const { draft, clientId } of items) {
    const bad = check(draft, pays);
    if (bad.length) return fail('INVALID', bad, clientId);
  }
  const todo = [];
  for (const it of items) {
    const rec = store.get(it.clientId);
    if (rec && rec.status === 'done') { saved.push(it.clientId); continue; }
    const year = Number(it.draft.date.slice(0, 4));
    if (!yearIds[year]) return fail('YEAR_FILE_MISSING', year, it.clientId);
    todo.push({ ...it, year, rows: toRows(it.draft), rec });
  }

  // 끝났는지 모르는 이전 저장: 연도 파일마다 한 번만 읽어 건별로 판정한다. 비어 있으면 아래에서 다시 쓴다.
  const pend = {};
  todo.filter(t => t.rec && t.rec.status === 'pending').forEach(t => (pend[t.rec.year] ||= []).push(t));
  for (const y in pend) {
    const list = pend[y], id = yearIds[y];
    onPhase('recover');
    const lo = Math.min(...list.map(t => t.rec.start)), hi = Math.max(...list.map(t => t.rec.start + t.rec.count - 1));
    const got = id ? await sheets.getValues(id, `${TX}!A${lo}:H${hi}`) : [];
    for (const t of list) {
      const part = got.slice(t.rec.start - lo, t.rec.start - lo + t.rec.count);
      if (emptyRows(part)) continue;
      if (t.rec.year === t.year && same(part, t.rows)) {
        store.set(t.clientId, { status: 'done', year: t.year, start: t.rec.start, count: t.rows.length });
        saved.push(t.clientId); t.recovered = true; continue;
      }
      return fail('PENDING_CONFLICT', t.rec.start, t.clientId);
    }
  }

  const groups = {};
  todo.filter(t => !t.recovered).forEach(t => (groups[t.year] ||= []).push(t));
  for (const y in groups) {
    const id = yearIds[y], g = groups[y];
    onPhase('range');
    const limit = rangeEnd(await sheets.getFormula(id, IS_CELL));
    if (!limit) return fail('IS_RANGE_UNKNOWN', undefined, g[0].clientId);
    onPhase('read');
    let start = lastDataRow(await sheets.getValues(id, `${TX}!A1:G${limit}`)) + 1;
    const first = start, end = start + g.reduce((a, t) => a + t.rows.length, 0) - 1;
    if (end > limit) return fail('SHEET_RANGE_EXCEEDED', limit, g[0].clientId);
    g.forEach(t => {
      t.start = start; start += t.rows.length;
      store.set(t.clientId, { status: 'pending', year: Number(y), start: t.start, count: t.rows.length, draft: t.draft });
    });
    onPhase('write');
    await sheets.setValues(id, `${TX}!A${first}:H${end}`, g.flatMap(t => t.rows));
    g.forEach(t => {
      store.set(t.clientId, { status: 'done', year: Number(y), start: t.start, count: t.rows.length });
      saved.push(t.clientId);
    });
  }
  return { ok: true, saved };
}
