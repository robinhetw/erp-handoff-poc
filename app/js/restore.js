// 貼回還原：把 AI 回覆中的代號換成真實名稱。只回傳片段陣列，畫面用 textContent 呈現（不用 innerHTML）。

/**
 * @param {string} text AI 回覆
 * @param {{ byCode: Map, codePattern: RegExp }} pseudo
 * @returns {{ segments: {text:string, code?:string, label?:string, unknown?:boolean}[], restored: number, unknown: string[] }}
 */
export function restoreText(text, pseudo) {
  const segments = [];
  const unknown = new Set();
  let restored = 0;
  let last = 0;
  const re = new RegExp(pseudo.codePattern.source, 'g');
  for (const m of String(text).matchAll(re)) {
    if (m.index > last) segments.push({ text: text.slice(last, m.index) });
    const hit = pseudo.byCode.get(m[0]);
    if (hit) { segments.push({ text: hit.label, code: m[0], label: hit.label }); restored++; }
    else { segments.push({ text: m[0], code: m[0], unknown: true }); unknown.add(m[0]); }
    last = m.index + m[0].length;
  }
  if (last < text.length) segments.push({ text: text.slice(last) });
  return { segments, restored, unknown: [...unknown] };
}
