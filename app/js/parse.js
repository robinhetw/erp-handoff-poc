// CSV 解析與欄位正規化（純函式，瀏覽器與 Node 共用）

/** 解析 CSV 文字：支援 BOM、引號內逗號／換行、"" 跳脫、CRLF。回傳二維陣列。 */
export function parseCsv(text) {
  const s = String(text).replace(/^\uFEFF/, '');
  const rows = [];
  let row = [];
  let cell = '';
  let inQuote = false;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (inQuote) {
      if (ch === '"') {
        if (s[i + 1] === '"') { cell += '"'; i++; } else inQuote = false;
      } else cell += ch;
    } else if (ch === '"') inQuote = true;
    else if (ch === ',') { row.push(cell); cell = ''; }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && s[i + 1] === '\n') i++;
      row.push(cell); rows.push(row); row = []; cell = '';
    } else cell += ch;
  }
  if (cell !== '' || row.length) { row.push(cell); rows.push(row); }
  // 去掉完全空白的列（例如檔尾空行）
  return rows.filter((r) => r.some((c) => c.trim() !== ''));
}

/** 全形數字、全形負號、全形小數點、全形逗號轉半形 */
export function toHalfWidth(v) {
  return String(v ?? '')
    .replace(/[０-９]/g, (d) => String.fromCharCode(d.charCodeAt(0) - 0xfee0))
    .replace(/[－−]/g, '-')
    .replace(/[．]/g, '.')
    .replace(/[，]/g, ',')
    .replace(/[Ａ-Ｚａ-ｚ]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0));
}

/** 數字欄位：去空白、全形轉半形、去千分位。空白回傳 null；無法辨識回傳 NaN。 */
export function parseNumber(v) {
  // 去掉幣別符號與「元」（NT$1,234、$1,234、1,234元）
  const s = toHalfWidth(v).trim().replace(/^(NT\$|NTD|\$)\s*/i, '').replace(/\s*元$/, '').replace(/,/g, '');
  if (s === '') return null;
  if (!/^-?\d+(\.\d+)?$/.test(s)) return NaN;
  return Number(s);
}

/**
 * 日期欄位：支援西元 2026/07/03 與民國 115/07/03（也接受 - . 分隔、年月日、8 碼／7 碼連寫、結尾時間）。
 * 回傳 UTC 午夜的毫秒數；空白回傳 null；無法辨識回傳 NaN。
 */
export function parseDate(v) {
  // 去掉 ERP 常附帶的時間（「2026/09/05 00:00:00」「…T00:00:00」）
  let s = toHalfWidth(v).trim().replace(/[ T](上午|下午)?\s*\d{1,2}:\d{2}(:\d{2})?(\s*(AM|PM))?$/i, '').trim();
  if (s === '') return null;
  s = s.replace(/^(\d{2,4})年(\d{1,2})月(\d{1,2})日$/, '$1/$2/$3'); // 115年8月2日、2026年8月2日
  s = s.replace(/^(\d{3,4})(\d{2})(\d{2})$/, '$1/$2/$3'); // 20260802、1150802（民國 7 碼）
  const m = s.match(/^(\d{2,4})[/.-](\d{1,2})[/.-](\d{1,2})$/);
  if (!m) return NaN;
  if (m[1].length === 2) return NaN; // 兩位數年份無法分辨民國或西元（26 是民國 26 年還是 2026？）→ 不猜
  let y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  if (m[1].length === 3) y += 1911; // 三位數＝民國年
  if (y < 1990 || y > 2100) return NaN; // 1899 這類 Excel 預設值或打錯的年份 → 無法辨識，不猜
  const t = Date.UTC(y, mo - 1, d);
  const dt = new Date(t);
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d) return NaN;
  return t;
}

export const DAY = 86400000;
export const pad2 = (n) => String(n).padStart(2, '0');
export const fmtDate = (t) => { const d = new Date(t); return `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())}`; };
export const monthKey = (t) => { const d = new Date(t); return `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}`; };
/** 某日所在月份的最後一天（UTC 毫秒） */
export const endOfMonth = (t) => { const d = new Date(t); return Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0); };
