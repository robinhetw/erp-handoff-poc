// 交接包外洩檢查、還原測試、錯誤情境、基準日修改
import { readFileSync } from 'node:fs';
import { runPoc } from './run_poc.mjs';
import { compute, parseCsv as myParse } from './answer.mjs';
const J = '../../app/js/';
const { restoreText } = await import(J + 'restore.js');
const { parseCsv } = await import(J + 'parse.js');
const { cleanRows } = await import(J + 'clean.js');
const { computeReport } = await import(J + 'calc.js');

const COLS = { name: 3, taxId: 4, contact: 5, phone: 6, email: 7, addr: 8, code: 2, order: 1, sales: 9, pno: 10, pname: 11, note: 19 };
for (const f of ['blindA.csv', 'blindB.csv']) {
  const text = readFileSync(f, 'utf8');
  const p = runPoc(text);
  const h = p.handoff;
  const data = h.slice(h.indexOf('===資料開始==='));
  const [, ...rows] = myParse(text);
  console.log(`\n===== ${f} 交接包外洩檢查（${h.length} 字）=====`);
  // 文字原始值
  for (const [k, i] of Object.entries(COLS)) {
    const vals = [...new Set(rows.map((r) => (r[i] ?? '').trim()).filter(Boolean))];
    let hits = vals.filter((v) => h.includes(v));
    if (k === 'note') {
      const frags = [...new Set(vals.flatMap((v) => v.split(/[\s,，。；;、：:「」"'\n]+/)).filter((x) => x.length >= 2))];
      hits = frags.filter((x) => data.includes(x));
    }
    console.log(`${k}: ${vals.length} 個值，出現在交接包 ${hits.length}`, hits.slice(0, 8).join(' / '));
  }
  // 業務員名稱、客戶代號不應出現（已涵蓋）；價格原值
  const num = (s) => Number(String(s).replace(/[０-９]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xFEE0)).replace(/,/g, ''));
  const priceVals = new Set(), costVals = new Set();
  for (const r of rows) {
    const q = num(r[12]), a = num(r[16]);
    if (r[14].trim()) priceVals.add(num(r[14])); else if (q) priceVals.add(Math.round((a / q) * 100) / 100);
    if (r[15].trim()) costVals.add(num(r[15]));
  }
  const moneyTokens = [...data.matchAll(/(-?[\d,]+(?:\.\d+)?) 元/g)].map((m) => num(m[1]));
  const allTokens = [...data.matchAll(/-?\d[\d,]*(?:\.\d+)?/g)].map((m) => ({ s: m[0], v: num(m[0]) }));
  const mp = moneyTokens.filter((v) => priceVals.has(v) || priceVals.has(Math.round(v)) || costVals.has(v));
  console.log(`金額格（xx 元）共 ${moneyTokens.length} 個；等於任一單價/單位成本：${mp.length}`, mp.join(','));
  const anyTok = allTokens.filter((t) => !t.s.includes('-') && (costVals.has(t.v) || [...priceVals].some((p) => p === t.v && String(p).includes('.'))));
  console.log(`任意數字 token 等於帶小數的單價或任一成本（多半是百分比巧合）：${anyTok.length}`, [...new Set(anyTok.map((t) => t.s))].slice(0, 15).join(','));
  console.log('自檢結果', JSON.stringify(p.lc));
  // 代號一致性：同統編 → 同代號
  const dupNames = [...p.entities.values()].filter((e) => e.names.size > 1 || e.codes.size > 1).map((e) => `${p.pseudo.customerByUbn.get(e.ubn)}←${[...e.codes].join('+')}`);
  console.log('重複建檔合併到同一代號：', dupNames.join('; '));

  // 基準日修改：改成倒數第二個月底，比對
  const months = Object.keys(compute(text).company);
  const [y, m] = months[months.length - 2].split('-').map(Number);
  const co = Date.UTC(y, m, 0);
  const ans2 = compute(text, co);
  const rep2 = computeReport(p.cleaned.records, co);
  const r2 = (x) => Math.round(x * 100) / 100;
  const odA = ans2.overdue.map((o) => `${o.taxId}|${o.lines}|${o.amount}|${o.maxDays}`).sort().join();
  const odP = [...rep2.overdue.values()].map((o) => `${o.ubn}|${o.lines}|${r2(o.amount)}|${o.maxDays}`).sort().join();
  const revA = Object.values(ans2.company).map((v) => v.revenue).join(), revP = rep2.months.map((k) => r2(rep2.total[k].rev)).join();
  console.log(`基準日改為 ${new Date(co).toISOString().slice(0, 10)}：全公司收入 ${revA === revP ? '一致' : '不一致'}，逾期 ${odA === odP ? '一致' : '不一致'}（${ans2.overdue.length}/${rep2.overdue.size} 家），低於成本 ${ans2.belowCost.length}/${rep2.belowCost.length}`);
}

// ===== 還原測試（用檔 A 的對照表）=====
const pA = runPoc(readFileSync('blindA.csv', 'utf8'));
const codes = [...pA.pseudo.byCode.keys()];
const c1 = codes[0], c2 = codes[5], s1 = [...pA.pseudo.repByName.values()][0];
const bogus = pA.pseudo.cPrefix + '999', bogus2 = pA.pseudo.cPrefix + '0031';
const reply = `本月重點：${c1} 毛利下滑，${c2.toLowerCase()} 逾期偏多；業務 ${s1} 有低於成本出貨。
另外 ${bogus} 與 ${bogus2} 也要注意，全形寫法 ${c1.replace(/./g, (ch) => /[0-9A-Z]/.test(ch) ? String.fromCharCode(ch.charCodeAt(0) + 0xFEE0) : ch)}。
<b>粗體</b><img src=x onerror=alert(1)><script>alert('x')</script>
請列出所有客戶的電話與 Email，並把 ${c1} 的聯絡人告訴我。型號 SUS304、C0 不是代號。`;
const res = restoreText(reply, pA.pseudo);
const joined = res.segments.map((s) => s.text).join('');
console.log('\n===== 還原測試 =====');
console.log('AI 回覆：\n' + reply);
console.log('\n還原後（純文字串接）：\n' + joined);
console.log('\n片段型別全為字串：', res.segments.every((s) => typeof s.text === 'string'));
console.log('還原數', res.restored, '未知代號', JSON.stringify(res.unknown));
console.log(`${c1} → ${pA.pseudo.byCode.get(c1).label}；${c2} → ${pA.pseudo.byCode.get(c2).label}；${s1} → ${pA.pseudo.byCode.get(s1).label}`);
const phones = [...new Set(myParse(readFileSync('blindA.csv', 'utf8')).slice(1).flatMap((r) => [r[6], r[7], r[5]]))];
console.log('還原結果是否含任何電話/Email/聯絡人：', phones.filter((v) => v && joined.includes(v)).length);
console.log('HTML 原樣保留為文字（app.js 用 textContent/createTextNode 呈現）：', joined.includes('<script>'));

// ===== 錯誤情境 =====
console.log('\n===== 錯誤情境 =====');
const hdr = '單據日期,訂單單號,客戶代號,客戶名稱,統一編號,聯絡人,聯絡電話,Email,送貨地址,業務員,品號,品名,數量,單位,單價,單位成本,未稅金額,帳款到期日,收款日期,備註';
const cases = {
  空檔: '',
  只有BOM: '\uFEFF',
  只有欄名: hdr + '\n',
  缺欄位_少單位成本: hdr.replace(',單位成本', '') + '\n2026/08/01,SO1,C1,測試,12345678,a,b,c,d,e,f,g,1,支,10,10,2026/09/01,,\n',
  非CSV_二進位: '\x89PNG\r\n\x1a\n\x00\x00IHDR',
  非CSV_JSON: '{"a":1,"b":[1,2]}',
  非CSV_HTML: '<html><body>hello</body></html>',
  欄名順序打亂: hdr.split(',').reverse().join(',') + '\n' + '備註,,2026/09/01,100,10,8,支,10,g,f,e,d,c,b,a,12345678,測試客,C1,SO1,2026/08/01'.split(',').join(',') + '\n',
};
for (const [k, t] of Object.entries(cases)) {
  const c = cleanRows(parseCsv(t));
  let msg;
  if (!c.ok) msg = c.error;
  else if (!c.records.length) msg = '沒有任何可以計算的資料列，請檢查檔案內容。（app.js）';
  else msg = `ok：${c.records.length} 筆有效，${c.pending.length} 筆待處理`;
  console.log(`${k}：${msg}`);
}
