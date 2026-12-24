// 獨立答案計算（只依題目「輸入規格」與「月結計算口徑」）
// 用法：node answer.mjs blindA.csv  → 輸出 blindA.answer.json
import { readFileSync, writeFileSync } from 'node:fs';

export function parseCsv(text) {
  if (text.charCodeAt(0) === 0xFEFF) text = text.slice(1);
  const rows = []; let row = [], f = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (q) {
      if (ch === '"') { if (text[i + 1] === '"') { f += '"'; i++; } else q = false; } else f += ch;
    } else if (ch === '"') q = true;
    else if (ch === ',') { row.push(f); f = ''; }
    else if (ch === '\n' || ch === '\r') { if (ch === '\r' && text[i + 1] === '\n') i++; row.push(f); rows.push(row); row = []; f = ''; }
    else f += ch;
  }
  if (f !== '' || row.length) { row.push(f); rows.push(row); }
  return rows.filter((r) => r.some((v) => v !== ''));
}
const half = (s) => s.replace(/[０-９]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xFEE0)).replace(/．/g, '.').replace(/－/g, '-');
const num = (s) => { s = half(String(s ?? '').trim()).replace(/,/g, ''); if (s === '') return null; const n = Number(s); return Number.isFinite(n) ? n : NaN; };
function date(s) {
  const m = half(String(s ?? '').trim()).match(/^(\d{2,4})[\/-](\d{1,2})[\/-](\d{1,2})$/);
  if (!m) return null; let y = +m[1]; if (y < 1911) y += 1911;
  return Date.UTC(y, +m[2] - 1, +m[3]);
}
const DAY = 86400000;
const ym = (t) => new Date(t).toISOString().slice(0, 7);
const isoD = (t) => new Date(t).toISOString().slice(0, 10);
const r2 = (x) => Math.round(x * 100) / 100;
const pct = (rev, cost) => (rev === 0 ? '不適用' : r2(((rev - cost) / rev) * 100));

export function compute(text, baseOverride) {
  const [hdr, ...body] = parseCsv(text);
  const H = Object.fromEntries(hdr.map((h, i) => [h.trim(), i]));
  const g = (r, k) => (r[H[k]] ?? '').trim();
  const recs = body.map((r, i) => {
    const qty = num(g(r, '數量')), amount = num(g(r, '未稅金額')), cost = num(g(r, '單位成本')), price0 = num(g(r, '單價'));
    const rec = { line: i + 2, date: date(g(r, '單據日期')), order: g(r, '訂單單號'), code: g(r, '客戶代號'), name: g(r, '客戶名稱'), taxId: g(r, '統一編號'), sales: g(r, '業務員'), qty, amount, cost, price0, due: date(g(r, '帳款到期日')), receipt: date(g(r, '收款日期')), raw: r };
    const reasons = [];
    if (rec.date == null) reasons.push('單據日期空白或無法解析');
    if (!rec.taxId) reasons.push('統一編號空白');
    if (qty == null || Number.isNaN(qty)) reasons.push('數量空白');
    if (amount == null || Number.isNaN(amount)) reasons.push('未稅金額空白');
    if (cost == null || Number.isNaN(cost)) reasons.push('單位成本空白');
    let price = price0;
    if (price == null) { if (qty === 0) reasons.push('數量為零且單價空白，無法回推'); else if (qty != null && amount != null) price = amount / qty; }
    rec.price = price; rec.reasons = reasons;
    return rec;
  });
  const maxDate = Math.max(...recs.filter((x) => x.date != null).map((x) => x.date));
  const md = new Date(maxDate);
  const base = baseOverride ?? Date.UTC(md.getUTCFullYear(), md.getUTCMonth() + 1, 0);
  const inScope = recs.filter((x) => x.date == null || x.date <= base);
  const pending = inScope.filter((x) => x.reasons.length);
  const valid = inScope.filter((x) => !x.reasons.length);

  // 全公司逐月
  const agg = (list) => { const m = {}; for (const x of list) { const k = ym(x.date); (m[k] ??= { rev: 0, cost: 0 }); m[k].rev += x.amount; m[k].cost += x.qty * x.cost; } return Object.fromEntries(Object.keys(m).sort().map((k) => [k, { revenue: r2(m[k].rev), cost: r2(m[k].cost), gp: r2(m[k].rev - m[k].cost), marginPct: pct(m[k].rev, m[k].cost) }])); };
  const company = agg(valid);
  // 替代口徑：只有統編空白（其餘欄位齊全）的列也算進全公司
  const onlyTax = pending.filter((x) => x.reasons.length === 1 && x.reasons[0] === '統一編號空白');
  const companyInclTaxBlank = agg([...valid, ...onlyTax]);

  // 客戶（依統編）逐月
  const months = Object.keys(company);
  const custs = {};
  for (const x of valid) {
    const c = (custs[x.taxId] ??= { taxId: x.taxId, codes: new Set(), names: new Set(), m: {} });
    c.codes.add(x.code); c.names.add(x.name);
    const k = ym(x.date); (c.m[k] ??= { rev: 0, cost: 0 }); c.m[k].rev += x.amount; c.m[k].cost += x.qty * x.cost;
  }
  const customers = Object.values(custs).sort((a, b) => a.taxId.localeCompare(b.taxId)).map((c) => {
    const byMonth = {}; let prev = null; const flags = [];
    for (const k of months) {
      const v = c.m[k];
      if (!v) { byMonth[k] = null; prev = null; continue; }
      const mp = pct(v.rev, v.cost);
      const change = typeof mp === 'number' && typeof prev === 'number' ? r2(mp - prev) : null;
      byMonth[k] = { revenue: r2(v.rev), cost: r2(v.cost), marginPct: mp, changePp: change };
      if (typeof mp === 'number' && mp < 0) flags.push(`${k} 負毛利`);
      if (change != null && change <= -10) flags.push(`${k} 較前月下滑 ${-change}pp`);
      if (mp === '不適用') flags.push(`${k} 收入為零`);
      prev = mp;
    }
    return { taxId: c.taxId, codes: [...c.codes], names: [...c.names].map((s) => s.trim()), byMonth, myAnomalyFlags: flags };
  });

  // 逾期（逐明細判斷，再依客戶彙總）
  const odRows = valid.filter((x) => x.amount > 0 && x.due != null && x.due < base && (x.receipt == null || x.receipt > base));
  const od = {};
  for (const x of odRows) {
    const o = (od[x.taxId] ??= { taxId: x.taxId, lines: 0, orders: new Set(), amount: 0, maxDays: 0 });
    o.lines++; o.orders.add(x.order); o.amount += x.amount; o.maxDays = Math.max(o.maxDays, Math.round((base - x.due) / DAY));
  }
  const overdue = Object.values(od).sort((a, b) => b.amount - a.amount).map((o) => ({ taxId: o.taxId, lines: o.lines, orders: o.orders.size, amount: r2(o.amount), maxDays: o.maxDays }));

  // 低於成本
  const below = valid.filter((x) => x.qty > 0 && x.price < x.cost).map((x) => ({ line: x.line, order: x.order, taxId: x.taxId, sales: x.sales, date: isoD(x.date), qty: x.qty, unitPrice: r2(x.price), priceBackComputed: x.price0 == null, unitCost: x.cost, lossByPrice: r2((x.cost - x.price) * x.qty), lossByAmount: r2(x.qty * x.cost - x.amount) }));
  const bySales = {}; for (const b of below) { (bySales[b.sales] ??= { count: 0, loss: 0 }); bySales[b.sales].count++; bySales[b.sales].loss = r2(bySales[b.sales].loss + b.lossByPrice); }

  return {
    rowsTotal: recs.length, baseDate: isoD(base), maxDocDate: isoD(maxDate), rowsInScope: inScope.length, validRows: valid.length,
    pending: pending.map((x) => ({ line: x.line, order: x.order, reasons: x.reasons })),
    company, companyInclTaxBlank, customerCount: customers.length, customers,
    overdue, overdueTotals: { customers: overdue.length, lines: odRows.length, orders: new Set(odRows.map((x) => x.order)).size, amount: r2(odRows.reduce((s, x) => s + x.amount, 0)) },
    belowCost: below, belowCostBySales: bySales, belowCostTotalLossByPrice: r2(below.reduce((s, b) => s + b.lossByPrice, 0)),
  };
}

if (process.argv[2]) {
  const f = process.argv[2];
  const ans = compute(readFileSync(f, 'utf8'));
  writeFileSync(f.replace(/\.csv$/, '.answer.json'), JSON.stringify(ans, null, 2));
  console.log(f, 'base', ans.baseDate, 'valid', ans.validRows, 'pending', ans.pending.length, 'custs', ans.customerCount, 'overdue', JSON.stringify(ans.overdueTotals), 'below', ans.belowCost.length);
  console.log(JSON.stringify(ans.company));
}
