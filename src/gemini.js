// Gemini generateContent 이미지 인식. 정적 페이지라 SDK 대신 fetch로 직접 부른다. claude.js와 같은 모양.
export const GEMINI_MODEL = 'gemini-3.5-flash-lite'; // 2.5-flash-lite는 신규 사용자 제공 종료(404)
const BASE = 'https://generativelanguage.googleapis.com/v1beta/models';

export function geminiRequest(b64, apiKey, prompt, schema) {
  return { url: `${BASE}/${GEMINI_MODEL}:generateContent`, init: {
    method: 'POST',
    headers: { 'x-goog-api-key': apiKey, 'content-type': 'application/json' },
    body: JSON.stringify({
      contents: [{ parts: [{ inline_data: { mime_type: 'image/jpeg', data: b64 } }, { text: prompt }] }],
      generationConfig: { responseMimeType: 'application/json', responseJsonSchema: schema },
    }),
  } };
}

export function parseGemini(status, body) {
  if (status < 200 || status >= 300) return { ok: false, error: `HTTP_${status}: ${body?.error?.message || ''}`.trim() };
  const c = body?.candidates?.[0];
  if (!c) return { ok: false, error: 'REFUSAL' }; // 안전 필터로 막히면 candidates 없이 promptFeedback만 온다
  if (c.finishReason === 'MAX_TOKENS') return { ok: false, error: 'TRUNCATED' };
  if (c.finishReason && c.finishReason !== 'STOP') return { ok: false, error: 'REFUSAL' };
  const text = (c.content?.parts || []).filter(p => !p.thought && typeof p.text === 'string').map(p => p.text).join('');
  try { return { ok: true, json: JSON.parse(text) }; } catch { return { ok: false, error: 'BAD_JSON' }; }
}

export async function recognize(b64, apiKey, prompt, schema, fetchFn = fetch) {
  const { url, init } = geminiRequest(b64, apiKey, prompt, schema);
  try {
    const res = await fetchFn(url, init);
    return parseGemini(res.status, await res.json().catch(() => ({})));
  } catch (e) {
    return { ok: false, error: `NETWORK: ${e.message}` };
  }
}
