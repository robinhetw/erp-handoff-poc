// 自動化測試：口徑、假名化、交接包保護（含 V2 審查構造過的反例）、還原。
// 執行：cd app && node --test tests/
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { parseCsv, parseDate, parseNumber, fmtDate } from '../js/parse.js';
import { cleanRows } from '../js/clean.js';
import { defaultCutoff, computeReport, buildEntities } from '../js/calc.js';
import { buildPseudonyms } from '../js/pseudo.js';
import { buildHandoffTables, collectRawValues, leakCheck, renderHandoff, showCell as show } from '../js/handoff.js';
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
  const raw = collectRawValues(cleaned.records, cleaned.pending);
  const pseudo = buildPseudonyms(entities, cleaned.records, rawValues, raw.texts);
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
test('聚焦 V2 反例：精確收入 + 毛利率推回單位成本 600 → 現在收入取整到千元，無法精確推回', () => {
  const p = pipeline(csv([
    row({ qty: 1, price: 850, cost: 600 }),
    // 單價用 41（不用 40）：收入 895 無法被整除成任何單價，確保這個測試走的是「隱含值檢查」而不是除法檢查
    row({ qty: 5, price: 41, cost: 30 }), row({ qty: 5, price: 41, cost: 30 }), row({ qty: 5, price: 41, cost: 30 }),
    row({ qty: -15, price: 38, cost: 30 }),
  ]));
  const r = custRow(p, '11111111', '2026-10');
  assert.equal(r.meta.rev, 895);
  assert.ok(!p.text.includes('895 元'), '精確收入不得出現');
  assert.equal(show(r[2]), '1,000 元', '只給千元近似值（推算成本誤差 ±500，無法還原 600）');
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
  assert.deepEqual(r.unknown, ['C0010', 'C999']); // 長得像代號但不在對照表 → 標示不存在（盲測 V2）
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

// ---------------- 網站階段 V2 反例 ----------------
test('網站 V2 門檻：合計 12,344.7 曾顯示成 12,345＝單價 → 現在取整單位不小於單價位數（10 萬），不會出現單價原值', () => {
  // 3 列都是出貨（有效筆數 3，不會被小樣本規則先擋掉）：12,345 + 0.3 + 0.1 = 12,345.4 → 顯示 12,345
  const p = pipeline(csv([row({ date: '2026/09/05', price: 12345, cost: 10000 }), row({ date: '2026/09/06', price: 0.3, cost: 0.2 }), row({ date: '2026/09/07', price: 0.1, cost: 0.05 })]));
  const r = custRow(p, '11111111', '2026-09');
  assert.equal(r.meta.small, false, '測試前提：不是小樣本');
  assert.ok(!/(^|\D)12,345 元/.test(p.text), '交接包出現單價原值 12,345 元');
  assert.equal(show(r[2]), '未滿 50,000 元');
});
test('網站 V2 扣分：備註「延至 2026-09 補單」「折讓 0.0%」不會擋下整份交接包', () => {
  const p = pipeline(csv([row({ date: '2026/09/05', note: '延至 2026-09 補單' }), row({ date: '2026/09/06', note: '折讓 0.0%' }), row({ date: '2026/09/07' })]));
  assert.equal(p.lc.blocked, false);
});
test('網站 V2 扣分：收款日期無法辨識 → 待處理，不靜默算成逾期', () => {
  const c = cleanRows(parseCsv(csv([row({ paid: '已收', due: '2026/10/31' }), row({ paid: '2026/9/31', due: '2026/10/31' })])));
  assert.equal(c.records.length, 0);
  assert.equal(c.pending.length, 2);
  assert.match(c.pending[0].reasons.join(), /收款日期無法辨識/);
});
test('網站 V2 建議：兩位數年份 26/09/05 → 待處理，不當成 1937 年', () => {
  const c = cleanRows(parseCsv(csv([row({ date: '26/09/05' })])));
  assert.equal(c.pending.length, 1);
  assert.equal(fmtDate(parseDate('115/09/05')), '2026-09-05');
});
test('網站 V2 建議：前綴大量衝突仍能產生代號；真的全衝突時丟出可讀錯誤', () => {
  const p = pipeline(csv([row({ code: 'C001', note: '' }), row({ ubn: '22222222', name: '測試乙', code: 'CX001' }), row({ ubn: '33333333', name: '測試丙', code: 'CY001' })]));
  assert.equal(p.pseudo.cPrefix, 'CZ');
  const ents = new Map([['1', { ubn: '1', totalRevenue: 1, displayName: 'x' }]]);
  // 構造一個包含所有候選客戶代號的原始值 → 每個前綴都衝突
  const L = 'XYZQWJKVHG';
  const all = ['C', ...[...L].map((x) => 'C' + x), ...[...L].flatMap((x) => [...L].map((y) => 'C' + x + y))].map((pf) => pf + '001').join('|');
  assert.throws(() => buildPseudonyms(ents, [], [all]), /無法安全產生代號/);
});

// ---------------- 網站聚焦 V2 反例 ----------------
test('聚焦 V2 扣分：收入 2,811 ÷ 低於成本 3 筆 ＝ 單價 937 → 收入與虧損都要遮', () => {
  const p = pipeline(csv([1, 2, 3].map(() => row({ ubn: '22222222', name: '測試乙', qty: 1, price: 937, cost: 1013, rep: '測試業務乙' }))));
  assert.ok(!p.text.includes('2,811 元'), '收入 2,811 可被 ÷3 還原單價');
  assert.ok(!p.text.includes('228 元'), '虧損 228 可被 ÷3 還原單位虧損 76');
});
test('聚焦 V2 扣分：客戶代號 C001 ＋ 品號 X001 → 前綴不可選 CX（CX001 含 X001），交接包不被擋', () => {
  const p = pipeline(csv([row({ code: 'C001', sku: 'X001' }), row({ code: 'C001', sku: 'X001' }), row({ code: 'C001', sku: 'X001' })]));
  assert.notEqual(p.pseudo.cPrefix, 'CX');
  assert.equal(p.lc.blocked, false);
});
test('聚焦 V2 建議：日期帶時間可解析；1899 年視為無法辨識；全公司不顯示 -0 元', () => {
  assert.equal(fmtDate(parseDate('2026/09/05 00:00:00')), '2026-09-05');
  assert.equal(fmtDate(parseDate('2026-09-05T00:00:00')), '2026-09-05');
  assert.ok(Number.isNaN(parseDate('1899/12/31')));
  const p = pipeline(csv([row({ qty: 1 }), row({ qty: -1 })]));
  assert.ok(!p.text.includes('-0 元'));
});

// ---------------- 網站聚焦 V2 第 2 輪 ----------------
test('聚焦 V2-2 扣分：備註片段 X001 ＋ 客戶代號 C001 → 前綴不可選 CX，交接包不被擋', () => {
  const p = pipeline(csv([row({ code: 'C001' }), row({ code: 'C001', note: '改用 X001 料號' }), row({ code: 'C001' })]));
  assert.notEqual(p.pseudo.cPrefix, 'CX');
  assert.equal(p.lc.blocked, false);
});
test('聚焦 V2-2 建議：取整到萬元／千元的金額不做除法檢查', () => {
  // 單價 1,000 的整數價格：全公司收入取整到萬元後不應被遮
  // 收入 31,234 取整成 30,000（不等於原值）→ 不做除法檢查；若取整後剛好等於原值則照樣檢查（見 V2-3）
  const p = pipeline(csv([...[1, 2, 3].map(() => row({ qty: 10, price: 1000, cost: 700 })), row({ price: 1234, cost: 900 })]));
  assert.equal(Math.round(p.report.total['2026-10'].rev), 31234, '測試前提');
  assert.ok(!p.tables[0].rows[0][1].hidden, '全公司收入被誤遮');
});

// ---------------- 網站聚焦 V2 第 3 輪 ----------------
test('聚焦 V2-3 扣分：逾期 3,000（取整後仍等於原值）÷ 3 筆 ＝ 單價 1,000 → 要遮', () => {
  const p = pipeline(csv([
    ...[1, 2, 3].map(() => row({ price: 1000, cost: 600, due: '2026/10/31', paid: '' })),
    ...[1, 2, 3].map(() => row({ date: '2026/11/05', price: 777, cost: 500 })),
  ]), '2026/11/30');
  assert.equal(p.tables[3].rows[0][2].hidden, '不提供（自檢）');
});
test('聚焦 V2-3 建議：格與格交界拼出原始值（地址 "1\\nC0"）不會誤擋', () => {
  const p = pipeline(csv([row({ address: '1\nC0' }), row({ ubn: '22222222', name: '測試乙' })]));
  assert.equal(p.lc.blocked, false);
});

// ---------------- 網站聚焦 V2 第 4 輪 ----------------
test('聚焦 V2-4 扣分：逾期單價 1000、1000、1002 → 曾顯示 3,000 ÷ 3 ＝ 1,000；現在取整單位不小於單價位數（萬元）', () => {
  const p = pipeline(csv([1000, 1000, 1002].map((price) => row({ price, cost: 600, due: '2026/10/31', paid: '' }))), '2026/11/30');
  assert.equal(show(p.tables[3].rows[0][2]), '未滿 5,000 元');
  assert.ok(!/3,000 元/.test(p.text));
});

// ---------------- 階段 3 盲測 V2 ----------------
test('盲測 V2：常見 ERP 日期與金額格式都能解析', () => {
  for (const d of ['20260802', '1150802', '115年8月2日', '2026年8月2日', '2026/8/2 12:00:00 AM', '2026/8/2 上午 12:00:00', '２０２６／０８／０２'.replace(/／/g, '/')]) assert.equal(fmtDate(parseDate(d)), '2026-08-02', d);
  for (const n of ['NT$1,234', '$1,234', '1,234元', '１，２３４']) assert.equal(parseNumber(n), 1234, n);
});
test('盲測 V2：統編前導零被 Excel 去掉 → 補回 8 碼，仍合併為同一法人', () => {
  const p = pipeline(csv([row({ ubn: '01234567' }), row({ ubn: '1234567' })]));
  assert.equal(p.entities.size, 1);
});
test('盲測 V2：欄數不符（未加引號的逗號）→ 待處理，原因寫明欄數', () => {
  // 2 列正常 + 1 列地址含未加引號的逗號（備註空白，所以多出的那欄是空的，最容易被靜默接受）
  const bad = csv([row({}), row({}), row({ address: 'BAD' })]).replace('BAD', '測試市,測試路1號');
  const c = cleanRows(parseCsv(bad));
  assert.equal(c.pending.length, 1);
  assert.equal(c.records.length, 2);
  assert.match(c.pending[0].reasons[0], /欄數不符/);
});
test('盲測 V2：還原時大小寫、全形都能辨識；中文標點保持原樣；不在對照表的代號標示不存在', () => {
  const p = pipeline(csv([row({})]));
  const r = restoreText('c001，Ｃ００１；C0050。SUS304、SKU001 不是代號', p.pseudo);
  assert.equal(r.restored, 2);
  assert.deepEqual(r.unknown, ['C0050']); // SUS304、SKU001 不應被當成代號（聚焦 V2）
  const out = r.segments.map((s) => s.text).join('');
  assert.ok(out.includes('，') && out.includes('；') && out.includes('。'), '中文標點被改掉');
});

// ---------------- 階段 3 聚焦 V2 ----------------
test('聚焦 V2：列尾多逗號、省略列尾空白欄都正常；多出的欄有內容才列待處理', () => {
  const lines = csv([row({ note: '' }), row({ note: '' })]).split('\r\n');
  const trail = [lines[0], ...lines.slice(1).map((l) => l + ',')].join('\r\n');
  assert.equal(cleanRows(parseCsv(trail)).pending.length, 0, '列尾逗號');
  const dropped = [lines[0], ...lines.slice(1).map((l) => l.replace(/,$/, ''))].join('\r\n');
  assert.equal(cleanRows(parseCsv(dropped)).pending.length, 0, '省略列尾空白欄');
});
test('聚焦 V2：統編補零會列入提示', () => {
  const c = cleanRows(parseCsv(csv([row({ ubn: '1234567' })])));
  assert.deepEqual(c.warnings.ubnPadded.map((w) => w.to), ['01234567']);
});
test('聚焦 V2：提示詞不要求 AI 自行推定負責人', () => {
  const p = pipeline(csv([row({})]));
  assert.match(p.text, /不要自行推定負責人/);
});

// ---------------- Claude.ai 實測 ----------------
test('Claude.ai 實測：低於成本、逾期、毛利異常都有筆數合計，且合計列不含金額', () => {
  const text = fs.readFileSync(new URL('../../data/erp-sample.csv', import.meta.url), 'utf8');
  const p = pipeline(text);
  assert.match(p.text, /\n合計 \| 13\n/, '低於成本依客戶合計 13');
  assert.match(p.text, /\n合計 \| 13 \| 不提供合計\n/, '依業務員合計 13，不給虧損合計');
  assert.match(p.text, /\n合計 \| — \| 列出 4 筆；另有 7 筆因當月或前月樣本少，不列代號，請在本機報表確認\n/, '毛利異常 11 筆：列出 4、樣本少 7');
  assert.match(p.text, /\n合計 \| \d+ \| 不提供合計 \| —\n/, '逾期合計只有訂單數');
});

test('ChatGPT 實測：全公司逐月有「較前月（百分點）」欄，AI 不必自行相減', () => {
  const text = fs.readFileSync(new URL('../../data/erp-sample.csv', import.meta.url), 'utf8');
  const p = pipeline(text);
  assert.match(p.text, /月份 \| 收入 \| 毛利 \| 毛利率 \| 較前月（百分點）/);
  assert.match(p.text, /\n2026-08 \| 1,340,000 元 \| 340,000 元 \| 25\.5% \| —\n/);
  assert.match(p.text, /\n2026-09 \| 1,410,000 元 \| 350,000 元 \| 24\.6% \| −0\.9\n/, '與顯示的毛利率相減一致');
  assert.match(p.text, /\n2026-11 \| 1,370,000 元 \| 320,000 元 \| 23\.6% \| \+1\.2\n/);
});

test('聚焦 V2：樣本少的月份不列異常代號、異常欄一律「—」；前月樣本少不寫「較前月降」', () => {
  const text = fs.readFileSync(new URL('../../data/erp-sample.csv', import.meta.url), 'utf8');
  const p = pipeline(text);
  const listed = p.tables[2].rows.filter((r) => r[0].t === 'code');
  const cust = p.tables[1].rows;
  const months = [...new Set(cust.map((r) => r[1].v))].sort();
  for (const r of cust) if (r.meta.small) assert.equal(r[5].v, '—', r[0].v + ' ' + r[1].v);
  for (const r of listed) {
    const c = cust.find((x) => x[0].v === r[0].v && x[1].v === r[1].v);
    assert.ok(!c.meta.small, '樣本少的月份不應列出：' + r[0].v + ' ' + r[1].v);
    if (/較前月降/.test(r[2].v)) {
      const prev = cust.find((x) => x[0].v === r[0].v && x[1].v === months[months.indexOf(r[1].v) - 1]);
      assert.ok(prev && !prev.meta.small, '前月樣本少不應寫較前月降：' + r[0].v);
    }
  }
  assert.ok(!/C0(07|12|29|32|33|35) \| 2026-\d\d \| (較前月|當月)/.test(p.text));
  assert.match(p.text, /C005 \| 2026-11 \| 較前月降 ≥5 個百分點/);
  assert.ok(!/毛利率為負/.test(p.text.split('===資料開始===')[1]), '範例資料中毛利率為負的都在樣本少月份，交接包資料區不應出現');
});

test('提示詞：代號原樣照抄、只描述現象不推測原因', () => {
  const text = fs.readFileSync(new URL('../../data/erp-sample.csv', import.meta.url), 'utf8');
  const p = pipeline(text);
  assert.match(p.text, /代號要原樣照抄/);
  assert.match(p.text, /不推測原因；異常請寫成「需確認原因」/);
});

test('模擬評審：小檔全公司金額改取整到千元，不會出現「毛利 0 元、毛利率 16.7%」', () => {
  const head = '單據日期,訂單單號,客戶代號,客戶名稱,統一編號,聯絡人,聯絡電話,Email,送貨地址,業務員,品號,品名,數量,單位,單價,單位成本,未稅金額,帳款到期日,收款日期,備註';
  const rows = [1, 2, 3].map((i) => `2026/07/0${i},A00${i},K1,測試甲,12345675,王,02-1,a@b.example,虛構路,乙,P1,螺絲,10,個,${300 + i * 20},${280 - i * 5},${(300 + i * 20) * 10},2026/08/31,2026/07/20,`);
  const p = pipeline([head, ...rows].join('\n'));
  assert.match(p.text, /\[全公司逐月（金額四捨五入到千元，且不小於當月最高單價的位數）\]/);
  assert.match(p.text, /2026-07 \| 10,000 元 \| 2,000 元 \| 20\.6% \| —/);
});

test('獨立盲測 B：外洩自檢只除以看得到、連得到同一代號的筆數（不再誤擋業務員虧損）', () => {
  // 單價 403.4 存在；某業務員 7 筆虧損合計 4,034 ＝ 10 × 403.4，但交接包顯示 7 筆 → 讀者無法用 10 去除，不應隱藏
  const tables = [{ title: 't', head: [], rows: [[{ t: 'code', v: 'S01' }, { t: 'count', v: 7 }, { t: 'money', v: 4034, exact: null }]] }];
  leakCheck(tables, { texts: [], prices: [403.4] });
  assert.equal(tables[0].rows[0][2].hidden, undefined);
  // 同一代號在別表有 3 筆 → 2,811 ÷ 3 ＝ 937 仍要擋
  const t2 = [{ title: 'a', head: [], rows: [[{ t: 'code', v: 'C010' }, { t: 'money', v: 2811, exact: null }]] },
    { title: 'b', head: [], rows: [[{ t: 'code', v: 'C010' }, { t: 'count', v: 3 }]] }];
  leakCheck(t2, { texts: [], prices: [937] });
  assert.equal(t2[0].rows[0][1].hidden, '不提供（自檢）');
});

test('聚焦 V2 攻擊 B：讀者知道看得到金額的月份至少 3 筆，金額 ÷ 3 等於單價要擋', () => {
  const head = '單據日期,訂單單號,客戶代號,客戶名稱,統一編號,聯絡人,聯絡電話,Email,送貨地址,業務員,品號,品名,數量,單位,單價,單位成本,未稅金額,帳款到期日,收款日期,備註';
  const rows = [1, 2, 3].map((i) => `2026/07/0${i},A00${i},K1,測試甲,12345675,王,02-1,a@b.example,虛構路,乙,P1,螺絲,1,個,600,500,600,2026/08/31,2026/07/20,`);
  const p = pipeline([head, ...rows].join('\n'));
  assert.ok(!/1,800 元/.test(p.text), '精確收入 1,800（÷3＝單價 600）不得出現');
  assert.match(p.text, /C001 \| 2026-07 \| 2,000 元 \|/, '只給千元近似值；2,000 ÷ 3 ＝ 666.7，推不回 600');
  assert.match(p.text, /2026-07 \| [^|]+ \| 未滿 500 元 \| 16\.7%/, '極小檔毛利取整後為 0，改寫「未滿 500 元」，不顯示 0 元');
});

test('聚焦 V2 攻擊 A：只買一種料號的客戶，各月收入的最大公因數＝單價，要整個代號遮掉', () => {
  const head = '單據日期,訂單單號,客戶代號,客戶名稱,統一編號,聯絡人,聯絡電話,Email,送貨地址,業務員,品號,品名,數量,單位,單價,單位成本,未稅金額,帳款到期日,收款日期,備註';
  const qtys = { '07': [2, 3, 4], '08': [1, 2, 4], '09': [3, 3, 5], '10': [2, 2, 3] };
  const rows = [];
  let n = 0;
  for (const [m, qs] of Object.entries(qtys)) qs.forEach((q, i) => rows.push(`2026/${m}/1${i},A${++n},K1,測試甲,12345675,王,02-1,a@b.example,虛構路,乙,P1,螺絲,${q},個,1237,1050,${q * 1237},2026/12/31,2026/12/01,`));
  const p = pipeline([head, ...rows].join('\n'));
  for (const v of ['11,133 元', '8,659 元', '13,607 元']) assert.ok(!p.text.includes(v), v + ' 不應顯示');
  const shown = p.tables[1].rows.map((r) => Math.round(r[2].v));
  assert.deepEqual(shown, [10000, 10000, 10000, 10000], '單價 1,237 → 取整單位萬元，各月都只剩萬元近似值，推不回單價');
});

test('取整：一般規模（每月約 100 萬）維持萬元，不因門檻改成千元', () => {
  const text = fs.readFileSync(new URL('../../data/erp-sample.csv', import.meta.url), 'utf8');
  assert.match(pipeline(text).text, /\[全公司逐月（金額四捨五入到萬元，且不小於當月最高單價的位數）\]/);
});

test('聚焦 V2：前月樣本少、本月「較前月降」不寫進交接包（否則透露被隱藏前月毛利率較高）', () => {
  const head = '單據日期,訂單單號,客戶代號,客戶名稱,統一編號,聯絡人,聯絡電話,Email,送貨地址,業務員,品號,品名,數量,單位,單價,單位成本,未稅金額,帳款到期日,收款日期,備註';
  const rows = ['2026/07/05,A1,K1,測試甲,12345675,王,02-1,a@b.example,虛構路,乙,P1,螺絲,10,個,1000,600,10000,2026/12/31,2026/12/01,'];
  [1, 2, 3].forEach((i) => rows.push(`2026/08/0${i},B${i},K1,測試甲,12345675,王,02-1,a@b.example,虛構路,乙,P${i},螺絲,10,個,${1000 + i * 37},${830 + i * 31},${(1000 + i * 37) * 10},2026/12/31,2026/12/01,`));
  const p = pipeline([head, ...rows].join('\n'));
  assert.equal(p.report.flags.length, 1, '本機報表仍判定 08 月較前月降');
  assert.ok(!/C001 \| 2026-08 \| 較前月降/.test(p.text));
  assert.match(p.text, /另有 1 筆因當月或前月樣本少/);
  const r = p.tables[1].rows.find((x) => x[1].v === '2026-08');
  assert.equal(r[5].v, '—', '本機報表判定異常但交接包不列出 → 異常欄寫「—」，不寫「否」（V2 第 3 輪：會和本機報表矛盾）');
});

test('泛化：客戶月收入與業務員虧損一律是 2 位有效數字（最少千元）或「未滿 500 元」（四份資料檔）', () => {
  for (const f of ['../../data/erp-sample.csv', '../../verification/blind-independent/blindA.csv', '../../verification/blind-independent/blindB.csv', '../../deliverables/test/blind-seed7.csv']) {
    let text; try { text = fs.readFileSync(new URL(f, import.meta.url), 'utf8'); } catch { continue; }
    const p = pipeline(text);
    for (const tb of [p.tables[1], p.tables[5]]) for (const r of tb.rows) for (const c of r) {
      if (c.hidden || (c.t !== 'money' && !(c.t === 'label' && /未滿/.test(c.v)))) continue;
      if (c.t === 'money') { const a = Math.abs(Math.round(c.v)); assert.equal(a % Math.max(1000, 10 ** (Math.floor(Math.log10(a)) - 1)), 0, f + ' ' + tb.title + ' ' + show(c)); }
    }
    assert.match(p.text, /各客戶逐月（收入取 2 位有效數字、最少到千元/);
  }
});

test('V2 第 3 輪攻擊：三個月整批數量、兩種料號相減、單價低於 100、跨客戶同牌價、業務員虧損 → 交接包只有千元近似值', () => {
  const head = '單據日期,訂單單號,客戶代號,客戶名稱,統一編號,聯絡人,聯絡電話,Email,送貨地址,業務員,品號,品名,數量,單位,單價,單位成本,未稅金額,帳款到期日,收款日期,備註';
  const L = (m, d, code, name, ubn, rep, sku, q, price, cost) => `2026/${m}/${d},O${m}${d}${code}${sku},${code},${name},${ubn},王,02-1,a@b.example,虛構路,${rep},${sku},料,${q},個,${price},${cost},${q * price},2026/12/31,2026/12/01,`;
  const rows = [];
  [[143, '07'], [187, '08'], [221, '09']].forEach(([q, m]) => [0, 0, 0].forEach((_, i) => rows.push(L(m, 10 + i, 'K1', '測試甲', '12345675', '乙', 'P1', [40, 50, q - 90][i], 1237, 1050))));
  [[7, '07'], [12, '08'], [19, '09']].forEach(([q, m]) => { rows.push(L(m, 11, 'K2', '測試丙', '23456789', '乙', 'PA', 100, 900, 700)); rows.push(L(m, 12, 'K2', '測試丙', '23456789', '乙', 'PA', 0 + 1, 900, 700)); rows.push(L(m, 13, 'K2', '測試丙', '23456789', '乙', 'PB', q, 1561, 1300)); });
  ['07', '08', '09'].forEach((m) => [37, 41, 43].forEach((q, i) => rows.push(L(m, 14 + i, 'K3', '測試丁', '34567890', '戊', 'PC', q, 85, 70))));
  ['甲業務', '乙業務', '丙業務'].forEach((rep, j) => [0, 1, 2].forEach((i) => rows.push(L('09', 20 + i, 'K4', '測試己', '45678901', rep, 'PD', [221, 187, 143][j] / 3 | 0, 500, 637))));
  const p = pipeline([head, ...rows].join('\n'));
  const g = (a, b) => (b ? g(b, a % b) : a);
  const cust = p.tables[1].rows.filter((r) => !r[2].hidden && r[2].t === 'money').map((r) => Math.abs(Math.round(r[2].v)));
  const loss = p.tables[5].rows.filter((r) => r[2] && !r[2].hidden && r[2].t === 'money').map((r) => Math.abs(Math.round(r[2].v)));
  for (const v of [...cust, ...loss]) assert.equal(v % 1000, 0);
  const G = [...cust, ...loss].filter((v) => v > 0).reduce(g);
  assert.equal(G % 1000, 0, '最大公因數只剩千元倍數');
  for (const price of [1237, 1561, 85, 137]) assert.ok([...cust, ...loss].every((v) => !(v > 0 && v % price === 0 && v < price * 20)), '不得留下可整除出單價 ' + price + ' 的金額');
});

test('取整後變 0 的金額寫「未滿 500 元」／「虧損未滿 500 元」，不寫 0 元', () => {
  const head = '單據日期,訂單單號,客戶代號,客戶名稱,統一編號,聯絡人,聯絡電話,Email,送貨地址,業務員,品號,品名,數量,單位,單價,單位成本,未稅金額,帳款到期日,收款日期,備註';
  const rows = [1, 2, 3].map((i) => `2026/07/0${i},A${i},K1,測試甲,12345675,王,02-1,a@b.example,虛構路,乙,P1,螺絲,1,個,100,130,100,2026/08/31,2026/07/20,`);
  const p = pipeline([head, ...rows].join('\n'));
  assert.match(p.text, /2026-07 \| 未滿 500 元 \| 虧損未滿 500 元 \| 不適用|2026-07 \| 未滿 500 元 \| 虧損未滿 500 元 \| -30\.0%/);
  assert.match(p.text, /C001 \| 2026-07 \| 未滿 500 元 \|/);
  assert.ok(!/(^|\| )0 元/m.test(p.text.split('===資料開始===')[1]));
});

test('提示詞第 4 條：提醒在本機報表確認「另有 N 筆」，不要猜是哪些客戶', () => {
  const p = pipeline(fs.readFileSync(new URL('../../data/erp-sample.csv', import.meta.url), 'utf8'));
  assert.match(p.text, /4\. 資料寫「樣本少」代表交易筆數太少，不要據此下結論；毛利異常清單若寫「另有 N 筆因當月或前月樣本少」，只要提醒經理在本機報表確認，不要猜是哪些客戶。/);
});

// V2 第 4 輪：只取整到千元時，單一料號＋6 個月以上，把各月可行單價取交集、取最大值，可推回精確單價 4,850
function maxFeasiblePrice(text, code) {
  const revs = [...text.matchAll(new RegExp(`^${code} \\| \\d{4}-\\d{2} \\| ([\\d,]+) 元`, 'gm'))].map((m) => Number(m[1].replace(/,/g, '')));
  const unitOf = (r) => Math.max(1000, 10 ** (Math.floor(Math.log10(r)) - 1));
  let best = null;
  for (let p = 100; p <= 30000; p++) {
    if (revs.every((r) => { const h = unitOf(r) / 2; const q = Math.round(r / p); return q >= 1 && Math.abs(q * p - r) <= h; })) best = p;
  }
  return { revs, best };
}
for (const f of ['craft6', 'craft12']) {
  test(`V2 第 4 輪攻擊（${f}）：多月份取整區間交集推不回單價 4,850`, () => {
    const p = pipeline(fs.readFileSync(new URL(`./fixtures/${f}.csv`, import.meta.url), 'utf8'));
    const code = p.tables[1].rows.find((r) => r[2].t === 'money' && r[2].v > 500000)[0].v;
    const { revs, best } = maxFeasiblePrice(p.text, code);
    assert.ok(revs.length >= 6, '測試前提：目標客戶有 6 個月以上收入');
    assert.notEqual(best, 4850, '最大可行單價不得等於真實單價');
    for (const r of revs) assert.equal(r % 10000, 0, '百萬級收入只給到萬元：' + r);
  });
}

test('負收入（淨退貨）取整後為 0 → 寫「負值，未滿 500 元」，不寫「虧損」', () => {
  const p = pipeline(csv([row({ date: '2026/08/01', price: 100, cost: 60 }), row({ date: '2026/08/02', price: 100, cost: 60 }), row({ date: '2026/08/03', price: 100, cost: 60 }), row({ date: '2026/08/04', price: 100, cost: 60 }), row({ date: '2026/08/05', qty: -1, price: 650, cost: 60 })]));
  assert.match(p.text, /C001 \| 2026-08 \| 負值，未滿 500 元 \|/);
  assert.ok(!/C001 \| 2026-08 \| 虧損未滿/.test(p.text));
});

test('業務員虧損同樣取 2 位有效數字：虧損 123,456 元 → 120,000 元', () => {
  const p = pipeline(csv([row({ date: '2026/08/01', qty: 100, price: 500, cost: 911.52 }), row({ date: '2026/08/02', qty: 100, price: 500, cost: 911.52 }), row({ date: '2026/08/03', qty: 100, price: 500, cost: 911.52 })]));
  const r = p.tables[5].rows[0];
  assert.equal(Math.round(r[2].exact), 123456);
  assert.equal(show(r[2]), '120,000 元');
});

test('V2 第 5 輪攻擊（craftlow12）：單一料號 4,850、每月 7～20 件 → 取整單位萬元，4,000～6,000 每個整數單價都可行', () => {
  const p = pipeline(fs.readFileSync(new URL('./fixtures/craftlow12.csv', import.meta.url), 'utf8'));
  const rows = p.tables[1].rows.filter((r) => r[2].t === 'money' && !r[2].hidden && Math.abs(r[2].exact) > 30000 && r.meta.margin > 0.17 && r.meta.margin < 0.19);
  assert.ok(rows.length >= 10, '測試前提：目標客戶有 10 個月以上收入');
  const revs = rows.map((r) => Math.round(r[2].v));
  for (const v of revs) assert.equal(v % 10000, 0, '收入只給到萬元：' + v);
  let feasible = 0;
  for (let price = 4000; price <= 6000; price++) if (revs.every((v) => { const q = Math.round(v / price); return Math.abs(q * price - v) <= 5000 || v < price; })) feasible++;
  assert.ok(feasible > 1900, '交集仍幾乎涵蓋全部候選：' + feasible);
});

test('業務員低於成本少於 3 列 → 虧損不給金額', () => {
  const p = pipeline(csv([row({ date: '2026/08/01', qty: 10, price: 500, cost: 600 }), row({ date: '2026/08/02', qty: 10, price: 500, cost: 600 }), row({ date: '2026/08/03' })]));
  const r = p.tables[5].rows[0];
  assert.equal(r[1].v, 2);
  assert.equal(r[2].hidden, '樣本少，不提供');
});

test('取整單位用絕對值：負 1,234,567 → 單位 100,000（不是千元）', async () => {
  const { sigUnit, priceFloor } = await import('../js/handoff.js');
  assert.equal(sigUnit(-1234567), 100000);
  assert.equal(sigUnit(97500), 1000);
  assert.equal(priceFloor(717), 1000);
  assert.equal(priceFloor(4850), 10000);
  assert.equal(priceFloor(0), 0);
});

test('全公司收入為負且取整後為 0 → 寫「負值，未滿」', () => {
  const p = pipeline(csv([row({ date: '2026/08/01', qty: 1, price: 100, cost: 60 }), row({ date: '2026/08/02', qty: -1, price: 350, cost: 60 })]));
  assert.match(p.text, /2026-08 \| 負值，未滿 500 元 \|/);
});

test('逾期金額：3 列共 123,456 元（單價低於千元）→ 123,000 元，不是 2 位有效數字；依天數排序', () => {
  const p = pipeline(csv([
    row({ qty: 200, price: 205.76, due: '2026/10/31', paid: '' }), row({ qty: 200, price: 205.76, due: '2026/10/31', paid: '' }), row({ qty: 200, price: 205.76, due: '2026/10/31', paid: '' }),
    row({ ubn: '22222222', name: '測試乙公司', price: 900, qty: 900, due: '2026/11/20', paid: '' }), row({ ubn: '22222222', name: '測試乙公司', price: 900, qty: 900, due: '2026/11/20', paid: '' }), row({ ubn: '22222222', name: '測試乙公司', price: 900, qty: 900, due: '2026/11/20', paid: '' }),
  ]), '2026/11/30');
  const od = p.tables[3].rows;
  assert.equal(show(od[0][2]), '123,000 元');
  assert.ok(od[0][3].v > od[1][3].v, '天數多的排前面（即使金額較小）');
});

test('業務員虧損：單位虧損 1,637 元（高於千元）→ 取整單位萬元，34,377 → 30,000 元', () => {
  const p = pipeline(csv([1, 2, 3].map((i) => row({ date: `2026/08/0${i}`, qty: 7, price: 500, cost: 2137 }))));
  const r = p.tables[5].rows[0];
  assert.equal(Math.round(r[2].exact), 34377);
  assert.equal(show(r[2]), '30,000 元');
});

test('V2 第 6 輪：未稅金額 ≠ 數量×單價（每單位實際 10,800、單價欄 900）→ 取整單位依實際每單位金額到十萬', () => {
  const p = pipeline(csv([1, 2, 3].map((i) => row({ date: `2026/08/0${i}`, qty: 5, price: 900, cost: 700, amount: 54000 }))));
  const r = custRow(p, '11111111', '2026-08');
  assert.equal(Math.round(r[2].exact), 162000);
  assert.equal(show(r[2]), '200,000 元');
});

test('取整單位：單位成本高於單價、全公司毛利也套用；lineUnit 取絕對值', async () => {
  const { lineUnit } = await import('../js/calc.js');
  assert.equal(lineUnit({ price: -15000, cost: -100, qty: -1, amount: 15000 }), 15000);
  assert.equal(lineUnit({ price: 500, cost: 15000, qty: 3, amount: 1500 }), 15000);
  assert.equal(lineUnit({ price: 0, cost: 0, qty: 0, amount: 8000 }), 8000);
  const p = pipeline(csv([1, 2, 3].map((i) => row({ date: `2026/08/0${i}`, qty: 7, price: 25000, cost: 18000 }))));
  const tot = p.tables[0].rows.find((x) => x[0].v === '2026-08');
  assert.equal(Math.round(tot[1].v) % 100000, 0, '全公司收入到十萬');
  assert.ok(tot[2].t !== 'money' || Math.round(tot[2].v) % 100000 === 0, '全公司毛利到十萬：' + show(tot[2]));
  const q = pipeline(csv([1, 2, 3].map((i) => row({ date: `2026/08/0${i}`, qty: 7, price: 500, cost: 15000 }))));
  assert.equal(show(custRow(q, '11111111', '2026-08')[2]), '未滿 50,000 元', '單位成本 15,000 → 客戶收入取整到十萬');
});

test('業務員虧損表依代號排序（不依金額）；標題寫明取整規則', () => {
  const p = pipeline(csv([
    // 甲收入大、虧損小（代號 S01）；乙收入小、虧損大 → 依金額排序會是乙在前
    ...[1, 2, 3].map((i) => row({ date: `2026/08/0${i}`, rep: '測試業務甲', qty: 1000, price: 500, cost: 501 })),
    ...[4, 5, 6].map((i) => row({ date: `2026/08/0${i}`, rep: '測試業務乙', qty: 10, price: 500, cost: 900 })),
  ]));
  const codes = p.tables[5].rows.map((r) => r[0].v).filter((v) => /^S\d+$/.test(v));
  assert.equal(codes.length, 2);
  assert.deepEqual(codes, [...codes].sort());
  assert.match(p.text, /\[低於成本出貨：依業務員（虧損合計＝數量×\(單位成本−單價\)，取 2 位有效數字、最少到千元，且不小於最高單位虧損的位數）\]/);
  assert.match(p.text, /\[逾期清單（依最長逾期天數排序；筆數以訂單計；金額四捨五入到千元，且不小於最高單價的位數）\]/);
});

test('逾期金額：未稅金額 ≠ 數量×單價（每單位實際 10,800）→ 取整單位依實際每單位金額', () => {
  const p = pipeline(csv([1, 2, 3].map((i) => row({ date: `2026/09/0${i}`, qty: 5, price: 900, cost: 700, amount: 54000, due: '2026/10/31', paid: '' }))), '2026/11/30');
  assert.equal(show(p.tables[3].rows[0][2]), '200,000 元');
});
