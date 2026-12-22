// 假名化：同統編 → 同客戶代號；業務員 → 業務代號。對照表只存在呼叫端的記憶體。

const LETTERS = 'XYZQWJKVHG';
const CUSTOMER_PREFIXES = ['C', ...[...LETTERS].map((a) => `C${a}`), ...[...LETTERS].flatMap((a) => [...LETTERS].map((b) => `C${a}${b}`))];
const REP_PREFIXES = ['S', ...[...LETTERS].map((a) => `S${a}`), ...[...LETTERS].flatMap((a) => [...LETTERS].map((b) => `S${a}${b}`))];

/**
 * 挑一個不與原始值衝突的前綴：代號字串不得等於任何原始值，也不得是任何原始值的子字串。
 * （反方向「原始值是代號的子字串」，例如原始值 001 ⊂ C001，無法避免，交給自檢的長度規則處理）
 */
function pickPrefix(prefixes, codesFor, rawValues, leakTexts) {
  for (const p of prefixes) {
    const codes = codesFor(p);
    // 雙向：原始值含代號（C0012 ⊃ C001），或代號含「會被自檢比對的原始值」（CX001 ⊃ 品號 X001）
    const clash = codes.some((c) => rawValues.some((v) => v.includes(c)) || leakTexts.some((v) => c.includes(v)));
    if (!clash) return p;
  }
  throw new Error('上傳檔裡的文字和所有候選代號都衝突，無法安全產生代號。請確認檔案內容是否異常。');
}

/**
 * @param {Map} entities buildEntities 的結果（含 totalRevenue）
 * @param {object[]} records 有效紀錄（業務員排序用）
 * @param {string[]} rawValues 上傳檔所有文字欄位的原始值（已 trim）
 * @param {string[]} leakTexts 外洩自檢會比對的文字（collectRawValues().texts，含備註片段）；代號不得包含其中任何一個
 */
export function buildPseudonyms(entities, records, rawValues, leakTexts = []) {
  const raw = rawValues.filter((v) => v.length >= 2);
  // 客戶：整檔總收入由高到低；同收入依統編由小到大
  const ents = [...entities.values()].sort((a, b) => b.totalRevenue - a.totalRevenue || a.ubn.localeCompare(b.ubn));
  const cw = Math.max(3, String(ents.length).length);
  const cPrefix = pickPrefix(CUSTOMER_PREFIXES, (p) => ents.map((_, i) => p + String(i + 1).padStart(cw, '0')), raw, leakTexts);

  // 業務員：依收入排序；空白業務員為 00（未指定）
  const repRev = new Map();
  for (const r of records) repRev.set(r.rep, (repRev.get(r.rep) || 0) + r.amount);
  const reps = [...repRev.keys()].filter((k) => k !== '').sort((a, b) => repRev.get(b) - repRev.get(a) || a.localeCompare(b));
  const rw = Math.max(2, String(reps.length).length);
  const sPrefix = pickPrefix(REP_PREFIXES, (p) => [...reps.map((_, i) => p + String(i + 1).padStart(rw, '0')), p + '0'.repeat(rw)], raw, leakTexts);

  const customerByUbn = new Map();
  const byCode = new Map(); // 代號 → { kind, label }
  ents.forEach((e, i) => {
    const code = cPrefix + String(i + 1).padStart(cw, '0');
    customerByUbn.set(e.ubn, code);
    byCode.set(code, { kind: 'customer', label: e.displayName, ubn: e.ubn });
  });
  const repByName = new Map();
  reps.forEach((name, i) => {
    const code = sPrefix + String(i + 1).padStart(rw, '0');
    repByName.set(name, code);
    byCode.set(code, { kind: 'rep', label: name });
  });
  if (repRev.has('')) {
    const code = sPrefix + '0'.repeat(rw);
    repByName.set('', code);
    byCode.set(code, { kind: 'rep', label: '（未指定業務員）' });
  }
  // 還原時辨識「長得像代號」的字串（含不存在的代號）
  // 還原時抓「長得像代號」的字串：只認這次實際使用的前綴（避免 SUS304、SKU001 被誤抓）、大小寫不分、2–5 位數；
  // 不在對照表裡的（例如 C0050）會提示「交接包裡沒有」
  const codePattern = new RegExp(`(?<![A-Za-z0-9])(?:${cPrefix}|${sPrefix})\\d{2,5}(?![A-Za-z0-9])`, 'gi');
  return { customerByUbn, repByName, byCode, codePattern, cPrefix, sPrefix };
}
