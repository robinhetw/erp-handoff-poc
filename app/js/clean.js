// 欄位對應與清洗：把 CSV 列轉成乾淨的紀錄，無法計算的列放進「待處理」
import { parseNumber, parseDate } from './parse.js';
import { COLUMNS } from './config.js';

/**
 * @param {string[][]} table parseCsv 的結果（含欄名列）
 * @returns {{ ok: boolean, error?: string, records: object[], pending: object[], warnings: object }}
 */
export function cleanRows(table) {
  if (!table.length) return { ok: false, error: '檔案是空的，請確認選對了 ERP 匯出檔。', records: [], pending: [], warnings: {} };
  const header = table[0].map((h) => h.replace(/^\uFEFF/, '').trim());
  const missing = COLUMNS.filter((c) => !header.includes(c.label));
  if (missing.length) {
    return {
      ok: false,
      error: `欄位對不上：找不到「${missing.map((c) => c.label).join('、')}」。請確認是 ERP「訂單明細」匯出檔（共 ${COLUMNS.length} 欄，第一列為欄名）。`,
      records: [], pending: [], warnings: {},
    };
  }
  const idx = Object.fromEntries(COLUMNS.map((c) => [c.key, header.indexOf(c.label)]));
  const records = [];
  const pending = [];
  const warnings = { amountMismatch: [], dueMissing: [], ubnPadded: [] };

  // 本檔多數列的欄數（眾數），但至少等於欄名數
  const lenCount = new Map();
  for (const r of table.slice(1)) lenCount.set(r.length, (lenCount.get(r.length) || 0) + 1);
  const modeLen = [...lenCount.entries()].sort((x, y) => y[1] - x[1])[0]?.[0] ?? header.length;
  const normalLen = Math.max(header.length, modeLen);
  table.slice(1).forEach((cells, i) => {
    const line = i + 2; // 檔案中的列號（含欄名列）
    const raw = Object.fromEntries(COLUMNS.map((c) => [c.key, (cells[idx[c.key]] ?? '')]));
    // Excel 會把統編前導零去掉（01234567 → 1234567）：純數字且少於 8 碼時補回 0
    if (/^\d{5,7}$/.test(String(raw.ubn).trim())) {
      const from = String(raw.ubn).trim();
      raw.ubn = from.padStart(8, '0');
      warnings.ubnPadded.push({ line: i + 2, from, to: raw.ubn }); // 本機提示：可能是 Excel 去掉前導零，也可能是少打一碼
    }
    const t = (k) => String(raw[k]).trim();
    const rec = {
      line,
      raw,
      date: parseDate(raw.date),
      orderNo: t('orderNo'),
      code: t('code'),
      name: t('name'),
      ubn: t('ubn'),
      contact: t('contact'),
      phone: t('phone'),
      email: t('email'),
      address: t('address'),
      rep: t('rep'),
      sku: t('sku'),
      pname: t('pname'),
      qty: parseNumber(raw.qty),
      unit: t('unit'),
      priceRaw: parseNumber(raw.price),
      cost: parseNumber(raw.cost),
      amount: parseNumber(raw.amount),
      due: parseDate(raw.due),
      paid: parseDate(raw.paid),
      note: String(raw.note),
    };

    const reasons = [];
    // 欄數：少欄（匯出程式省略列尾空白欄）視為空白。多欄時，若整份檔案大多數列都多一欄（列尾逗號），屬正常格式；
    // 只有「比大多數列還多」或「多出的欄有內容」才代表這一列錯位（例如地址有未加引號的逗號），不能靜默接受
    if (cells.length > normalLen || cells.slice(header.length).some((c) => String(c).trim() !== '')) reasons.push(`欄數不符（${cells.length} 欄，本檔一般為 ${normalLen} 欄；可能有未加引號的逗號，欄位已錯位）`);
    if (rec.ubn === '') reasons.push('統編空白，無法合併法人');
    if (rec.date === null) reasons.push('單據日期空白');
    else if (Number.isNaN(rec.date)) reasons.push('單據日期無法辨識');
    if (rec.qty === null || Number.isNaN(rec.qty)) reasons.push('數量空白或無法辨識');
    if (rec.amount === null || Number.isNaN(rec.amount)) reasons.push('未稅金額空白或無法辨識');
    if (rec.cost === null || Number.isNaN(rec.cost)) reasons.push('單位成本空白或無法辨識');
    if (Number.isNaN(rec.priceRaw)) reasons.push('單價無法辨識');
    if (Number.isNaN(rec.paid)) reasons.push('收款日期無法辨識（不猜是否已收）');

    // 單價：有值用單價；空白用 未稅金額÷數量 回推；數量為零無法回推
    rec.price = null;
    rec.priceSource = 'field';
    if (rec.priceRaw !== null && !Number.isNaN(rec.priceRaw)) rec.price = rec.priceRaw;
    else if (rec.priceRaw === null) {
      if (typeof rec.qty === 'number' && rec.qty !== 0 && typeof rec.amount === 'number' && !Number.isNaN(rec.amount)) {
        rec.price = rec.amount / rec.qty;
        rec.priceSource = 'derived';
      } else if (rec.qty === 0) reasons.push('數量為零且單價空白，無法回推單價');
    }

    if (reasons.length) { pending.push({ line, orderNo: rec.orderNo, reasons, rec }); return; }

    if (rec.priceSource === 'field' && Math.abs(rec.qty * rec.price - rec.amount) > 0.5) warnings.amountMismatch.push(rec);
    if (rec.due === null || Number.isNaN(rec.due)) { rec.due = null; warnings.dueMissing.push(rec); }
    records.push(rec);
  });

  return { ok: true, records, pending, warnings };
}
