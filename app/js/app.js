// 畫面控制。所有資料只存在這個模組的變數裡（不寫 localStorage、不下載、不連網）。
import { parseCsv, fmtDate } from './parse.js';
import { cleanRows } from './clean.js';
import { defaultCutoff, computeReport, buildEntities } from './calc.js';
import { buildPseudonyms } from './pseudo.js';
import { buildHandoffTables, collectRawValues, leakCheck, renderHandoff, handoffFlagView } from './handoff.js';
import { restoreText } from './restore.js';

const $ = (id) => document.getElementById(id);
let state = null; // { cleaned, entities, pseudo, raw, cutoff }

/** 建立元素；文字一律走 textContent */
function el(tag, props = {}, children = []) {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === 'text') n.textContent = v;
    else if (k === 'class') n.className = v;
    else n.setAttribute(k, v);
  }
  for (const c of [].concat(children)) if (c != null) n.append(typeof c === 'string' ? document.createTextNode(c) : c);
  return n;
}
const money = (n) => Math.round(n).toLocaleString('en-US');
const pct = (m) => (m === null ? '不適用' : `${(m * 100).toFixed(1)}%`);

function table(head, rows, opts = {}) {
  return el('div', { class: 'tablewrap' }, el('table', opts.cls ? { class: opts.cls } : {}, [
    el('thead', {}, el('tr', {}, head.map((h) => el('th', { text: h })))),
    el('tbody', {}, rows.length ? rows.map((r) => el('tr', {}, r.map((c) => el('td', { text: String(c) }))))
      : el('tr', {}, el('td', { colspan: String(head.length), class: 'empty', text: '（無）' }))),
  ]));
}
const block = (title, note, content) => el('section', { class: 'block' }, [el('h3', { text: title }), note ? el('p', { class: 'hint', text: note }) : null, content]);

// ---- 上傳 ----
async function readFile(file) {
  const buf = await file.arrayBuffer();
  let text = new TextDecoder('utf-8').decode(buf);
  if (text.includes('\uFFFD')) {
    // 台灣 ERP 常匯出 Big5：UTF-8 解不開時改用 Big5
    try { const b = new TextDecoder('big5').decode(buf); if (!b.includes('\uFFFD')) text = b; } catch { /* 瀏覽器不支援 Big5 時維持 UTF-8 */ }
  }
  return text;
}

async function onFile(file) {
  const msg = $('upload-msg');
  msg.className = 'msg';
  if (!file) return;
  if (!/\.csv$/i.test(file.name)) { msg.textContent = '請上傳 .csv 檔（Excel 請先「另存為 CSV UTF-8」）。'; msg.classList.add('err'); return; }
  if (file.size > 20 * 1024 * 1024) { msg.textContent = '檔案超過 20 MB，POC 先不處理這麼大的檔案。'; msg.classList.add('err'); return; }
  const cleaned = cleanRows(parseCsv(await readFile(file)));
  if (!cleaned.ok) { msg.textContent = cleaned.error; msg.classList.add('err'); reset(false); return; }
  if (!cleaned.records.length) { msg.textContent = '沒有任何可以計算的資料列，請檢查檔案內容。'; msg.classList.add('err'); reset(false); return; }

  const entities = buildEntities(cleaned.records);
  const allRows = [...cleaned.records, ...cleaned.pending.map((p) => p.rec)];
  const rawValues = [...new Set(allRows.flatMap((r) => Object.values(r.raw).map((v) => String(v).trim())))];
  const raw = collectRawValues(cleaned.records, cleaned.pending);
  let pseudo;
  try { pseudo = buildPseudonyms(entities, cleaned.records, rawValues, raw.texts); }
  catch (e) { msg.textContent = e.message; msg.classList.add('err'); reset(false); return; }
  clearRestore(); // 換檔後代號對照表不同，上一份的回覆與還原結果不能留在畫面上
  state = { cleaned, entities, pseudo, raw, cutoff: defaultCutoff(cleaned.records, cleaned.pending) };
  msg.textContent = `已讀取 ${file.name}：${cleaned.records.length + cleaned.pending.length} 列明細。`;
  msg.classList.add('ok');
  $('cutoff').value = fmtDate(state.cutoff);
  $('clear').hidden = false;
  for (const id of ['step-report', 'step-handoff', 'step-restore']) $(id).hidden = false;
  refresh();
}

/** 清空第 4 區：貼上的回覆、還原結果、還原訊息 */
function clearRestore() {
  $('reply').value = '';
  $('restored').replaceChildren();
  $('restore-msg').textContent = ''; $('restore-msg').className = 'msg';
}

function reset(clearMsg = true) {
  state = null;
  for (const id of ['step-report', 'step-handoff', 'step-restore']) $(id).hidden = true;
  for (const id of ['report', 'cards']) $(id).replaceChildren();
  clearRestore();
  $('handoff').value = ''; $('file').value = '';
  $('clear').hidden = true;
  if (clearMsg) { $('upload-msg').textContent = '資料已清除。'; $('upload-msg').className = 'msg'; }
}

// ---- 報表與交接包 ----
function refresh() {
  const { cleaned, entities, pseudo, raw, cutoff } = state;
  const report = computeReport(cleaned.records, cutoff);
  const name = (ubn) => entities.get(ubn).displayName;
  const code = (ubn) => pseudo.customerByUbn.get(ubn);
  const excluded = cleaned.records.length - report.inScopeCount;

  const overdueTotal = [...report.overdue.values()].reduce((s, o) => s + o.amount, 0);
  $('cards').replaceChildren(
    ...[
      ['納入計算', `${report.inScopeCount} 列`],
      ['待處理', `${cleaned.pending.length} 列`],
      ['毛利異常', `${report.flags.length} 筆`],
      ['逾期客戶', `${report.overdue.size} 家 / ${money(overdueTotal)} 元`],
      ['低於成本', `${report.belowCost.length} 列`],
    ].map(([k, v]) => el('div', { class: 'card' }, [el('span', { text: k }), el('strong', { text: v })])),
  );

  const parts = [];
  if (excluded) parts.push(el('p', { class: 'msg warn', text: `有 ${excluded} 列的單據日期晚於基準日，未納入計算。` }));

  parts.push(block('全公司逐月', null, table(['月份', '收入', '成本', '毛利', '毛利率'],
    report.months.map((k) => { const t = report.total[k]; return [k, money(t.rev), money(t.cost), money(t.rev - t.cost), pct(t.margin)]; }))));

  parts.push(block('毛利異常', '規則：較前月下降 ≥ 5 個百分點，或當月毛利率為負。「交接包」欄：樣本少（有效筆數少於 3）的月份不列代號，只在交接包給筆數；前月樣本少時，交接包不寫「較前月降」。', table(['客戶', '代號', '月份', '毛利率', '觸發規則', '交接包'],
    report.flags.map((f) => { const v = handoffFlagView(report, f);
      return [name(f.ubn), code(f.ubn), f.month, pct(f.margin), f.why.join('、'), v.listed ? `列出：${v.rules.join('；')}` : '只計筆數（當月或前月樣本少）']; }))));

  parts.push(block('逾期應收', '筆數以訂單計；收款日期空白或晚於基準日視為未收。', table(['客戶', '代號', '逾期訂單', '明細列', '逾期金額', '最長逾期天數'],
    [...report.overdue.values()].sort((a, b) => b.amount - a.amount).map((o) => [name(o.ubn), code(o.ubn), o.orders.size, o.lines, money(o.amount), o.maxDays]))));

  parts.push(block('低於成本出貨', '單價（空白時以 未稅金額÷數量 回推）低於單位成本的出貨列。', table(['日期', '訂單', '客戶', '業務員', '品名', '數量', '單價', '單位成本', '虧損'],
    report.belowCost.map(({ rec: r, loss }) => [fmtDate(r.date), r.orderNo, name(r.ubn), r.rep || '（未指定）', r.pname, r.qty, `${+r.price.toFixed(2)}${r.priceSource === 'derived' ? '（回推）' : ''}`, r.cost, money(loss)]))));

  parts.push(block('待處理（未納入任何計算）', '這些列缺少必要資訊，請回 ERP 補正後重新匯出。', table(['檔案列號', '訂單', '原因'],
    cleaned.pending.map((p) => [p.line, p.orderNo || '—', p.reasons.join('；')]))));

  // 資料品質提示
  const notes = [];
  for (const e of entities.values()) if (e.names.size > 1) notes.push(['重複建檔', `${code(e.ubn)}：同一統編有 ${e.names.size} 種名稱寫法（${[...e.names.keys()].map((n) => `「${n}」`).join('、')}），報表以「${e.displayName}」顯示。`]);
  const codeMap = new Map();
  for (const r of cleaned.records) { if (!r.code) continue; const s = codeMap.get(r.code) || new Set(); s.add(r.ubn); codeMap.set(r.code, s); }
  for (const [c, s] of codeMap) if (s.size > 1) notes.push(['代號衝突', `ERP 客戶代號「${c}」對到 ${s.size} 個統編，已依統編分開計算。`]);
  if (cleaned.warnings.amountMismatch.length) notes.push(['金額不一致', `${cleaned.warnings.amountMismatch.length} 列的 數量×單價 與未稅金額不符（收入以未稅金額為準）：列 ${cleaned.warnings.amountMismatch.map((r) => r.line).join('、')}。`]);
  const soon = Date.now() + 62 * 86400000;
  const future = cleaned.records.filter((r) => r.date > soon);
  if (future.length) notes.push(['日期可疑', `${future.length} 列單據日期晚於今天兩個月以上（可能是年份打錯，例如 2062），會影響預設結帳基準日：列 ${future.map((r) => r.line).join('、')}。`]);
  if (cleaned.warnings.ubnPadded.length) notes.push(['統編補零', `${cleaned.warnings.ubnPadded.length} 列統編不足 8 碼，已在左邊補 0（可能是 Excel 去掉前導零，也可能是少打一碼，請抽查）：${cleaned.warnings.ubnPadded.slice(0, 10).map((w) => `列 ${w.line}「${w.from}」→「${w.to}」`).join('、')}${cleaned.warnings.ubnPadded.length > 10 ? '…' : ''}。`]);
  if (cleaned.warnings.dueMissing.length) notes.push(['到期日空白或無法辨識', `${cleaned.warnings.dueMissing.length} 列沒有帳款到期日，無法判定逾期：列 ${cleaned.warnings.dueMissing.map((r) => r.line).join('、')}。`]);
  parts.push(block('資料品質提示', null, table(['類型', '說明'], notes)));

  // 客戶逐月（摺疊）
  const custRows = [];
  for (const e of [...report.byEntity.values()].sort((a, b) => code(a.ubn).localeCompare(code(b.ubn)))) {
    for (const k of report.months) {
      const c = e.m[k]; if (!c) continue;
      custRows.push([code(e.ubn), name(e.ubn), k, money(c.rev), pct(c.margin), c.changePp === null ? '—' : c.changePp.toFixed(1), c.effective]);
    }
  }
  parts.push(el('details', { class: 'block' }, [el('summary', { text: `各客戶逐月明細（${custRows.length} 列）` }),
    table(['代號', '客戶', '月份', '收入', '毛利率', '較前月（百分點）', '有效筆數'], custRows)]));
  $('report').replaceChildren(...parts);

  // 交接包：組表 → 自檢 → 輸出
  const tables = buildHandoffTables(report, pseudo, cleaned.pending);
  const lc = leakCheck(tables, raw);
  const lm = $('leak-msg');
  if (lc.blocked) {
    $('handoff').value = '';
    $('copy').disabled = true;
    lm.className = 'msg err';
    lm.textContent = `外洩自檢擋下了交接包：資料區出現 ${lc.textHits} 個原始文字值。這代表程式有錯，請勿手動貼出報表，並回報問題。`;
  } else {
    $('handoff').value = renderHandoff(tables, report);
    $('copy').disabled = false;
    lm.className = 'msg ok';
    const fixes = lc.moneyHidden;
    lm.textContent = `✅ 外洩自檢通過：交接包資料區沒有任何原始名稱、統編、聯絡資訊或品名。${fixes ? `另有 ${fixes} 格金額剛好等於或可推回某個單價／成本，已改為「不提供（自檢）」。` : ''}`;
  }
  $('copy-msg').textContent = '';
}

// ---- 事件 ----
$('file').addEventListener('change', (e) => onFile(e.target.files[0]));
const drop = $('drop');
drop.addEventListener('dragover', (e) => { e.preventDefault(); drop.classList.add('over'); });
drop.addEventListener('dragleave', () => drop.classList.remove('over'));
drop.addEventListener('drop', (e) => { e.preventDefault(); drop.classList.remove('over'); onFile(e.dataTransfer.files[0]); });
$('clear').addEventListener('click', () => reset());
$('cutoff').addEventListener('change', (e) => {
  if (!state || !e.target.value) return;
  const [y, m, d] = e.target.value.split('-').map(Number);
  state.cutoff = Date.UTC(y, m - 1, d);
  refresh();
});
$('copy').addEventListener('click', async () => {
  const ta = $('handoff');
  try { await navigator.clipboard.writeText(ta.value); } catch { ta.select(); document.execCommand('copy'); }
  $('copy-msg').textContent = '已複製。貼到 Claude 或 ChatGPT 後，把回覆貼回下方第 4 步。';
});
$('restore').addEventListener('click', () => {
  if (!state) return;
  const { segments, restored, unknown } = restoreText($('reply').value, state.pseudo);
  $('restored').replaceChildren(...segments.map((s) => (s.code
    ? el('mark', { class: s.unknown ? 'unknown' : 'hit', title: s.unknown ? `${s.code}：交接包裡沒有這個代號` : s.code, text: s.unknown ? `${s.code}（⚠ 交接包沒有此代號）` : s.text })
    : document.createTextNode(s.text))));
  const m = $('restore-msg');
  m.className = unknown.length ? 'msg warn' : 'msg ok';
  m.textContent = `還原 ${restored} 處代號。${unknown.length ? `⚠ AI 回覆裡有交接包沒有的代號：${unknown.join('、')}。請確認是 AI 編造的代號，還是其他編號（例如型號）。` : ''}`;
});
