// 貼回還原：把 AI 回覆中的代號換成真實名稱。只回傳片段陣列，畫面用 textContent 呈現（不用 innerHTML）。
import { toHalfWidth } from './parse.js';

/**
 * @param {string} text AI 回覆
 * @param {{ byCode: Map, codePattern: RegExp }} pseudo
 * @returns {{ segments: {text:string, code?:string, label?:string, unknown?:boolean}[], restored: number, unknown: string[] }}
 */
export function restoreText(input, pseudo) {
  const text = String(input);
  // 只在「比對用的副本」做全形轉半形（Ｃ００５ → C005）；全形轉半形是一對一字元，位置不變，輸出仍取原文（保留中文逗號等標點）
  const norm = toHalfWidth(text);
  const segments = [];
  const unknown = new Set();
  let restored = 0;
  let last = 0;
  const re = new RegExp(pseudo.codePattern.source, 'gi');
  for (const m of norm.matchAll(re)) {
    if (m.index > last) segments.push({ text: text.slice(last, m.index) });
    const hit = pseudo.byCode.get(m[0].toUpperCase());
    const orig = text.slice(m.index, m.index + m[0].length);
    if (hit) { segments.push({ text: hit.label, code: orig, label: hit.label }); restored++; }
    else { segments.push({ text: orig, code: orig, unknown: true }); unknown.add(orig); }
    last = m.index + m[0].length;
  }
  if (last < text.length) segments.push({ text: text.slice(last) });
  return { segments, restored, unknown: [...unknown] };
}
