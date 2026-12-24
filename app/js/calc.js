// 月結計算（純函式）。口徑依題目「月結計算口徑」與 docs/02-data-handling.md。
import { DAY, monthKey, endOfMonth } from './parse.js';
import { RULES } from './config.js';

/** 預設結帳基準日：所有可辨識單據日期中最晚者所在月份的最後一天 */
export function defaultCutoff(records, pending = []) {
  const dates = [...records.map((r) => r.date), ...pending.map((p) => p.rec.date)].filter((t) => typeof t === 'number' && !Number.isNaN(t));
  if (!dates.length) return null;
  return endOfMonth(Math.max(...dates));
}

/** 毛利率：收入 ≤ 0 時為 null（顯示「不適用」） */
export const marginOf = (rev, cost) => (rev > 0 ? (rev - cost) / rev : null);

/** 依法人（統編）彙整名稱與客戶代號 */
export function buildEntities(records) {
  const map = new Map();
  for (const r of records) {
    let e = map.get(r.ubn);
    if (!e) { e = { ubn: r.ubn, names: new Map(), codes: new Set(), totalRevenue: 0 }; map.set(r.ubn, e); }
    const n = e.names.get(r.name) || { count: 0, last: -Infinity };
    n.count++; n.last = Math.max(n.last, r.date);
    e.names.set(r.name, n);
    if (r.code) e.codes.add(r.code);
    e.totalRevenue += r.amount; // 代號排序用：整檔、不受基準日影響
  }
  for (const e of map.values()) {
    // 顯示名稱：出現次數最多；同次數取最新單據日期
    e.displayName = [...e.names.entries()].sort((a, b) => b[1].count - a[1].count || b[1].last - a[1].last)[0][0];
  }
  return map;
}

/**
 * 計算月結報表。
 * @param {object[]} records cleanRows 的 records
 * @param {number} cutoff 結帳基準日（UTC 毫秒）
 */
// 一列明細的「單位金額」上限：單價、單位成本，以及實際每單位金額 |未稅金額 ÷ 數量|（數量 0 時用 |未稅金額|）。
// V2 第 6 輪：未稅金額 ≠ 數量×單價時，只看單價欄會讓取整單位太小，交集仍可夾出實際每單位金額。
export const lineUnit = (r) => Math.max(Math.abs(r.price || 0), Math.abs(r.cost || 0),
  Math.abs(r.qty ? (r.amount || 0) / r.qty : (r.amount || 0)));

export function computeReport(records, cutoff) {
  const inScope = records.filter((r) => r.date <= cutoff);
  const months = [...new Set(inScope.map((r) => monthKey(r.date)))].sort();

  // 全公司與各法人逐月
  const total = {};
  const byEntity = new Map();
  for (const r of inScope) {
    const k = monthKey(r.date);
    const lineCost = r.qty * r.cost;
    // maxUnit：該月相關明細的最高單價／單位成本，交接包取整單位不小於它的位數（V2 第 5 輪：單價高於取整單位時，多月份區間交集能夾出單價）
    const unit = lineUnit(r);
    total[k] = total[k] || { rev: 0, cost: 0, maxUnit: 0 };
    total[k].rev += r.amount; total[k].cost += lineCost; total[k].maxUnit = Math.max(total[k].maxUnit, unit);
    let e = byEntity.get(r.ubn);
    if (!e) { e = { ubn: r.ubn, m: {} }; byEntity.set(r.ubn, e); }
    const c = e.m[k] || (e.m[k] = { rev: 0, cost: 0, shipLines: 0, returnLines: 0, maxUnit: 0 });
    c.rev += r.amount; c.cost += lineCost; c.maxUnit = Math.max(c.maxUnit, unit);
    if (r.qty > 0) c.shipLines++; else if (r.qty < 0) c.returnLines++;
  }
  for (const k of Object.keys(total)) total[k].margin = marginOf(total[k].rev, total[k].cost);
  for (const e of byEntity.values()) {
    months.forEach((k, i) => {
      const c = e.m[k];
      if (!c) return;
      c.margin = marginOf(c.rev, c.cost);
      c.effective = c.shipLines - c.returnLines; // 有效筆數：出貨列 − 退貨列
      const prev = i > 0 ? e.m[months[i - 1]] : null;
      c.prevMargin = prev ? marginOf(prev.rev, prev.cost) : null;
      c.changePp = c.margin !== null && c.prevMargin !== null ? (c.margin - c.prevMargin) * 100 : null;
    });
  }

  // 毛利異常（決策 D）：較前月降 ≥ 5pp（兩月收入皆 > 0），或當月毛利率為負（收入 > 0）
  const flags = [];
  for (const e of byEntity.values()) {
    for (const k of months) {
      const c = e.m[k];
      if (!c || c.margin === null) continue;
      const why = [];
      if (c.changePp !== null && -c.changePp >= RULES.marginDropPp - 1e-9) why.push(`較前月降 ${(-c.changePp).toFixed(1)} 個百分點`);
      if (c.margin < 0) why.push('當月毛利率為負');
      if (why.length) flags.push({ ubn: e.ubn, month: k, margin: c.margin, changePp: c.changePp, why });
    }
  }

  // 逾期（決策 F：筆數以訂單計；只計正數應收；收款空白或晚於基準日視為未收；到期日早於基準日）
  const overdue = new Map();
  const overdueLines = [];
  for (const r of inScope) {
    if (!(r.amount > 0) || r.due === null) continue;
    const unpaid = r.paid === null || r.paid > cutoff;
    if (!unpaid || !(r.due < cutoff)) continue;
    const days = Math.round((cutoff - r.due) / DAY);
    overdueLines.push({ rec: r, days });
    let o = overdue.get(r.ubn);
    if (!o) { o = { ubn: r.ubn, orders: new Set(), lines: 0, amount: 0, maxDays: 0, maxUnit: 0 }; overdue.set(r.ubn, o); }
    o.orders.add(r.orderNo); o.lines++; o.amount += r.amount; o.maxDays = Math.max(o.maxDays, days); o.maxUnit = Math.max(o.maxUnit, lineUnit(r));
  }

  // 低於成本：單價（含回推）< 單位成本；只看出貨列；以明細列計
  const belowCost = inScope.filter((r) => r.qty > 0 && r.price < r.cost)
    .map((r) => ({ rec: r, loss: r.qty * (r.cost - r.price) }));

  return { cutoff, months, total, byEntity, flags, overdue, overdueLines, belowCost, inScopeCount: inScope.length };
}
