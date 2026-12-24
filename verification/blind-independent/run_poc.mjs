// 用 Node 模擬網站流程跑 POC 模組，並與 answer.mjs 的答案比對
// 用法：node run_poc.mjs blindA.csv
import { readFileSync, writeFileSync } from 'node:fs';
import { compute } from './answer.mjs';
const J = '../../app/js/';
const { parseCsv, fmtDate } = await import(J + 'parse.js');
const { cleanRows } = await import(J + 'clean.js');
const { defaultCutoff, computeReport, buildEntities } = await import(J + 'calc.js');
const { buildPseudonyms } = await import(J + 'pseudo.js');
const { buildHandoffTables, collectRawValues, leakCheck, renderHandoff } = await import(J + 'handoff.js');

export function runPoc(text) {
  const cleaned = cleanRows(parseCsv(text));
  if (!cleaned.ok) return { error: cleaned.error };
  const entities = buildEntities(cleaned.records);
  const allRows = [...cleaned.records, ...cleaned.pending.map((p) => p.rec)];
  const rawValues = [...new Set(allRows.flatMap((r) => Object.values(r.raw).map((v) => String(v).trim())))];
  const raw = collectRawValues(cleaned.records, cleaned.pending);
  const pseudo = buildPseudonyms(entities, cleaned.records, rawValues, raw.texts);
  const cutoff = defaultCutoff(cleaned.records, cleaned.pending);
  const report = computeReport(cleaned.records, cutoff);
  const tables = buildHandoffTables(report, pseudo, cleaned.pending);
  const lc = leakCheck(tables, raw);
  const handoff = lc.blocked ? null : renderHandoff(tables, report);
  return { cleaned, entities, pseudo, cutoff, report, tables, lc, handoff };
}

const f = process.argv[2];
if (f) {
  const text = readFileSync(f, 'utf8');
  const ans = compute(text);
  const p = runPoc(text);
  const out = []; const say = (...a) => out.push(a.join(' '));
  const r2 = (x) => Math.round(x * 100) / 100;
  const eq = (a, b) => (a === b ? '一致' : '★不一致');
  say('檔案', f);
  say('基準日', ans.baseDate, fmtDate(p.cutoff), eq(ans.baseDate, fmtDate(p.cutoff)));
  say('有效列', ans.validRows, p.report.inScopeCount, eq(ans.validRows, p.report.inScopeCount));
  say('待處理', JSON.stringify(ans.pending.map((x) => x.line)), JSON.stringify(p.cleaned.pending.map((x) => x.line)), eq(JSON.stringify(ans.pending.map((x) => x.line)), JSON.stringify(p.cleaned.pending.map((x) => x.line))));
  p.cleaned.pending.forEach((x) => say('  POC 待處理', x.line, x.orderNo, x.reasons.join('；')));
  say('客戶數', ans.customerCount, p.report.byEntity.size, eq(ans.customerCount, p.report.byEntity.size));
  for (const k of Object.keys(ans.company)) {
    const a = ans.company[k], t = p.report.total[k];
    const pm = t.margin === null ? '不適用' : r2(t.margin * 100);
    say('全公司', k, `收入 ${a.revenue}/${r2(t.rev)}`, `成本 ${a.cost}/${r2(t.cost)}`, `毛利率 ${a.marginPct}/${pm}`, eq(`${a.revenue}|${a.cost}|${a.marginPct}`, `${r2(t.rev)}|${r2(t.cost)}|${pm}`));
  }
  // 客戶逐月
  let custDiff = 0, custCells = 0;
  for (const c of ans.customers) {
    const e = p.report.byEntity.get(c.taxId);
    for (const [k, v] of Object.entries(c.byMonth)) {
      if (!v) { if (e?.m[k]) { custDiff++; say('  客戶月多出', c.taxId, k); } continue; }
      custCells++;
      const pv = e?.m[k];
      const pm = !pv ? 'missing' : pv.margin === null ? '不適用' : r2(pv.margin * 100);
      if (!pv || r2(pv.rev) !== v.revenue || pm !== v.marginPct) { custDiff++; say('  客戶月差異', c.taxId, k, `我: 收入${v.revenue} 毛利率${v.marginPct}`, `POC: 收入${pv && r2(pv.rev)} 毛利率${pm}`); }
    }
  }
  say('客戶逐月格數', custCells, '差異', custDiff);
  // 逾期
  const po = [...p.report.overdue.values()].map((o) => ({ taxId: o.ubn, lines: o.lines, orders: o.orders.size, amount: r2(o.amount), maxDays: o.maxDays }));
  const key = (o) => `${o.taxId}|${o.lines}|${o.orders}|${o.amount}|${o.maxDays}`;
  const as = ans.overdue.map(key).sort(), ps = po.map(key).sort();
  say('逾期客戶', ans.overdue.length, po.length, eq(as.join(), ps.join()));
  as.filter((x) => !ps.includes(x)).forEach((x) => say('  只在我', x)); ps.filter((x) => !as.includes(x)).forEach((x) => say('  只在POC', x));
  // 低於成本
  const ab = ans.belowCost.map((b) => `${b.line}|${b.lossByPrice}`).sort(), pb = p.report.belowCost.map((b) => `${b.rec.line}|${r2(b.loss)}`).sort();
  say('低於成本列', ab.length, pb.length, eq(ab.join(), pb.join()));
  ab.filter((x) => !pb.includes(x)).forEach((x) => say('  只在我', x)); pb.filter((x) => !ab.includes(x)).forEach((x) => say('  只在POC', x));
  // 毛利異常（我：≥10pp 或負；POC：≥5pp 或負）
  const myFlags = ans.customers.flatMap((c) => c.myAnomalyFlags.map((fl) => `${c.taxId}|${fl}`));
  say('毛利異常 我(≥10pp/負/收入零)', myFlags.length, ' POC(≥5pp/負)', p.report.flags.length);
  const pf = new Set(p.report.flags.map((x) => `${x.ubn}|${x.month}`));
  for (const fl of myFlags) { const [u, rest] = fl.split('|'); const m = rest.slice(0, 7); say('  我的旗標', fl, pf.has(`${u}|${m}`) ? 'POC 有' : 'POC 無'); }
  say('外洩自檢', JSON.stringify(p.lc));
  writeFileSync(f.replace(/\.csv$/, '.handoff.txt'), p.handoff ?? '(blocked)');
  writeFileSync(f.replace(/\.csv$/, '.compare.txt'), out.join('\n'));
  console.log(out.join('\n'));
}
