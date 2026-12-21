// 自動化測試：口徑、假名化、交接包保護（含 V2 審查構造過的反例）、還原。
// 執行：cd app && node --test tests/
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { parseCsv, parseDate, parseNumber, fmtDate } from '../js/parse.js';
import { cleanRows } from '../js/clean.js';
import { defaultCutoff, computeReport, buildEntities } from '../js/calc.js';
import { buildPseudonyms } from '../js/pseudo.js';
import { buildHandoffTables, collectRawValues, leakCheck, renderHandoff } from '../js/handoff.js';
import { restoreText } from '../js/restore.js';
import { COLUMNS } from '../js/config.js';

// ---- 測試資料小工具：用物件寫列，自動補齊 20 欄 ----
const HEAD = COLUMNS.map((c) => c.label).join(',');
let seq = 0;
function row(o) {
  const d = {
    date: '2026/10/05', orderNo: `T${++seq}`, code: 'K01', name: '測試甲公司', ubn: '11111111', contact: '測試王先生',
    phone: '02-0000-0001', email: 'a@test.example', address: '測試市測試路1號', rep: '測試業務甲', sku: 'SKU-AAAA',
    pname: '測試螺栓', qty: 1, unit: 'PCS', price: 100, cost: 60, amount: undefined, due: '2026/11/30', paid: '2026/11/20', note: '',
  };
  const r = { ...d, ...o };
  if (r.amount === undefined) r.amount = r.price === '' ? '' : Math.round(Number(r.qty) * Number(r.price) * 100) / 100;
  return COLUMNS.map((c) => { const v = String(r[c.key]); return /[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v; }).join(',');
}
const csv = (rows) => [HEAD, ...rows].join('\r\n');
function pipeline(text, cutoffStr) {
  const cleaned = cleanRows(parseCsv(text));
  assert.ok(cleaned.ok, cleaned.error);
  const cutoff = cutoffStr ? parseDate(cutoffStr) : defaultCutoff(cleaned.records, cleaned.pending);
  const report = computeReport(cleaned.records, cutoff);
  const entities = buildEntities(cleaned.records);
  const allRows = [...cleaned.records, ...cleaned.pending.map((p) => p.rec)];
  const rawValues = [...new Set(allRows.flatMap((r) => Object.values(r.raw).map((v) => String(v).trim())))];
  const pseudo = buildPseudonyms(entities, cleaned.records, rawValues);
  const raw = collectRawValues(cleaned.records, cleaned.pending);
  const tables = buildHandoffTables(report, pseudo, cleaned.pending);
  const lc = leakCheck(tables, raw);
  const text2 = renderHandoff(tables, report);
  return { cleaned, report, entities, pseudo, raw, tables, lc, text: text2 };
}
const custRow = (p, ubn, month) => p.tables[1].rows.find((r) => r[0].v === p.pseudo.customerByUbn.get(ubn) && r[1].v === month);

// ---------------- 解析與清洗 ----------------
test('CSV：BOM、引號內逗號與換行、"" 跳脫', () => {
  const t = parseCsv('\uFEFFa,b\r\n"x,1","第一行\n第二行"\r\n"say ""hi""",2\r\n');
  assert.deepEqual(t, [['a', 'b'], ['x,1', '第一行\n第二行'], ['say "hi"', '2']]);
});
test('日期：西元、民國、無法辨識；數字：全形與千分位', () => {
  assert.equal(fmtDate(parseDate('115/07/03')), '2026-07-03');
  assert.equal(fmtDate(parseDate('2026-7-3')), '2026-07-03');
  assert.ok(Number.isNaN(parseDate('2026/02/30')));
  assert.ok(Number.isNaN(parseDate('七月三日')));
  assert.equal(parseNumber('１，２３４．５'), 1234.5);
  assert.equal(parseNumber(''), null);
});
test('清洗：缺必要欄位、統編空白、數量 0 且單價空白 → 待處理；單價空白 → 回推', () => {
  const c = cleanRows(parseCsv(csv([
    row({ cost: '' }), row({ ubn: '' }), row({ qty: 0, price: '', amount: 0 }), row({ price: '', qty: 4, amount: 300 }), row({ date: '亂寫' }),
  ])));
  assert.equal(c.pending.length, 4);
  assert.equal(c.records.length, 1);
  assert.equal(c.records[0].price, 75);
  assert.equal(c.records[0].priceSource, 'derived');
});
test('欄位對不上 → 明確錯誤訊息', () => {
  const c = cleanRows(parseCsv('日期,金額\n2026/1/1,5'));
  assert.equal(c.ok, false);
  assert.match(c.error, /欄位對不上/);
});

// ---------------- 計算口徑 ----------------
test('收入、成本、毛利率；退貨沖減；收入 ≤ 0 → 不適用', () => {
  const p = pipeline(csv([
    row({ qty: 10, price: 100, cost: 60 }), row({ qty: -2, price: 100, cost: 60 }),
    row({ ubn: '22222222', name: '測試乙', qty: -1, price: 50, cost: 30 }),
  ]));
  const k = '2026-10';
  assert.equal(p.report.total[k].rev, 750);
  assert.equal(p.report.total[k].cost, 450);
  assert.equal(p.report.byEntity.get('11111111').m[k].margin, 0.4);
  assert.equal(p.report.byEntity.get('22222222').m[k].margin, null);
});
test('逾期：收款晚於基準日視為未收、負數不算、到期日等於基準日不算、以訂單計', () => {
  const p = pipeline(csv([
    row({ orderNo: 'O1', due: '2026/10/31', paid: '2026/12/05' }), // 基準日後收款 → 逾期
    row({ orderNo: 'O1', due: '2026/10/31', paid: '2026/12/05', sku: 'SKU-BBBB' }), // 同訂單第 2 列
    row({ orderNo: 'O2', due: '2026/11/30', paid: '' }), // 到期日＝基準日 → 不算
    row({ orderNo: 'O3', due: '2026/10/31', paid: '', qty: -1 }), // 負數 → 不算
    row({ orderNo: 'O4', due: '2026/10/31', paid: '2026/11/10' }), // 已收 → 不算
  ]), '2026/11/30');
  const o = p.report.overdue.get('11111111');
  assert.equal(o.orders.size, 1);
  assert.equal(o.lines, 2);
  assert.equal(o.maxDays, 30);
});
test('毛利異常（決策 D）：降 ≥5pp 或當月為負；前月收入 ≤0 只判定為負', () => {
  const p = pipeline(csv([
    row({ date: '2026/09/05', price: 100, cost: 60 }), row({ date: '2026/10/05', price: 100, cost: 66 }), // 40% → 34%
    row({ ubn: '33333333', name: '測試丙', date: '2026/09/05', qty: -1 }), row({ ubn: '33333333', name: '測試丙', date: '2026/10/05', price: 100, cost: 90 }),
  ]));
  const f = p.report.flags.map((x) => `${x.ubn}|${x.month}`);
  assert.deepEqual(f, ['11111111|2026-10']);
});
test('低於成本：用回推單價判定、退貨不算、以明細列計', () => {
  const p = pipeline(csv([row({ price: '', qty: 10, amount: 500, cost: 60 }), row({ qty: -1, price: 10, cost: 60 }), row({ price: 70 })]));
  assert.equal(p.report.belowCost.length, 1);
  assert.equal(p.report.belowCost[0].loss, 100);
});

// ---------------- 假名化 ----------------
test('同統編不同名稱 → 同一代號；依收入排序；顯示最常見寫法', () => {
  const p = pipeline(csv([
    row({ ubn: '22222222', name: '測試乙公司', qty: 100 }), row({ ubn: '22222222', name: '測試乙公司 ', qty: 1 }), row({ ubn: '22222222', name: '測試乙', qty: 1 }),
    row({ qty: 1 }),
  ]));
  assert.equal(p.pseudo.customerByUbn.get('22222222'), 'C001');
  assert.equal(p.pseudo.customerByUbn.get('11111111'), 'C002');
  assert.equal(p.entities.get('22222222').displayName, '測試乙公司');
});
test('代號避開原始值：ERP 客戶代號本來就叫 C001、或原始值含 S01 → 換前綴', () => {
  const p = pipeline(csv([row({ code: 'C001' }), row({ ubn: '22222222', code: 'XS01Y', name: '測試乙' })]));
  assert.equal(p.pseudo.cPrefix, 'CX');
  assert.equal(p.pseudo.sPrefix, 'SX');
  assert.ok(!p.text.includes('C001 '));
});

// ---------------- 交接包保護（V2 構造過的反例）----------------
test('聚焦 V2 門檻：短原始值 001 ⊂ C001、品號 10、品名「螺絲」不會誤擋', () => {
  const p = pipeline(csv([1, 2, 3].map(() => row({ code: '001', sku: '10', pname: '螺絲' }))));
  assert.equal(p.lc.blocked, false);
  assert.ok(p.text.length > 0);
});
test('第 3 輪 V2 扣分：+1、+1、−1 退貨抵銷 → 有效筆數 1，屬小樣本，不給收入', () => {
  const p = pipeline(csv([row({}), row({}), row({ qty: -1 })]));
  const r = custRow(p, '11111111', '2026-10');
  assert.equal(r[2].hidden, '樣本少，不提供');
  assert.ok(!p.text.includes('100 元'));
});
test('聚焦 V2 反例：精確收入 + 毛利率推回單位成本 600 → 隱含值檢查隱藏', () => {
  const p = pipeline(csv([
    row({ qty: 1, price: 850, cost: 600 }),
    row({ qty: 5, price: 40, cost: 30 }), row({ qty: 5, price: 40, cost: 30 }), row({ qty: 5, price: 40, cost: 30 }),
    row({ qty: -15, price: 38, cost: 30 }),
  ]));
  const r = custRow(p, '11111111', '2026-10');
  assert.equal(r.meta.rev, 880);
  assert.equal(r[2].hidden, '不提供（自檢）');
  assert.equal(r[3].hidden, '不提供（自檢）');
  assert.ok(p.lc.impliedHidden >= 1);
  assert.ok(!p.text.includes('880 元'));
});
test('取整擋不住整千單價：逾期只有 1 列且單價 12,000 → 少於 3 列不給金額', () => {
  const p = pipeline(csv([row({ price: 12000, cost: 9000, due: '2026/10/31', paid: '' })]), '2026/11/30');
  const od = p.tables[3].rows[0];
  assert.equal(od[2].hidden, '樣本少，不提供');
  assert.ok(!p.text.includes('12,000 元'));
});
test('金額格剛好等於某單價 → 只遮那一格，不擋整份', () => {
  // 客戶甲 10 月 3 列各 1,000 元 → 收入 3,000；另一品項單價剛好 3,000
  const p = pipeline(csv([row({ price: 1000, cost: 500 }), row({ price: 1000, cost: 500 }), row({ price: 1000, cost: 500 }),
    row({ ubn: '22222222', name: '測試乙', date: '2026/09/05', price: 3000, cost: 100 })]));
  const r = custRow(p, '11111111', '2026-10');
  assert.equal(r[2].hidden, '不提供（自檢）');
  assert.equal(p.lc.blocked, false);
});
test('自檢真的會擋：資料格混入原始名稱（模擬程式 bug）→ blocked', () => {
  const p = pipeline(csv([row({}), row({}), row({})]));
  p.tables[1].rows[0][0].v = '測試甲公司';
  assert.equal(leakCheck(p.tables, p.raw).blocked, true);
});
test('前月是小樣本 → 不給較前月變化', () => {
  const p = pipeline(csv([row({ date: '2026/09/05' }), row({}), row({}), row({})]));
  const r = custRow(p, '11111111', '2026-10');
  assert.equal(r[4].v, null);
});

// ---------------- 還原 ----------------
test('還原：代號換回名稱；不存在代號標示；C0010 不誤判；HTML 字串只當文字', () => {
  const p = pipeline(csv([row({}), row({ ubn: '22222222', name: '<img src=x onerror=alert(1)>' })]));
  const r = restoreText('請C001追蹤，C002 與 S01；C0010、C999 不明', p.pseudo);
  assert.equal(r.restored, 3);
  assert.deepEqual(r.unknown, ['C999']);
  assert.ok(r.segments.some((s) => s.text === '<img src=x onerror=alert(1)>'));
  assert.ok(r.segments.some((s) => s.text.includes('C0010')));
});

// ---------------- 範例資料整合測試 ----------------
test('範例資料：交接包不含任何原始識別資訊、外洩自檢通過、數字與答案檔一致', () => {
  const text = fs.readFileSync(new URL('../../data/erp-sample.csv', import.meta.url), 'utf8');
  const p = pipeline(text);
  assert.equal(p.lc.blocked, false);
  const data = p.text.split('===資料開始===')[1];
  for (const r of [...p.cleaned.records, ...p.cleaned.pending.map((x) => x.rec)]) {
    for (const k of ['name', 'ubn', 'contact', 'phone', 'email', 'address', 'orderNo', 'sku', 'pname']) {
      const v = String(r.raw[k]).trim();
      if (v.length >= 4) assert.ok(!data.includes(v), `交接包出現原始${k}`);
    }
  }
  const key = fs.readFileSync(new URL('../../docs/answer-key.md', import.meta.url), 'utf8');
  for (const k of p.report.months) {
    const t = p.report.total[k];
    assert.ok(key.includes(`| ${k} | ${Math.round(t.rev).toLocaleString('en-US')} | ${Math.round(t.cost).toLocaleString('en-US')} |`), `全公司 ${k} 與答案檔不符`);
  }
  assert.equal(p.report.flags.length, 11);
  assert.equal(p.report.belowCost.length, 13);
});
