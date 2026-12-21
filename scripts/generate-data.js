#!/usr/bin/env node
/**
 * 產生虛構的 ERP「訂單明細」匯出檔（20 欄），用於 POC 測試。
 * ⚠ 全部為虛構測試資料：公司名、人名、統編、電話、Email、地址皆為隨機組字，
 *   統一編號刻意產成「檢查碼無效」的號碼，Email 一律使用 .example 網域。
 *
 * 用法：
 *   node scripts/generate-data.js                    # 預設 seed=20261222，輸出 data/erp-sample.csv
 *   node scripts/generate-data.js --seed 7 --out data/blind-a.csv --no-key
 *
 * 產出：
 *   - CSV（UTF-8 with BOM、CRLF）
 *   - docs/answer-key.md（埋入的髒資料與業務異常清單，作為自己的驗收答案；--no-key 則不產生）
 */
'use strict';
const fs = require('fs');
const path = require('path');

// ---------- 參數 ----------
const args = process.argv.slice(2);
const getArg = (name, def) => {
  const i = args.indexOf(name);
  return i >= 0 && args[i + 1] ? args[i + 1] : def;
};
const SEED = Number(getArg('--seed', '20261222'));
const OUT = getArg('--out', 'data/erp-sample.csv');
const WRITE_KEY = !args.includes('--no-key');
const KEY_OUT = getArg('--key', 'docs/answer-key.md');

// ---------- 可重現亂數（mulberry32） ----------
function mulberry32(a) {
  return function () {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const rand = mulberry32(SEED);
const ri = (min, max) => Math.floor(rand() * (max - min + 1)) + min; // 含兩端
const pick = (arr) => arr[Math.floor(rand() * arr.length)];
const chance = (p) => rand() < p;
const shuffle = (arr) => {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(rand() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
  return a;
};

// ---------- 日期工具（以 UTC 計算，避免時區誤差） ----------
const D = (y, m, d) => new Date(Date.UTC(y, m - 1, d));
const addDays = (dt, n) => new Date(dt.getTime() + n * 86400000);
const pad = (n, w = 2) => String(n).padStart(w, '0');
const fmtAD = (dt) => `${dt.getUTCFullYear()}/${pad(dt.getUTCMonth() + 1)}/${pad(dt.getUTCDate())}`;
const fmtROC = (dt) => `${dt.getUTCFullYear() - 1911}/${pad(dt.getUTCMonth() + 1)}/${pad(dt.getUTCDate())}`;
const daysInMonth = (y, m) => new Date(Date.UTC(y, m, 0)).getUTCDate();

// 資料期間：2026/08 ~ 2026/11（4 個月）；預設基準日將是 2026/11/30
const MONTHS = [[2026, 8], [2026, 9], [2026, 10], [2026, 11]];
const CUTOFF = D(2026, 11, 30);

// ---------- 統一編號：刻意產生「檢查碼無效」的 8 碼 ----------
function ubnValid(s) {
  const w = [1, 2, 1, 2, 1, 2, 4, 1];
  let sum = 0;
  for (let i = 0; i < 8; i++) { const p = Number(s[i]) * w[i]; sum += Math.floor(p / 10) + (p % 10); }
  // 同時排除舊制(%10)與新制(%5)規則，以及第 7 碼為 7 的特例
  const ok = (m) => sum % m === 0 || (s[6] === '7' && (sum + 1) % m === 0);
  return ok(10) || ok(5);
}
const usedUbn = new Set();
function makeInvalidUbn(leadingZero = false) {
  for (;;) {
    let s = leadingZero ? '0' : String(ri(1, 9));
    while (s.length < 8) s += String(ri(0, 9));
    if (!ubnValid(s) && !usedUbn.has(s)) { usedUbn.add(s); return s; }
  }
}

// ---------- 虛構名稱素材（隨機組字，明確標示「測試」） ----------
const NAME_CHARS = '岳翔岱禾晟崧鈺霈栩頡湧竣璞堯昶焱澔沅樺楓澄鑫錡鋐峪奕彥紘'.split('');
const NAME_KIND = ['螺絲工業', '五金', '精密', '扣件', '機械', '鐵材', '工具'];
const NAME_LEGAL = ['股份有限公司', '有限公司', '企業社'];
const SURNAMES = '林陳黃張李王吳劉蔡楊'.split('');
const ROADS = ['假想路', '虛構街', '測試大道', '範例路', '模擬街'];
const DISTRICTS = ['測試市甲區', '測試市乙區', '範例縣丙鎮', '虛構市丁區'];

const usedNames = new Set();
function makeCompanyName() {
  for (;;) {
    const n = `測試${pick(NAME_CHARS)}${pick(NAME_CHARS)}${pick(NAME_KIND)}${pick(NAME_LEGAL)}`;
    if (!usedNames.has(n)) { usedNames.add(n); return n; }
  }
}

// ---------- 業務員（我方，虛構） ----------
const REPS = ['測試業務甲', '測試業務乙', '測試業務丙', '測試業務丁'];
const BELOW_COST_REP = REPS[2]; // 異常 3：低於成本訂單集中在這位
const isLead = (e) => e === E_MARGIN_DROP || e === E_OVERDUE || e === E_BIG_RETURN; // 異常主角客戶，避免異常互相疊加

// ---------- 產品主檔（虛構品號，價格為合理量級） ----------
const PRODUCTS = [
  ['SC-M4-12', '十字盤頭螺絲 M4x12', 'PCS', 0.35],
  ['SC-M5-16', '十字盤頭螺絲 M5x16', 'PCS', 0.48],
  ['HB-M6-20', '六角螺栓 M6x20', 'PCS', 0.92],
  ['HB-M8-30', '六角螺栓 M8x30', 'PCS', 1.65],
  ['HB-M10-40', '六角螺栓 M10x40', 'PCS', 3.1],
  ['HN-M6', '六角螺帽 M6', 'PCS', 0.22],
  ['HN-M8', '六角螺帽 M8', 'PCS', 0.38],
  ['FW-M8', '平華司 M8', 'PCS', 0.12],
  ['SW-M8', '彈簧華司 M8', 'PCS', 0.15],
  ['SS-M6-25', '不鏽鋼內六角螺絲 M6x25', 'PCS', 2.4],
  ['AB-M10', '膨脹螺栓 M10', 'PCS', 4.8],
  ['TS-4x25', '自攻螺絲 4x25', '盒', 85],
  ['WS-5x40', '木螺絲 5x40', '盒', 120],
  ['RV-4x10', '拉釘 4x10', '盒', 95],
  ['WR-SET', '雜項螺絲（秤重）', 'KG', 62],
];

// ---------- 客戶（法人）建立 ----------
const N_ENTITIES = 35;
const entities = [];
const codes = shuffle(Array.from({ length: 60 }, (_, i) => `K${pad(i + 1, 3)}`));
for (let i = 0; i < N_ENTITIES; i++) {
  const name = makeCompanyName();
  const sur = pick(SURNAMES);
  entities.push({
    idx: i,
    name,
    ubn: makeInvalidUbn(i % 9 === 4), // 部分統編帶前導零（髒資料 D4）
    codes: [codes[i]],
    contact: `${sur}測試${pad(i + 1)}`,
    phone: `0${ri(2, 8)}-${ri(2000, 8999)}-${pad(ri(0, 9999), 4)}`,
    email: `buyer${pad(i + 1)}@cust${pad(i + 1)}.example`,
    address: `${pick(DISTRICTS)}${pick(ROADS)}${ri(1, 300)}號`,
    rep: REPS[i % REPS.length],
    terms: pick([30, 30, 60, 60, 90]), // 月結 N 天
    baseMargin: 0.16 + rand() * 0.18, // 16%~34%
    size: 0.5 + rand() * 1.5, // 訂單規模係數
  });
}

// 指定異常角色（以 index 固定，方便驗收）
const E_MARGIN_DROP = entities[3]; // 異常 1：毛利率逐月下滑
const E_OVERDUE = entities[7];     // 異常 2：帳款長期未收
const E_BIG_RETURN = entities[11]; // 異常 4：大額退貨
const E_DUP = entities[15];        // 髒資料 D5：同統編、兩個客戶代號、兩種名稱寫法
E_DUP.codes.push(codes[N_ENTITIES]);
// 第二種寫法：省略公司組織型態的簡稱＋尾端空白（業務手動建檔常見）
E_DUP.altName = `${E_DUP.name.replace(/(股份有限公司|有限公司|企業社)$/, '')} `;
E_MARGIN_DROP.size = 2.2; // 讓它有足夠收入，異常明顯
E_OVERDUE.terms = 30;
E_OVERDUE.size = 1.8;
E_BIG_RETURN.size = 3;
const MARGIN_DROP_BY_MONTH = { 8: 0.25, 9: 0.21, 10: 0.13, 11: 0.05 };

// ---------- 產生訂單列 ----------
const HEADER = ['單據日期', '訂單單號', '客戶代號', '客戶名稱', '統一編號', '聯絡人', '聯絡電話', 'Email', '送貨地址', '業務員',
  '品號', '品名', '數量', '單位', '單價', '單位成本', '未稅金額', '帳款到期日', '收款日期', '備註'];

const NOTES_PLAIN = ['', '', '', '', '', '急單', '分批出貨', '月底前交貨', '附材質證明', '含運'];
const rows = []; // 每筆為物件，最後才轉成字串
const manifest = { dirty: {}, anomaly: {} };
const mark = (bucket, key, row, why) => {
  (manifest[bucket][key] = manifest[bucket][key] || []).push({ row, why });
};

let orderSeq = 0;
function newOrderNo(dt) {
  orderSeq++;
  // 前導 0 的單號（髒資料：必須當文字保留）
  return `0${dt.getUTCFullYear() - 1911}${pad(dt.getUTCMonth() + 1)}${pad(orderSeq, 4)}`;
}
const round2 = (x) => Math.round(x * 100) / 100;

function makeLine(ent, dt, orderNo, opts = {}) {
  const [sku, pname, unit, baseCost] = opts.product || pick(PRODUCTS);
  // PCS 單價到小數 2 位、數量為 100 的倍數；盒、KG 用整數價格 → 未稅金額一律為整數元（台灣 ERP 常見）
  const intUnit = unit !== 'PCS';
  const rp = intUnit ? Math.round : round2;
  const step = intUnit ? 1 : 0.01;
  const cost = rp(baseCost * (0.95 + rand() * 0.1));
  let qty;
  if (unit === 'PCS') qty = ri(5, 120) * 100 * Math.max(1, Math.round(ent.size));
  else qty = ri(2, 40) * Math.max(1, Math.round(ent.size));
  if (opts.qty !== undefined) qty = opts.qty;
  let margin = opts.margin !== undefined ? opts.margin : ent.baseMargin + (rand() - 0.5) * 0.06;
  // 毛利率口徑：(單價−成本)÷單價 = margin → 單價 = 成本 ÷ (1 − margin)
  // （修正：初版誤用加成率 cost×(1+margin)，抽查時發現 A1 設計 25% 實算只有 19.9%）
  const price = rp(cost / (1 - margin));
  // 月結 N 天（台灣實務）：到期日 = 訂單月份往後 N/30 個月的月底（修正：初版用「月底 + N 天」）
  const dueM0 = dt.getUTCMonth() + ent.terms / 30; // 0-based 月份
  const dueY = dt.getUTCFullYear() + Math.floor(dueM0 / 12), dueM = (dueM0 % 12) + 1;
  const due = D(dueY, dueM, daysInMonth(dueY, dueM));
  // 低於成本時，確保四捨五入後單價仍嚴格低於成本（修正：0.21 成本 ×(−2%) 四捨五入後等於成本）
  let finalPrice = price;
  if (margin < 0 && finalPrice >= cost) finalPrice = rp(cost - step);
  const amount = Math.round(qty * finalPrice * 100) / 100; // 數量×單價，結果為整數元
  return {
    date: dt, orderNo, code: ent.codes[0], name: ent.name, ubn: ent.ubn, contact: ent.contact, phone: ent.phone,
    email: ent.email, address: ent.address, rep: opts.rep || ent.rep, sku, pname, qty, unit, price: finalPrice, cost,
    amount, due, paid: null, unpaid: !!opts.unpaid, note: pick(NOTES_PLAIN), ent,
  };
}

for (const [y, m] of MONTHS) {
  for (const ent of entities) {
    const nOrders = (ent === E_MARGIN_DROP || ent === E_OVERDUE || (ent === E_BIG_RETURN && m === 10)) ? 2 : (chance(0.15) ? 0 : ri(1, 2));
    for (let o = 0; o < nOrders; o++) {
      const dt = D(y, m, ri(1, daysInMonth(y, m)));
      const orderNo = newOrderNo(dt);
      const nLines = ri(1, 3);
      const prods = shuffle(PRODUCTS).slice(0, nLines); // 同一張單不重複品號（答案檔以 單號+品號 定位）
      for (let l = 0; l < nLines; l++) {
        const opts = { product: prods[l] };
        if (ent === E_MARGIN_DROP) opts.margin = MARGIN_DROP_BY_MONTH[m] + (rand() - 0.5) * 0.02;
        if (ent === E_OVERDUE) opts.unpaid = true;
        const row = makeLine(ent, dt, orderNo, opts);
        rows.push(row);
        if (ent === E_MARGIN_DROP) mark('anomaly', 'A1_毛利率逐月下滑', row, `${m} 月設計毛利率約 ${Math.round(MARGIN_DROP_BY_MONTH[m] * 100)}%`);
        if (ent === E_OVERDUE) mark('anomaly', 'A2_帳款長期未收', row, '全部未收款，30 天票期');
      }
    }
  }
}

// 異常 3：測試業務丙 的低於成本訂單（約 10 筆，跨多家客戶）
{
  const targets = entities.filter((e) => e.rep === BELOW_COST_REP && !isLead(e));
  for (let i = 0; i < 10; i++) {
    const ent = targets[i % targets.length];
    const [y, m] = pick(MONTHS);
    const dt = D(y, m, ri(1, daysInMonth(y, m)));
    const row = makeLine(ent, dt, newOrderNo(dt), { margin: -(0.03 + rand() * 0.12) });
    rows.push(row);
    mark('anomaly', 'A3_業務丙低於成本訂單集中', row, `單價低於成本約 ${Math.round((1 - row.price / row.cost) * 100)}%`);
  }
  // 其他業務各 1 筆零星低於成本（雜訊，較真實）
  for (const rep of REPS.filter((r) => r !== BELOW_COST_REP)) {
    const ent = entities.find((e) => e.rep === rep && !isLead(e));
    const dt = D(2026, 10, ri(1, 31));
    const row = makeLine(ent, dt, newOrderNo(dt), { margin: -0.02 });
    rows.push(row);
    mark('anomaly', 'A3_其他業務零星低於成本（雜訊）', row, '單價低於成本約 2%');
  }
}

// 異常 4：大額退貨。9 月先出貨 60,000 PCS，10 月因品質異常退回一部分（退貨一定對應先前的出貨）
const monthRevenue = (ent, y, m) => rows.filter((r) => r.ent === ent && r.date.getUTCFullYear() === y && r.date.getUTCMonth() + 1 === m)
  .reduce((a, r) => a + r.amount, 0);
{
  const ent = E_BIG_RETURN;
  const prod = PRODUCTS[4]; // 六角螺栓 M10x40
  const sold = makeLine(ent, D(2026, 9, 8), newOrderNo(D(2026, 9, 8)), { product: prod, qty: 60000 });
  rows.push(sold);
  mark('anomaly', 'A4_大額退貨', sold, '9 月原始出貨 60,000 PCS');
  // 退貨量：最多 25,000，且保留 10 月收入至少三成（避免收入變負，毛利率失去意義）
  const octRev = monthRevenue(ent, 2026, 10);
  const maxQty = Math.floor((octRev * 0.7) / sold.price / 100) * 100;
  const retQty = Math.min(25000, maxQty);
  const ret = makeLine(ent, D(2026, 10, 18), newOrderNo(D(2026, 10, 18)), { product: prod, qty: -retQty });
  ret.price = sold.price; ret.cost = sold.cost; ret.amount = Math.round(-retQty * sold.price * 100) / 100;
  ret.note = '品質異常整批退回';
  rows.push(ret);
  mark('anomaly', 'A4_大額退貨', ret, `10/18 退回 ${retQty.toLocaleString('en-US')} PCS，沖減 10 月收入與成本`);
  // 一般小額退貨 3 筆：從既有出貨挑一筆，下個月退回約三成，且該月收入仍需為正
  const pool = shuffle(rows.filter((r) => r.qty > 0 && r.unit === 'PCS' && r.ent !== ent && r.ent !== E_MARGIN_DROP && r.ent !== E_OVERDUE && r.date.getUTCMonth() + 1 <= 10));
  let made = 0;
  for (const src of pool) {
    if (made >= 3) break;
    const y = 2026, m = src.date.getUTCMonth() + 2;
    const q = Math.max(100, Math.round((src.qty * 0.3) / 100) * 100);
    const rev = monthRevenue(src.ent, y, m);
    if (rev - q * src.price <= 0) continue;
    const d2 = D(y, m, ri(1, daysInMonth(y, m)));
    const r = makeLine(src.ent, d2, newOrderNo(d2), { product: PRODUCTS.find((p) => p[0] === src.sku), qty: -q });
    r.price = src.price; r.cost = src.cost; r.amount = Math.round(-q * src.price * 100) / 100; r.note = '退貨';
    rows.push(r);
    mark('dirty', 'D0_一般小額退貨（負數量）', r, `退回 ${q} PCS（對應先前出貨），負數列直接沖減`);
    made++;
  }
}

// ---------- 付款：以「訂單」為單位，同一張單一次收齊 ----------
{
  const byOrder = {};
  for (const r of rows) (byOrder[r.orderNo] = byOrder[r.orderNo] || []).push(r);
  for (const list of Object.values(byOrder)) {
    const first = list[0];
    if (first.qty < 0 || list.some((r) => r.unpaid)) continue;
    let paid = null;
    const onTime = first.ent === E_MARGIN_DROP || first.ent === E_BIG_RETURN; // 主角客戶準時付款，避免異常互相干擾
    if (onTime) { if (first.due <= CUTOFF) paid = addDays(first.due, -ri(0, 8)); }
    else if (first.due <= addDays(CUTOFF, 25) && chance(0.92)) paid = addDays(first.due, ri(-8, 12));
    if (paid && paid < first.date) paid = addDays(first.date, 3);
    for (const r of list) r.paid = paid;
  }
}

// ---------- 注入髒資料 ----------
const normal = () => rows.filter((r) => !r._dirty && r.qty > 0 && r.ent !== E_OVERDUE);
const takeRows = (n, filter = () => true) => shuffle(normal().filter(filter)).slice(0, n).map((r) => { r._dirty = true; return r; });

// D2 日期：約 30% 的列改用民國年格式（同列所有日期欄一致）
// 以「訂單」為單位決定格式（模擬不同批次匯出），同一張單的日期格式一致
const rocByOrder = {};
for (const r of rows) { if (!(r.orderNo in rocByOrder)) rocByOrder[r.orderNo] = chance(0.3); r.roc = rocByOrder[r.orderNo]; }
manifest.dirty['D2_民國年與西元混用'] = [{ row: null, why: `約 ${rows.filter((r) => r.roc).length} 列使用民國年格式（以訂單為單位）` }];

// D3 全形數量
for (const r of takeRows(6)) { r.qtyFullWidth = true; mark('dirty', 'D3_全形數字數量', r, '數量為全形數字'); }

// D5 同統編不同代號、不同名稱寫法
for (const r of rows.filter((x) => x.ent === E_DUP)) {
  if (chance(0.5)) { r.code = E_DUP.codes[1]; r.name = E_DUP.altName; mark('dirty', 'D5_同統編重複建檔', r, `代號 ${r.code}、名稱寫法不同`); }
}

// D6 單價空白（可由 未稅金額÷數量 回推）
for (const r of takeRows(6)) { r.priceBlank = true; mark('dirty', 'D6_單價空白需回推', r, '單價空白'); }

// D7 數量為 0 且單價空白（無法回推 → 應列待處理）
for (const r of takeRows(2)) { r.qty = 0; r.priceBlank = true; r.amount = 0; mark('dirty', 'D7_數量為零且單價空白', r, '應列待處理，不可補零'); }

// D8 統編空白（無法合併法人 → 應列待處理）
for (const r of takeRows(2)) { r.ubnBlank = true; mark('dirty', 'D8_統編空白', r, '應列待處理，不可硬合併'); }

// D9 欄位前後空白
for (const r of takeRows(8)) { r.name = `  ${r.name} `; r.padUbn = true; mark('dirty', 'D9_欄位前後空白', r, '客戶名稱與統編前後有空白'); }

// D10 備註含逗號、引號、換行、甚至電話與客戶名（說明備註為何不可帶出）
const NASTY_NOTES = [
  (r) => `依 9/1 報價, 單價 ${r.price} 元, 含運`,
  (r) => `改送二廠\n請先聯絡${r.contact} ${r.phone}`,
  (r) => `"特急" 客戶${r.name.trim()}指定`,
  () => '分兩批: 第一批 10/5, 第二批 10/20',
];
for (const r of takeRows(8)) { r.note = pick(NASTY_NOTES)(r); mark('dirty', 'D10_備註含逗號引號換行與個資', r, '需正確解析 CSV 引號；含價格／電話／客戶名'); }

// D11 單位成本空白（缺必要計算欄位 → 應列待處理）
for (const r of takeRows(1)) { r.costBlank = true; mark('dirty', 'D11_單位成本空白', r, '應列待處理'); }

// D12 未稅金額帶千分位逗號
for (const r of takeRows(3, (x) => Math.abs(x.amount) >= 1000)) { r.amountComma = true; mark('dirty', 'D12_金額千分位逗號', r, '如 "12,300"'); }

const isPendingRow = (r) => r.ubnBlank || r.costBlank || (r.qty === 0 && r.priceBlank);
// D13 收款日期晚於基準日（12 月才收款 → 依口徑視為未收）
{
  const cands = rows.filter((r) => r.paid && r.paid > CUTOFF);
  for (const r of cands) mark('dirty', 'D13_收款日期晚於基準日', r, `收款 ${fmtAD(r.paid)}，基準日前視為未收${isPendingRow(r) ? '（此列另屬待處理）' : ''}`);
}

// ---------- 排序、單號依日期重編、序列化 ----------
rows.sort((a, b) => a.date - b.date || a.orderNo.localeCompare(b.orderNo));
// 單號流水號照日期遞增（修正：初版依產生順序編號，9 月單號可能比 11 月大）
{
  const renum = {}; let seq = 0;
  for (const r of rows) {
    if (!(r.orderNo in renum)) { seq++; renum[r.orderNo] = `0${r.date.getUTCFullYear() - 1911}${pad(r.date.getUTCMonth() + 1)}${pad(seq, 4)}`; }
    r.orderNo = renum[r.orderNo];
  }
}

const FW = '０１２３４５６７８９';
const toFullWidth = (s) => String(s).replace(/[0-9]/g, (d) => FW[Number(d)]);
const fmtNum = (x) => (Number.isInteger(x) ? String(x) : String(round2(x)));
const withComma = (x) => Number(x).toLocaleString('en-US', { maximumFractionDigits: 2 });

function toFields(r) {
  const f = r.roc ? fmtROC : fmtAD;
  return [
    f(r.date), r.orderNo, r.code, r.name,
    r.ubnBlank ? '' : (r.padUbn ? ` ${r.ubn} ` : r.ubn),
    r.contact, r.phone, r.email, r.address, r.rep,
    r.sku, r.pname,
    r.qtyFullWidth ? toFullWidth(r.qty) : String(r.qty),
    r.unit,
    r.priceBlank ? '' : fmtNum(r.price),
    r.costBlank ? '' : fmtNum(r.cost),
    r.amountComma ? withComma(r.amount) : fmtNum(r.amount),
    f(r.due),
    r.paid ? f(r.paid) : '',
    r.note,
  ];
}
const csvCell = (v) => {
  const s = String(v ?? '');
  return /[",\r\n]|^\s|\s$/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
const lines = [HEADER, ...rows.map(toFields)].map((cols) => cols.map(csvCell).join(','));
const csv = '\uFEFF' + lines.join('\r\n') + '\r\n';

fs.mkdirSync(path.dirname(OUT), { recursive: true });
fs.writeFileSync(OUT, csv, 'utf8');

// ---------- 統計與自我檢查 ----------
const ubnSet = new Set(rows.map((r) => r.ubn));
const stats = {
  seed: SEED, rows: rows.length, entities: ubnSet.size, customerCodes: new Set(rows.map((r) => r.code)).size,
  months: MONTHS.map(([y, m]) => `${y}-${pad(m)}`).join(', '),
};
const problems = [];
if (stats.rows < 300) problems.push('列數不足 300');
if (stats.entities < 30) problems.push('客戶數不足 30');
if (MONTHS.length < 3) problems.push('月份不足 3');
if ([...ubnSet].some(ubnValid)) problems.push('有統編通過檢查碼');
if (rows.some((r) => !r.email.endsWith('.example'))) problems.push('Email 非 .example');
if (Object.keys(manifest.dirty).length < 5) problems.push('髒資料不足 5 種');
if (Object.keys(manifest.anomaly).filter((k) => !k.includes('雜訊')).length < 3) problems.push('業務異常不足 3 個');
console.log(JSON.stringify(stats));
if (problems.length) { console.error('自我檢查失敗：', problems.join('；')); process.exit(1); }

// ---------- 依題目口徑計算預期值（基準日 2026/11/30） ----------
const isPending = (r) => r.ubnBlank || r.costBlank || (r.qty === 0 && r.priceBlank);
const pendingReason = (r) => (r.ubnBlank ? '統編空白' : r.costBlank ? '單位成本空白' : '數量為零且單價空白，無法回推');
const ym = (dt) => `${dt.getUTCFullYear()}-${pad(dt.getUTCMonth() + 1)}`;
const pct = (x) => (x === undefined ? '無交易' : x === null ? '不適用' : (x * 100).toFixed(1) + '%');
const money = (x) => Math.round(x).toLocaleString('en-US');
function computeExpected() {
  const valid = rows.filter((r) => !isPending(r) && r.date <= CUTOFF);
  const monthsList = MONTHS.map(([y, m]) => `${y}-${pad(m)}`);
  const byEnt = new Map();
  const total = {};
  for (const r of valid) {
    const k = ym(r.date);
    const e = byEnt.get(r.ubn) || { ent: r.ent, m: {} }; byEnt.set(r.ubn, e);
    e.m[k] = e.m[k] || { rev: 0, cost: 0 }; e.m[k].rev += r.amount; e.m[k].cost += r.qty * r.cost;
    total[k] = total[k] || { rev: 0, cost: 0 }; total[k].rev += r.amount; total[k].cost += r.qty * r.cost;
  }
  const gm = (x) => (!x ? undefined : x.rev === 0 ? null : (x.rev - x.cost) / x.rev);
  const negative = [];
  for (const [ubn, e] of byEnt) for (const k of monthsList) { const g = gm(e.m[k]); if (e.m[k] && (g === null || g < 0 || e.m[k].rev < 0)) negative.push({ ubn, name: e.ent.name, k, rev: e.m[k].rev, g }); }
  // 逾期以「訂單（帳款）」計筆數（決策 F），金額為該單正數明細合計
  const overdue = new Map();
  for (const r of valid) {
    if (r.amount <= 0) continue;
    const unpaid = !r.paid || r.paid > CUTOFF;
    if (!unpaid || !(r.due < CUTOFF)) continue;
    const days = Math.round((CUTOFF - r.due) / 86400000);
    const o = overdue.get(r.ubn) || { name: r.ent.name, orders: new Set(), lines: 0, amt: 0, max: 0 }; overdue.set(r.ubn, o);
    o.orders.add(r.orderNo); o.lines++; o.amt += r.amount; o.max = Math.max(o.max, days);
  }
  for (const o of overdue.values()) o.n = o.orders.size;
  // 毛利異常（決策 D）：較前月下降 ≥ 5 個百分點（兩個月收入都 > 0），或當月毛利率為負（收入 > 0）
  const flags = [];
  for (const [ubn, e] of byEnt) {
    monthsList.forEach((k, i) => {
      const cur = e.m[k]; if (!cur || cur.rev <= 0) return;
      const g = (cur.rev - cur.cost) / cur.rev;
      const prev = i > 0 ? e.m[monthsList[i - 1]] : null;
      const pg = prev && prev.rev > 0 ? (prev.rev - prev.cost) / prev.rev : null;
      const why = [];
      if (pg !== null && (pg - g) * 100 >= 5) why.push(`較前月降 ${((pg - g) * 100).toFixed(1)} 個百分點`);
      if (g < 0) why.push('當月毛利率為負');
      if (why.length) flags.push({ ubn, name: e.ent.name, k, g, why: why.join('、') });
    });
  }
  const below = valid.filter((r) => r.qty > 0 && r.price < r.cost);
  const byRep = {}; for (const r of below) byRep[r.rep] = (byRep[r.rep] || 0) + 1;
  const pending = rows.filter(isPending).map((r) => ({ order: r.orderNo, sku: r.sku, why: pendingReason(r) }));
  return { monthsList, byEnt, total, gm, negative, overdue, below, byRep, pending, flags };
}
const EXP = computeExpected();
const entRows = (ubn) => { const e = EXP.byEnt.get(ubn); return EXP.monthsList.map((k) => pct(EXP.gm(e.m[k]))).join(' → '); };

// ---------- 驗收答案 ----------
if (WRITE_KEY) {
  const sec = (title, obj) => Object.entries(obj).map(([k, list]) =>
    `### ${k}（${list.length} 筆）\n| 訂單單號 | 品號 | 說明 |\n|---|---|---|\n` +
    list.map((x) => `| ${x.row ? x.row.orderNo : '(全檔)'} | ${x.row ? x.row.sku : ''} | ${x.why.replace(/\n/g, ' ')} |`).join('\n')).join('\n\n');
  const ent = (e) => `${e.name}（統編 ${e.ubn}，代號 ${e.codes.join('、')}）`;
  const md = `# 假資料驗收答案（自動產生，請勿手改）

> ⚠ 本檔與 \`${OUT}\` 皆為**虛構測試資料**，由 \`scripts/generate-data.js --seed ${SEED}\` 產生，可重跑重現。
> 公司、人名、統編、電話、Email、地址均為隨機組字；統編刻意不通過檢查碼；Email 一律 .example 網域。

## 規模
- 期間：${stats.months}（預設結帳基準日 2026/11/30）
- 明細列數：${stats.rows}
- 法人數（依統編）：${stats.entities}；客戶代號數：${stats.customerCodes}

## 業務異常（老闆會想知道的事）
- **A1 毛利率逐月下滑**：${ent(E_MARGIN_DROP)}，依口徑實算 ${entRows(E_MARGIN_DROP.ubn)}
- **A2 帳款長期未收**：${ent(E_OVERDUE)}，月結 30 天、全部未收款；依口徑逾期 ${EXP.overdue.get(E_OVERDUE.ubn).n} 筆帳款（訂單）、${money(EXP.overdue.get(E_OVERDUE.ubn).amt)} 元、最長 ${EXP.overdue.get(E_OVERDUE.ubn).max} 天
- **A3 低於成本訂單集中在單一業務**：依口徑共 ${EXP.below.length} 筆，${Object.entries(EXP.byRep).map(([k, v]) => `${k} ${v} 筆`).join('、')}
- **A4 大額退貨**：${ent(E_BIG_RETURN)}，9 月出貨 60,000 PCS，10/18 退回一部分；10 月收入 ${money(EXP.byEnt.get(E_BIG_RETURN.ubn).m['2026-10'].rev)} 元，逐月毛利率 ${entRows(E_BIG_RETURN.ubn)}

## 髒資料
- **D1 BOM**：檔案開頭帶 UTF-8 BOM
- **D4 前導零**：訂單單號全部以 0 開頭；部分統編以 0 開頭；電話以 0 開頭
- **D5 同統編重複建檔**：${ent(E_DUP)}，第二種名稱寫法為「${E_DUP.altName}」
- 其餘見下表

${sec('dirty', manifest.dirty)}

## 業務異常明細
${sec('anomaly', manifest.anomaly)}

## 依口徑計算的預期結果（基準日 2026/11/30，供驗收報表數字）
> 由產生腳本依題目「月結計算口徑」計算；待處理列不納入計算。網站與獨立驗算腳本都應得到相同數字。

### 全公司逐月
| 月份 | 收入 | 成本 | 毛利率 |
|---|---|---|---|
${EXP.monthsList.map((k) => `| ${k} | ${money(EXP.total[k].rev)} | ${money(EXP.total[k].cost)} | ${pct(EXP.gm(EXP.total[k]))} |`).join('\n')}

### 毛利異常（決策 D：較前月下降 ≥ 5 個百分點，或當月毛利率為負；收入 ≤ 0 不判定）
| 客戶（統編） | 月份 | 毛利率 | 觸發規則 |
|---|---|---|---|
${EXP.flags.map((x) => `| ${x.name}（${x.ubn}） | ${x.k} | ${pct(x.g)} | ${x.why} |`).join('\n')}

### 副作用：毛利率為負或收入不為正的「客戶×月」（報表也應標出）
| 客戶（統編） | 月份 | 收入 | 毛利率 |
|---|---|---|---|
${EXP.negative.map((x) => `| ${x.name}（${x.ubn}） | ${x.k} | ${money(x.rev)} | ${pct(x.g)} |`).join('\n') || '| （無） | | | |'}

### 逾期帳款（依客戶）
| 客戶（統編） | 筆數（訂單） | 明細列 | 金額 | 最長逾期天數 |
|---|---|---|---|---|
${[...EXP.overdue.entries()].sort((a, b) => b[1].amt - a[1].amt).map(([u, o]) => `| ${o.name}（${u}） | ${o.n} | ${o.lines} | ${money(o.amt)} | ${o.max} |`).join('\n')}

### 低於成本訂單（${EXP.below.length} 筆）
| 訂單單號 | 品號 | 業務員 | 單價 | 單位成本 |
|---|---|---|---|---|
${EXP.below.map((r) => `| ${r.orderNo} | ${r.sku} | ${r.rep} | ${r.price} | ${r.cost} |`).join('\n')}

### 待處理（${EXP.pending.length} 筆，不納入計算）
| 訂單單號 | 品號 | 原因 |
|---|---|---|
${EXP.pending.map((x) => `| ${x.order} | ${x.sku} | ${x.why} |`).join('\n')}

## 情境備註
- 匯出時間假設為 12 月月結後（約 12/28），所以收款日期可能落在 12 月，但訂單只到 11 月。
- 到期日依「月結 N 天」：訂單月份往後 N/30 個月的月底。
- 電話號碼為隨機產生的虛構號碼，格式擬真，若與真實號碼相同純屬巧合。
`;
  fs.mkdirSync(path.dirname(KEY_OUT), { recursive: true });
  fs.writeFileSync(KEY_OUT, md, 'utf8');
}
