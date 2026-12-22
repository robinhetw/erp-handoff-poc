/**
 * V1 階段 3：盲測。
 * - 用其他 seed 產生資料與答案檔，網站程式算出的數字逐項比對答案檔（答案檔由產生器獨立計算）。
 * - 用格式變體（欄位順序、多餘欄位、換行、BOM、空白列、欄名空白、資料量放大）確認不壞、不算錯。
 * 產生的檔案放系統暫存目錄，不進 repo（可用 seed 重現）。
 */
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const { pathToFileURL } = require('url');

const SEEDS = [7, 31415, 99];

async function loadApp(root) {
  const m = (f) => import(pathToFileURL(path.join(root, 'app', 'js', f)).href);
  const [parse, clean, calc, pseudo, handoff] = await Promise.all(['parse.js', 'clean.js', 'calc.js', 'pseudo.js', 'handoff.js'].map(m));
  return (text) => {
    const cleaned = clean.cleanRows(parse.parseCsv(text));
    if (!cleaned.ok) return { error: cleaned.error };
    const cutoff = calc.defaultCutoff(cleaned.records, cleaned.pending);
    const report = calc.computeReport(cleaned.records, cutoff);
    const entities = calc.buildEntities(cleaned.records);
    const allRows = [...cleaned.records, ...cleaned.pending.map((p) => p.rec)];
    const rawValues = [...new Set(allRows.flatMap((r) => Object.values(r.raw).map((v) => String(v).trim())))];
    const raw = handoff.collectRawValues(cleaned.records, cleaned.pending);
    const ps = pseudo.buildPseudonyms(entities, cleaned.records, rawValues, raw.texts);
    const tables = handoff.buildHandoffTables(report, ps, cleaned.pending);
    const lc = handoff.leakCheck(tables, raw);
    return { cleaned, report, lc, text: handoff.renderHandoff(tables, report), allRows, cutoffStr: parse.fmtDate(cutoff) };
  };
}

/** 從答案檔取出某個 ### 小節的表格列（去掉表頭與分隔線） */
function section(md, title) {
  const start = md.indexOf(`### ${title}`);
  if (start < 0) return null;
  const body = md.slice(start).split('\n').slice(1);
  const rows = [];
  for (const line of body) {
    if (line.startsWith('### ') || line.startsWith('## ')) break;
    if (line.startsWith('|') && !/^\|[-| ]+\|$/.test(line)) rows.push(line.split('|').slice(1, -1).map((c) => c.trim()));
  }
  return rows.slice(1); // 去掉表頭
}
const num = (s) => Number(String(s).replace(/,/g, ''));
const ubnOf = (s) => (String(s).match(/（(\d{8})）/) || [])[1];

function compareWithKey(ctx, label, r, md) {
  // 全公司逐月
  const tot = section(md, '全公司逐月') || [];
  const okTot = tot.length === r.report.months.length && tot.every(([m, rev, cost]) => {
    const t = r.report.total[m];
    return t && Math.round(t.rev) === num(rev) && Math.round(t.cost) === num(cost);
  });
  ctx.check(`${label}：全公司逐月收入、成本與答案檔一致（${tot.length} 個月）`, okTot);
  // 毛利異常
  const flags = (md.split('### 毛利異常')[1] || '').split('\n### ')[0].split('\n').filter((l) => /^\| .*（\d{8}）/.test(l))
    .map((l) => { const c = l.split('|').slice(1, -1).map((x) => x.trim()); return `${ubnOf(c[0])}|${c[1]}`; }).sort();
  const got = r.report.flags.map((f) => `${f.ubn}|${f.month}`).sort();
  ctx.check(`${label}：毛利異常完全一致（${flags.length} 筆）`, JSON.stringify(flags) === JSON.stringify(got), `答案 ${flags.length}、網站 ${got.length}`);
  // 逾期
  const od = section(md, '逾期帳款（依客戶）') || [];
  const okOd = od.length === r.report.overdue.size && od.every(([c, orders, lines, amt, days]) => {
    const o = r.report.overdue.get(ubnOf(c));
    return o && o.orders.size === num(orders) && o.lines === num(lines) && Math.round(o.amount) === num(amt) && o.maxDays === num(days);
  });
  ctx.check(`${label}：逾期（訂單數、明細列、金額、天數）完全一致（${od.length} 家）`, okOd);
  // 低於成本、待處理
  const bc = Number((md.match(/### 低於成本訂單（(\d+) 筆）/) || [])[1]);
  ctx.check(`${label}：低於成本列數一致（${bc}）`, bc === r.report.belowCost.length, `網站 ${r.report.belowCost.length}`);
  const pd = Number((md.match(/### 待處理（(\d+) 筆/) || [])[1]);
  ctx.check(`${label}：待處理列數一致（${pd}）`, pd === r.cleaned.pending.length, `網站 ${r.cleaned.pending.length}`);
}

function checkHandoff(ctx, label, r) {
  ctx.check(`${label}：外洩自檢沒有誤擋，交接包可複製`, !r.lc.blocked && r.text.length > 0);
  const data = r.text.split('===資料開始===')[1] || '';
  const leaked = [];
  for (const row of r.allRows) {
    for (const k of ['name', 'ubn', 'contact', 'phone', 'email', 'address', 'orderNo', 'sku', 'pname', 'rep']) {
      const v = String(row.raw[k]).trim();
      if (v.length >= 4 && !/^\d{1,6}$/.test(v) && data.includes(v)) leaked.push(k);
    }
  }
  ctx.check(`${label}：交接包資料區不含任何原始識別文字`, leaked.length === 0, leaked.slice(0, 3).join(','));
}

exports.run = async function run(ctx) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'blind-'));
  const analyze = await loadApp(ctx.root);

  // ---- 1. 其他 seed：與答案檔逐項比對 ----
  for (const seed of SEEDS) {
    const csv = path.join(tmp, `blind-${seed}.csv`);
    const key = path.join(tmp, `blind-${seed}-key.md`);
    execFileSync(process.execPath, [path.join(ctx.root, 'scripts', 'generate-data.js'), '--seed', String(seed), '--out', csv, '--key', key], { cwd: ctx.root, stdio: 'ignore' });
    const r = analyze(fs.readFileSync(csv, 'utf8'));
    if (r.error) { ctx.check(`seed ${seed}：可讀取`, false, r.error); continue; }
    compareWithKey(ctx, `seed ${seed}`, r, fs.readFileSync(key, 'utf8'));
    checkHandoff(ctx, `seed ${seed}`, r);
  }

  // ---- 2. 格式變體（以範例檔為基礎），結果應與原檔相同 ----
  const sampleText = ctx.read('data/erp-sample.csv');
  const base = analyze(sampleText);
  const sig = (r) => (r.error ? r.error : JSON.stringify([r.report.months.map((m) => Math.round(r.report.total[m].rev)), r.report.flags.length, r.report.overdue.size, r.report.byEntity.size, r.report.belowCost.length, r.cleaned.pending.length, r.cutoffStr]));
  const { parseCsv } = await import(pathToFileURL(path.join(ctx.root, 'app', 'js', 'parse.js')).href);
  const table = parseCsv(sampleText);
  const toCsv = (rows, eol = '\r\n', bom = true) => (bom ? '\uFEFF' : '') + rows.map((r) => r.map((c) => (/[",\r\n]/.test(c) ? `"${c.replace(/"/g, '""')}"` : c)).join(',')).join(eol) + eol;
  const order = table[0].map((_, i) => i).reverse();
  const mapCols = (labels, fn) => { const idx = labels.map((l) => table[0].indexOf(l)); return table.map((r, i) => (i === 0 ? r : r.map((c, j) => (idx.includes(j) ? fn(c) : c)))); };
  const variants = {
    '欄位順序全部反轉': toCsv(table.map((r) => order.map((i) => r[i] ?? ''))),
    '多一個未知欄位「倉別」': toCsv(table.map((r, i) => [...r, i === 0 ? '倉別' : 'A01'])),
    'LF 換行且沒有 BOM': toCsv(table, '\n', false),
    '中間夾空白列': toCsv([table[0], ...table.slice(1).flatMap((r, i) => (i % 50 === 0 ? [r, r.map(() => '')] : [r]))]),
    '欄名前後有空白': toCsv([table[0].map((h) => ` ${h} `), ...table.slice(1)]),
    // 盲測 V2 指出的真實 ERP 格式
    '日期改成 8 碼連寫（20260802）': toCsv(mapCols(['單據日期', '帳款到期日', '收款日期'], (v) => v.replace(/^(\d{4})\/(\d{2})\/(\d{2})$/, '$1$2$3'))),
    '日期改成「2026年8月2日」': toCsv(mapCols(['單據日期', '帳款到期日', '收款日期'], (v) => v.replace(/^(\d{4})\/(\d{2})\/(\d{2})$/, (_, y, m, d) => `${y}年${+m}月${+d}日`))),
    '日期結尾帶「12:00:00 AM」': toCsv(mapCols(['單據日期'], (v) => (v ? `${v} 12:00:00 AM` : v))),
    '未稅金額加 NT$': toCsv(mapCols(['未稅金額'], (v) => (v && !v.startsWith('-') ? `NT$${v}` : v))),
    // 只有一部分列被去掉前導零（同一家公司出現兩種寫法），才會真的影響法人合併
    '統編被 Excel 去掉前導零（每隔一列）': toCsv(table.map((r, i) => (i % 2 === 1 ? r.map((c, j) => (j === table[0].indexOf('統一編號') ? c.replace(/^0+/, '') : c)) : r))),
  };
  for (const [name, text] of Object.entries(variants)) {
    const r = analyze(text);
    ctx.check(`格式變體「${name}」：結果與原檔相同`, sig(r) === sig(base), r.error || '');
  }

  // 缺欄位 → 明確錯誤，不當掉
  const missing = analyze(toCsv(table.map((r) => r.slice(0, -3))));
  ctx.check('格式變體「少了 3 個欄位」：顯示明確錯誤訊息，不當掉', !!missing.error && /欄位對不上/.test(missing.error), missing.error || '沒有錯誤');

  // 資料量放大 10 倍：可以在 3 秒內完成
  const big = toCsv([table[0], ...Array.from({ length: 10 }, () => table.slice(1)).flat()]);
  const t0 = Date.now();
  const rb = analyze(big);
  const ms = Date.now() - t0;
  ctx.check(`資料量放大 10 倍（${(table.length - 1) * 10} 列）：3 秒內完成且交接包可用`, !rb.error && !rb.lc.blocked && ms < 3000, `${ms} ms`);

  fs.rmSync(tmp, { recursive: true, force: true });
};
