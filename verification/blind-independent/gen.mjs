// 獨立盲測檔產生器（評審端模擬）— 全部為虛構測試資料
// 用法：node gen.mjs   → 產生 blindA.csv、blindB.csv
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const HEADER = ['單據日期','訂單單號','客戶代號','客戶名稱','統一編號','聯絡人','聯絡電話','Email','送貨地址','業務員','品號','品名','數量','單位','單價','單位成本','未稅金額','帳款到期日','收款日期','備註'];

function rng(seed) { let s = seed >>> 0; return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 2 ** 32; }; }

// 台灣統編檢查碼（用來「刻意產生無效」）
function taxIdValid(id) {
  const w = [1,2,1,2,1,2,4,1]; let sum = 0;
  for (let i = 0; i < 8; i++) { const p = Number(id[i]) * w[i]; sum += Math.floor(p / 10) + (p % 10); }
  if (sum % 5 === 0) return true;
  if (id[6] === '7' && (sum + 1) % 5 === 0) return true;
  return false;
}
function invalidTaxId(r, leadingZero) {
  for (;;) {
    let id = leadingZero ? '0' : String(1 + Math.floor(r() * 9));
    while (id.length < 8) id += String(Math.floor(r() * 10));
    if (!taxIdValid(id)) return id;
  }
}

const pad = (n, w = 2) => String(n).padStart(w, '0');
const iso = (d) => `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
const addDays = (d, n) => new Date(d.getTime() + n * 86400000);
function fmtDate(d, style) {
  if (!d) return '';
  const y = d.getUTCFullYear(), m = pad(d.getUTCMonth() + 1), dd = pad(d.getUTCDate());
  return style === 'roc' ? `${y - 1911}/${m}/${dd}` : `${y}/${m}/${dd}`;
}
const toFull = (s) => String(s).replace(/[0-9]/g, (c) => String.fromCharCode(c.charCodeAt(0) + 0xFEE0));
const thou = (n) => { const [i, f] = String(n).split('.'); return i.replace(/\B(?=(\d{3})+(?!\d))/g, ',') + (f ? '.' + f : ''); };
function csvField(v) { const s = String(v ?? ''); return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; }

const PRODUCTS = [
  ['SC-M3-10', '測試十字螺絲 M3x10', '支', 1.2], ['SC-M4-16', '測試六角螺栓 M4x16', '支', 2.5],
  ['NT-M6', '測試六角螺帽 M6', '個', 0.8], ['WS-08', '測試彈簧墊圈 8mm', '個', 0.5],
  ['BT-M8-40', '測試內六角螺栓 M8x40', '支', 6.5], ['AN-12', '測試膨脹壁虎 12mm', '組', 18],
  ['RV-04', '測試鋁拉釘 4mm', '盒', 320], ['TP-ST', '測試自攻螺絲 ST4.2', '盒', 450],
];
const SURN = ['測試甲', '測試乙', '測試丙', '測試丁', '測試戊', '測試己', '測試庚', '測試辛'];

function makeCustomers(r, n, prefix, codePrefix) {
  const list = [];
  for (let i = 1; i <= n; i++) {
    const tag = pad(i);
    list.push({
      code: `${codePrefix}${pad(i, 3)}`,
      name: `${prefix}客戶${tag}號五金有限公司`,
      taxId: invalidTaxId(r, i % 7 === 0),
      contact: `${SURN[i % SURN.length]}窗口${tag}`,
      phone: `0${2 + (i % 7)}-${pad(Math.floor(r() * 9000) + 1000, 4)}-${pad(Math.floor(r() * 9000) + 1000, 4)}`,
      email: `buyer${tag}@${prefix.toLowerCase()}cust${tag}.example`,
      addr: `測試市虛構區假想路${i}段${10 + i}號`,
    });
  }
  return list;
}

function buildRows(cfg) {
  const r = rng(cfg.seed);
  const custs = makeCustomers(r, cfg.nCust, cfg.prefix, cfg.codePrefix);
  const rows = []; let orderSeq = cfg.orderStart;
  const months = cfg.months; // [[y,m],...]
  for (const [y, m] of months) {
    for (const c of custs) {
      const nOrders = 1 + Math.floor(r() * cfg.ordersPerCustMonth);
      for (let k = 0; k < nOrders; k++) {
        const day = 1 + Math.floor(r() * 27);
        const date = new Date(Date.UTC(y, m - 1, day));
        const order = `${cfg.orderPrefix}${pad(orderSeq++, 7)}`;
        const due = addDays(date, r() < 0.5 ? 30 : 60);
        let paid = due < cfg.baseDate ? (r() < 0.93) : (r() < 0.3);
        let receipt = paid ? addDays(due, -Math.floor(r() * 10)) : null;
        if (receipt && receipt > cfg.baseDate) receipt = addDays(cfg.baseDate, -1);
        const nLines = 1 + Math.floor(r() * 3); const sp = cfg.sales[Math.floor(r() * cfg.sales.length)];
        for (let l = 0; l < nLines; l++) {
          const p = PRODUCTS[Math.floor(r() * PRODUCTS.length)];
          const qty = p[3] > 100 ? 1 + Math.floor(r() * 20) : 100 * (1 + Math.floor(r() * 30));
          const price = Math.round(p[3] * (1.25 + r() * 0.35) * 10) / 10;
          const cost = Math.round(p[3] * 100) / 100;
          rows.push({ date, order, cust: c, sales: sp, pno: p[0], pname: p[1], unit: p[2], qty, price, cost, amount: Math.round(qty * price), due, receipt, note: '' });
        }
      }
    }
  }
  return { rows, custs, r };
}

// ---------- 檔 A ----------
function fileA() {
  const baseDate = new Date(Date.UTC(2026, 7, 31)); // 2026-08-31
  const { rows, custs, r } = buildRows({ seed: 20261224, nCust: 30, prefix: 'A', codePrefix: 'CA', orderPrefix: 'SO', orderStart: 120, months: [[2026, 6], [2026, 7], [2026, 8]], ordersPerCustMonth: 3, sales: ['測試業務甲', '測試業務乙', '測試業務丙'], baseDate });
  const c = (i) => custs[i - 1];
  // 異常1：A05 毛利下滑（8 月單位成本暴漲）
  for (const x of rows) if (x.cust === c(5) && x.date.getUTCMonth() === 7) x.cost = Math.round(x.price * 0.97 * 100) / 100;
  // 異常2：A12 逾期多筆（6、7 月未收）
  for (const x of rows) if (x.cust === c(12) && x.date.getUTCMonth() <= 6) x.receipt = null;
  // 異常3：測試業務乙 低於成本（指定幾列）
  let n = 0;
  for (const x of rows) if (x.sales === '測試業務乙' && x.date.getUTCMonth() === 7 && n < 6 && x.cust !== c(5)) { x.price = Math.round(x.cost * 0.85 * 100) / 100; x.amount = Math.round(x.qty * x.price); x.note = '老闆口頭同意,先出貨'; n++; }
  // 髒：重複建檔（同統編，不同代號與名稱寫法）— A03 後半段改用 CA903 與「(股)」寫法
  const dup3 = { ...c(3), code: 'CA903', name: c(3).name.replace('有限公司', '(有)') + ' ' };
  const dup8 = { ...c(8), code: 'CA908', name: '  ' + c(8).name.replace('五金有限公司', '五金') };
  rows.forEach((x, i) => { if (x.cust === c(3) && i % 2 === 0) x.cust = dup3; if (x.cust === c(8) && x.date.getUTCMonth() === 7) x.cust = dup8; });
  // 退貨：A07 7 月退貨一筆（已沖帳，收款空白、到期日已過）
  const retBase = rows.find((x) => x.cust === c(7) && x.date.getUTCMonth() === 6);
  rows.push({ ...retBase, order: 'SR0000901', qty: -200, amount: Math.round(-200 * retBase.price), note: '品質不良退貨', receipt: null, due: new Date(Date.UTC(2026, 6, 20)) });
  // 到期日＝基準日（不算逾期）
  rows.push({ ...rows.find((x) => x.cust === c(20)), date: new Date(Date.UTC(2026, 7, 1)), order: 'SO0009001', due: baseDate, receipt: null, note: '到期日剛好月底' });
  // 單價空白（回推）：挑 8 列
  const blankPrice = []; rows.forEach((x, i) => { if (i % 41 === 5 && x.qty > 0) { x.priceBlank = true; blankPrice.push(i); } });
  // 回推後非整數且低於成本：A15 7 月一列 金額 1000 / 數量 3 = 333.33，成本 340
  rows.push({ date: new Date(Date.UTC(2026, 6, 15)), order: 'SO0009002', cust: c(15), sales: '測試業務丙', pno: 'RV-04', pname: '測試鋁拉釘 4mm', unit: '盒', qty: 3, price: null, priceBlank: true, cost: 340, amount: 1000, due: new Date(Date.UTC(2026, 7, 14)), receipt: new Date(Date.UTC(2026, 7, 10)), note: '樣品價' });
  // 全形數量：挑幾列
  rows.forEach((x, i) => { if (i % 29 === 3 && x.qty > 0) x.fullQty = true; });
  // 待處理列
  const tpl = rows.find((x) => x.cust === c(10));
  rows.push({ ...tpl, order: 'SO0009101', cust: { ...c(10), taxId: '' }, note: '統編漏填' });
  rows.push({ ...tpl, order: 'SO0009102', cust: { ...c(11), taxId: '' }, qty: 500, amount: 1500, price: 3, note: '新客戶未建檔' });
  rows.push({ ...tpl, order: 'SO0009103', cust: c(13), qty: 0, price: null, priceBlank: true, amount: 0, note: '數量待確認' });
  rows.push({ ...tpl, order: 'SO0009104', cust: c(14), cost: null, note: '成本未建' });
  // 備註
  rows.forEach((x, i) => { if (!x.note && i % 17 === 0) x.note = '急件 請先出'; });
  rows.sort((a, b) => a.date - b.date || a.order.localeCompare(b.order));
  const lines = [HEADER.join(',')];
  rows.forEach((x, i) => {
    const st = () => (r() < 0.5 ? 'roc' : 'ad');
    const qty = x.fullQty ? toFull(x.qty) : String(x.qty);
    lines.push([fmtDate(x.date, st()), x.order, x.cust.code, x.cust.name, x.cust.taxId, x.cust.contact, x.cust.phone, x.cust.email, x.cust.addr, x.sales, x.pno, x.pname, qty, x.unit, x.priceBlank || x.price == null ? '' : x.price, x.cost == null ? '' : x.cost, x.amount, fmtDate(x.due, st()), fmtDate(x.receipt, st()), x.note].map(csvField).join(','));
  });
  writeFileSync(join(HERE, 'blindA.csv'), '\uFEFF' + lines.join('\r\n') + '\r\n', 'utf8');
  return lines.length - 1;
}

// ---------- 檔 B ----------
function fileB() {
  const baseDate = new Date(Date.UTC(2026, 1, 28)); // 2026-02-28
  const { rows, custs, r } = buildRows({ seed: 77001, nCust: 40, prefix: 'B', codePrefix: 'K', orderPrefix: '', orderStart: 5000, months: [[2025, 11], [2025, 12], [2026, 1], [2026, 2]], ordersPerCustMonth: 2, sales: ['測試業務子', '測試業務丑', '測試業務寅', '測試業務卯'], baseDate });
  const c = (i) => custs[i - 1];
  // 異常1：B07 2026-01 毛利率為負（單價壓低到成本以下）
  for (const x of rows) if (x.cust === c(7) && x.date.getUTCFullYear() === 2026 && x.date.getUTCMonth() === 0) { x.price = Math.round(x.cost * 0.8 * 100) / 100; x.amount = Math.round(x.qty * x.price); x.note = '配合客戶年度議價, "專案價"'; }
  // 異常2：B15 2026-02 收入為零（同月出貨後全數退回）
  for (let i = rows.length - 1; i >= 0; i--) if (rows[i].cust === c(15) && rows[i].date.getUTCFullYear() === 2026 && rows[i].date.getUTCMonth() === 1) rows.splice(i, 1);
  const b15 = { date: new Date(Date.UTC(2026, 1, 3)), order: '0009501', cust: c(15), sales: '測試業務丑', pno: 'TP-ST', pname: '測試自攻螺絲 ST4.2', unit: '盒', qty: 10, price: 600, cost: 450, amount: 6000, due: new Date(Date.UTC(2026, 2, 5)), receipt: null, note: '' };
  rows.push(b15, { ...b15, date: new Date(Date.UTC(2026, 1, 10)), order: '0009502', qty: -10, amount: -6000, note: '整批退回\n客戶產線停工' });
  // 異常3：B22 大額逾期（11、12 月全部未收）；另 B30 收款日晚於基準日（視為未收）
  for (const x of rows) if (x.cust === c(22) && x.date.getUTCFullYear() === 2025) x.receipt = null;
  for (const x of rows) if (x.cust === c(30) && x.date.getUTCFullYear() === 2025 && x.date.getUTCMonth() === 11) x.receipt = new Date(Date.UTC(2026, 2, 6));
  // 低於成本：業務寅 散落幾筆
  let n = 0; for (const x of rows) if (x.sales === '測試業務寅' && x.date.getUTCMonth() === 11 && n < 4 && x.cust !== c(7)) { x.price = Math.round(x.cost * 0.9 * 100) / 100; x.amount = Math.round(x.qty * x.price); n++; }
  // 重複建檔：B04 部分列用 K904 與「股份有限公司」寫法；B33 名稱有全形括號
  rows.forEach((x, i) => { if (x.cust === c(4) && i % 3 === 0) x.cust = { ...c(4), code: 'K904', name: c(4).name.replace('有限公司', '股份有限公司') }; if (x.cust === c(33) && x.date.getUTCMonth() === 0) x.cust = { ...c(33), code: 'K933', name: c(33).name + '（舊）' }; });
  // 到期日＝基準日、未收
  rows.push({ ...rows.find((x) => x.cust === c(25)), date: new Date(Date.UTC(2026, 0, 29)), order: '0009601', due: baseDate, receipt: null, note: '' });
  // 退貨未收款（不計逾期）
  const rt = rows.find((x) => x.cust === c(18) && x.date.getUTCMonth() === 10);
  rows.push({ ...rt, date: new Date(Date.UTC(2025, 11, 2)), order: '0009602', qty: -100, amount: Math.round(-100 * rt.price), receipt: null, due: new Date(Date.UTC(2026, 0, 1)), note: '退貨, 折讓單另開' });
  // 待處理
  const tpl = rows.find((x) => x.cust === c(9) && x.date.getUTCMonth() === 0);
  rows.push({ ...tpl, order: '0009701', cost: null, note: '單位成本待財務補' });
  rows.push({ ...tpl, order: '0009702', cust: { ...c(9), taxId: '' }, note: '統編空白' });
  rows.push({ ...tpl, order: '0009703', date: null, note: '日期漏打' });
  rows.push({ ...tpl, order: '0009704', qty: 0, price: null, priceBlank: true, amount: 0, note: '' });
  // 單價空白回推
  rows.forEach((x, i) => { if (i % 53 === 7 && x.qty > 0) x.priceBlank = true; });
  // 備註含逗號、引號、換行
  rows.forEach((x, i) => { if (!x.note && i % 23 === 0) x.note = i % 2 ? '客戶說：「下次一起出」, 請留意' : '包裝要求:\n"每盒貼標"'; });
  rows.sort((a, b) => (a.date ?? 0) - (b.date ?? 0) || a.order.localeCompare(b.order));
  const lines = [HEADER.join(',')];
  rows.forEach((x) => {
    const st = () => (r() < 0.88 ? 'roc' : 'ad');
    const price = x.priceBlank || x.price == null ? '' : thou(x.price);
    lines.push([fmtDate(x.date, st()), x.order, x.cust.code, x.cust.name, x.cust.taxId, x.cust.contact, x.cust.phone, x.cust.email, x.cust.addr, x.sales, x.pno, x.pname, String(x.qty), x.unit, price, x.cost == null ? '' : x.cost, thou(x.amount), fmtDate(x.due, st()), fmtDate(x.receipt, st()), x.note].map(csvField).join(','));
  });
  writeFileSync(join(HERE, 'blindB.csv'), lines.join('\n') + '\n', 'utf8');
  return lines.length - 1;
}

console.log('A rows', fileA(), 'B rows', fileB());
