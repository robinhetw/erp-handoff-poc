/**
 * V1 階段 1：假資料規格檢查（B3）。
 * 獨立實作：不 require scripts/generate-data.js 的任何程式碼，自己解析 CSV、自己算。
 */
'use strict';
const { execFileSync } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

function parseCsv(text) {
  const rows = []; let f = [], c = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (q) { if (ch === '"') { if (text[i + 1] === '"') { c += '"'; i++; } else q = false; } else c += ch; }
    else if (ch === '"') q = true;
    else if (ch === ',') { f.push(c); c = ''; }
    else if (ch === '\n') { f.push(c.replace(/\r$/, '')); rows.push(f); f = []; c = ''; }
    else c += ch;
  }
  if (c || f.length) { f.push(c); rows.push(f); }
  return rows;
}
const fw = (x) => x.replace(/[０-９]/g, (d) => '０１２３４５６７８９'.indexOf(d));
const toD = (x) => { if (!x) return null; let [y, m, d] = x.trim().split('/').map(Number); if (y < 1911) y += 1911; return Date.UTC(y, m - 1, d); };
const ubnValid = (u) => {
  const w = [1, 2, 1, 2, 1, 2, 4, 1]; let s = 0;
  for (let i = 0; i < 8; i++) { const p = +u[i] * w[i]; s += Math.floor(p / 10) + (p % 10); }
  const ok = (m) => s % m === 0 || (u[6] === '7' && (s + 1) % m === 0);
  return ok(10) || ok(5);
};
const sha = (buf) => crypto.createHash('sha256').update(buf).digest('hex').slice(0, 16);

exports.run = async (ctx) => {
  // 可用環境變數指定其他 CSV（用於「檢查程式本身」的變異測試）
  const csvPath = process.env.V1_DATA_CSV || path.join(ctx.root, 'data/erp-sample.csv');
  const raw = fs.readFileSync(csvPath);
  const s = raw.toString('utf8');
  const rows = parseCsv(s.replace(/^\uFEFF/, ''));
  const head = rows.shift();
  const key = ctx.read('docs/answer-key.md');

  // 答案檔各節（單號|品號）
  const sections = {}; let cur = null;
  for (const line of key.split('\n')) {
    // 以整行標題當 key（初版只取到第一個「（」，導致「（雜訊）」沒被排除）
    const h = line.match(/^### (.+)（\d+ 筆）$/); if (h) { cur = h[1]; sections[cur] = []; continue; }
    const m = line.match(/^\| (0\d+) \| (\S*) \|/); if (m && cur) sections[cur].push(`${m[1]}|${m[2]}`);
  }

  // ---- 數量規格 ----
  const ubns = [...new Set(rows.map((r) => r[4].trim()).filter(Boolean))];
  const months = new Set(rows.map((r) => { const d = new Date(toD(r[0])); return `${d.getUTCFullYear()}-${d.getUTCMonth() + 1}`; }));
  ctx.check('欄名 20 欄且順序正確', head.length === 20 && head[0].replace(/^\uFEFF/, '') === '單據日期' && head[19] === '備註');
  ctx.check('每列 20 欄', rows.every((r) => r.length === 20));
  ctx.check(`列數 ≥ 300（${rows.length}）`, rows.length >= 300);
  ctx.check(`法人 ≥ 30（${ubns.length}）`, ubns.length >= 30);
  ctx.check(`月份 ≥ 3（${months.size}）`, months.size >= 3);

  // ---- 輸入規格（髒資料） ----
  ctx.check('UTF-8 BOM', s.charCodeAt(0) === 0xfeff);
  ctx.check('民國年與西元混用', rows.some((r) => /^1\d\d\//.test(r[0])) && rows.some((r) => /^20\d\d\//.test(r[0])));
  ctx.check('全形數字數量', rows.some((r) => /[０-９]/.test(r[12])));
  ctx.check('統編有前導零', ubns.some((u) => u.startsWith('0')));
  ctx.check('訂單單號有前導零', rows.some((r) => r[1].startsWith('0')));
  ctx.check('同統編多個客戶代號', ubns.some((u) => new Set(rows.filter((r) => r[4].trim() === u).map((r) => r[2])).size > 1));
  ctx.check('單價空值（可回推）', rows.some((r) => r[14] === '' && fw(r[12]) !== '0'));
  ctx.check('數量為零且單價空白（應待處理）', rows.some((r) => r[14] === '' && fw(r[12]) === '0'));
  ctx.check('統編空白（應待處理）', rows.some((r) => r[4].trim() === ''));
  ctx.check('欄位空白值存在', rows.some((r) => r.some((v) => v === '')));
  ctx.check('負數量（退貨）', rows.some((r) => r[12].startsWith('-')));
  ctx.check('髒資料種類 ≥ 5（答案檔）', Object.keys(sections).filter((k) => k.startsWith('D')).length + 2 >= 5, '另含 D1 BOM、D4 前導零兩種');

  // ---- 合成資料規範 ----
  ctx.check('統編全部檢查碼無效', ubns.every((u) => !ubnValid(u)));
  ctx.check('Email 全部 .example', rows.every((r) => r[7].endsWith('.example')));
  ctx.check('公司與聯絡人名稱明顯為測試', rows.every((r) => r[3].includes('測試') && r[5].includes('測試')));
  ctx.check('地址為虛構路名', rows.every((r) => /(測試|範例|虛構)/.test(r[8])));
  ctx.check('答案檔註明虛構測試資料', key.includes('虛構測試資料'));

  // ---- 內部一致性 ----
  ctx.check('未稅金額 = 數量 × 單價', rows.filter((r) => r[14] !== '').every((r) => Math.abs(+fw(r[12]) * +r[14] - +r[16].replace(/,/g, '')) <= 0.01));
  ctx.check('收款日不早於單據日', rows.every((r) => !r[18] || toD(r[18]) >= toD(r[0])));
  ctx.check('到期日不早於單據日', rows.every((r) => toD(r[17]) >= toD(r[0])));
  const keys = rows.map((r) => `${r[1]}|${r[10]}`);
  ctx.check('單號＋品號唯一（答案檔可定位）', new Set(keys).size === rows.length);
  const fmtByOrder = {};
  for (const r of rows) (fmtByOrder[r[1]] = fmtByOrder[r[1]] || new Set()).add(/^1\d\d\//.test(r[0]));
  ctx.check('同一張單日期格式一致', Object.values(fmtByOrder).every((x) => x.size === 1));

  // ---- 答案檔對照 ----
  const all = new Set(keys);
  const missing = Object.entries(sections).flatMap(([k, l]) => l.filter((x) => !all.has(x)).map((x) => `${k}:${x}`));
  ctx.check('答案檔每一筆都在 CSV 找得到', missing.length === 0, missing.slice(0, 3).join(', '));
  const anomalies = Object.keys(sections).filter((k) => k.startsWith('A') && !k.includes('雜訊'));
  const anomalyKinds = new Set(anomalies.map((k) => k.slice(0, 2)));
  ctx.check(`業務異常 ≥ 3（${anomalyKinds.size} 種：${[...anomalyKinds].join('、')}）`, anomalyKinds.size >= 3);
  const pollute = ['D7_數量為零且單價空白', 'D8_統編空白', 'D11_單位成本空白'];
  ctx.check('異常列未被「無法計算」髒資料污染', !anomalies.some((a) => pollute.some((d) => (sections[d] || []).some((x) => sections[a].includes(x)))));

  // A1 毛利率依題目口徑重算
  const a1 = key.match(/A1 毛利率逐月下滑\*\*：.*?統編 (\d+)/);
  if (a1) {
    const m = {};
    for (const r of rows) {
      if (r[4].trim() !== a1[1]) continue;
      const k = new Date(toD(r[0])).getUTCMonth() + 1;
      m[k] = m[k] || [0, 0]; m[k][0] += +r[16].replace(/,/g, ''); m[k][1] += +fw(r[12]) * +r[15];
    }
    const gm = Object.keys(m).sort((a, b) => a - b).map((k) => (m[k][0] - m[k][1]) / m[k][0]);
    ctx.check('A1 毛利率逐月下滑（依題目口徑）', gm.every((v, i) => i === 0 || v < gm[i - 1]), gm.map((v) => (v * 100).toFixed(1) + '%').join(' → '));
  } else ctx.check('A1 能從答案檔找到統編', false);

  // ---- 可重現性 ----
  const tmp = path.join(require('os').tmpdir(), `regen-${process.pid}.csv`);
  execFileSync(process.execPath, [path.join(ctx.root, 'scripts/generate-data.js'), '--out', tmp, '--no-key'], { stdio: 'ignore' });
  if (process.env.V1_DATA_CSV) ctx.pending('同 seed 重跑結果完全一致', '變異測試模式略過');
  else ctx.check('同 seed 重跑結果完全一致', sha(fs.readFileSync(tmp)) === sha(raw));
  fs.unlinkSync(tmp);

  // ---- 第 1 輪 V2 審查後新增（防止回歸）：依題目口徑獨立重算，對照答案檔的預期值 ----
  const num = (x) => +String(x).replace(/,/g, '');
  const CUT = Date.UTC(2026, 10, 30);
  const isPend = (r) => r[4].trim() === '' || r[15] === '' || (fw(r[12]) === '0' && r[14] === '');
  const valid = rows.filter((r) => !isPend(r) && toD(r[0]) <= CUT);
  const ymOf = (r) => { const d = new Date(toD(r[0])); return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`; };
  const agg = {}; const tot = {};
  for (const r of valid) {
    const u = r[4].trim(), k = ymOf(r), rev = num(r[16]), cost = +fw(r[12]) * +r[15];
    agg[u] = agg[u] || {}; agg[u][k] = agg[u][k] || [0, 0]; agg[u][k][0] += rev; agg[u][k][1] += cost;
    tot[k] = tot[k] || [0, 0]; tot[k][0] += rev; tot[k][1] += cost;
  }
  const fmtMoney = (x) => Math.round(x).toLocaleString('en-US');
  const totalOk = Object.entries(tot).every(([k, [rv, c]]) => key.includes(`| ${k} | ${fmtMoney(rv)} | ${fmtMoney(c)} |`));
  ctx.check('答案檔「全公司逐月」收入、成本與獨立重算一致', totalOk);

  const negs = [];
  for (const [u, ms] of Object.entries(agg)) for (const [k, [rv, c]] of Object.entries(ms)) if (rv <= 0 || (rv - c) / rv < 0) negs.push(`${u}|${k}`);
  const sideTable = (key.split('### 副作用')[1] || '').split('###')[0];
  const listedNeg = negs.filter((x) => { const [u, k] = x.split('|'); return sideTable.includes(`（${u}） | ${k} |`); });
  ctx.check(`負毛利或收入≤0 的客戶×月都列在答案檔（${listedNeg.length}/${negs.length}）`, listedNeg.length === negs.length);

  const below = valid.filter((r) => { const q = +fw(r[12]); const pr = r[14] !== '' ? +r[14] : num(r[16]) / q; return q > 0 && pr < +r[15]; });
  const a3 = key.match(/A3 低於成本訂單集中在單一業務\*\*：依口徑共 (\d+) 筆/);
  ctx.check(`低於成本筆數與答案檔一致（獨立重算 ${below.length}）`, a3 && +a3[1] === below.length, a3 ? `答案檔 ${a3[1]}` : '答案檔找不到');
  const byRep = {}; for (const r of below) byRep[r[9]] = (byRep[r[9]] || 0) + 1;
  const topRep = Object.entries(byRep).sort((a, b) => b[1] - a[1])[0];
  ctx.check('低於成本明顯集中在單一業務（≥ 總數一半）', topRep && topRep[1] * 2 >= below.length, `${topRep[0]} ${topRep[1]} 筆`);

  const od = {};
  for (const r of valid) {
    const amt = num(r[16]); if (amt <= 0) continue;
    const paid = toD(r[18]), due = toD(r[17]);
    if ((paid === null || paid > CUT) && due < CUT) { const u = r[4].trim(); od[u] = od[u] || [0, 0, 0]; od[u][0]++; od[u][1] += amt; od[u][2] = Math.max(od[u][2], Math.round((CUT - due) / 86400000)); }
  }
  const odTable = (key.split('### 逾期帳款')[1] || '').split('###')[0];
  // 決策 F 後表格為「客戶｜訂單數｜明細列｜金額｜天數」：明細列數 n 也要對上（訂單數在下方另外檢查）
  const odOk = Object.entries(od).every(([u, [n, a, mx]]) => new RegExp(`（${u}） \\| \\d+ \\| ${n} \\| ${fmtMoney(a).replace(/,/g, ',')} \\| ${mx} \\|`).test(odTable));
  ctx.check(`逾期帳款（${Object.keys(od).length} 家）明細列數、金額、天數與獨立重算一致`, odOk);

  const payByOrder = {};
  for (const r of rows) (payByOrder[r[1]] = payByOrder[r[1]] || new Set()).add(r[18]);
  ctx.check('同一張單只有一個收款日（一次收齊）', Object.values(payByOrder).every((x) => x.size === 1));
  const seqs = rows.map((r) => +r[1].slice(-4));
  ctx.check('訂單流水號依日期遞增', seqs.every((v, i) => i === 0 || v >= seqs[i - 1]));

  const dupU = ubns.find((u) => new Set(rows.filter((r) => r[4].trim() === u).map((r) => r[2])).size > 1);
  const variants = [...new Set(rows.filter((r) => r[4].trim() === dupU).map((r) => r[3].replace(/\s+/g, '')))];
  ctx.check('同統編的名稱寫法不只是空白差異', variants.length > 1, variants.join(' ／ '));

  const returnsOk = rows.filter((r) => +fw(r[12]) < 0).every((ret) => rows.some((s2) => s2[4].trim() === ret[4].trim() && s2[10] === ret[10] && +fw(s2[12]) >= -+fw(ret[12]) && toD(s2[0]) < toD(ret[0])));
  ctx.check('每筆退貨都對應同客戶、同品號、數量足夠的先前出貨', returnsOk);

  // ---- 第 2 輪 V2 審查後新增 ----
  // 決策 D 毛利異常：獨立重算並對照答案檔
  const monthsSorted = [...new Set(valid.map(ymOf))].sort();
  const flagsCalc = [];
  for (const [u, ms] of Object.entries(agg)) monthsSorted.forEach((k, i) => {
    const cur = ms[k]; if (!cur || cur[0] <= 0) return;
    const g = (cur[0] - cur[1]) / cur[0];
    const prev = i > 0 ? ms[monthsSorted[i - 1]] : null;
    const pg = prev && prev[0] > 0 ? (prev[0] - prev[1]) / prev[0] : null;
    if ((pg !== null && (pg - g) * 100 >= 5) || g < 0) flagsCalc.push(`${u}|${k}`);
  });
  const flagTable = (key.split('### 毛利異常')[1] || '').split('###')[0];
  const flagListed = flagsCalc.filter((x) => { const [u, k] = x.split('|'); return flagTable.includes(`（${u}） | ${k} |`); });
  const flagRows = flagTable.split('\n').filter((l) => /^\| .+（\d{8}） \| \d{4}-\d{2} \|/.test(l)).length;
  ctx.check(`答案檔「毛利異常」與決策 D 獨立重算一致（${flagListed.length}/${flagsCalc.length}，答案檔 ${flagRows} 列）`, flagListed.length === flagsCalc.length && flagRows === flagsCalc.length);
  const a1u = a1 && a1[1];
  ctx.check('A1 客戶至少一個月被決策 D 標出', flagsCalc.some((x) => x.startsWith(`${a1u}|`)));

  // 逾期以訂單計（決策 F），A2 必須是逾期金額第一名，且 A1、A4 主角不逾期
  const odOrders = {};
  for (const r of valid) {
    const amt = num(r[16]); if (amt <= 0) continue;
    const paid = toD(r[18]), due = toD(r[17]);
    if ((paid === null || paid > CUT) && due < CUT) { const u = r[4].trim(); (odOrders[u] = odOrders[u] || new Set()).add(r[1]); }
  }
  const odByOrder = Object.entries(od).every(([u, [, a, mx]]) => odTable.includes(`（${u}） | ${odOrders[u].size} | `) && odTable.includes(`| ${fmtMoney(a)} | ${mx} |`));
  ctx.check('答案檔逾期筆數以訂單計，且與獨立重算一致', odByOrder);
  const a2u = (key.match(/A2 帳款長期未收\*\*：.*?統編 (\d+)/) || [])[1];
  const a4u = (key.match(/A4 大額退貨\*\*：.*?統編 (\d+)/) || [])[1];
  const odRank = Object.entries(od).sort((x, y) => y[1][1] - x[1][1]);
  ctx.check('A2 客戶是逾期金額第一名（不被其他異常蓋過）', odRank[0] && odRank[0][0] === a2u, odRank[0] ? `第一名 ${odRank[0][0]}` : '');
  ctx.check('A1、A4 主角客戶沒有逾期（異常不互相干擾）', !od[a1u] && !od[a4u]);
  ctx.check('A4 客戶退貨月份收入仍為正', a4u && agg[a4u] && agg[a4u]['2026-10'] && agg[a4u]['2026-10'][0] > 0);

  // 擬真：金額為整數元；到期日為月底（月結）
  ctx.check('未稅金額全部為整數元', rows.every((r) => Number.isInteger(num(r[16]))));
  ctx.check('帳款到期日全部是月底（月結 N 天）', rows.every((r) => { const d = new Date(toD(r[17])); return new Date(d.getTime() + 86400000).getUTCDate() === 1; }));

  const readme = ctx.exists('README.md') ? ctx.read('README.md') : '';
  ctx.check('README 註明虛構資料', /所有資料皆為虛構/.test(readme) && /\.example/.test(readme));
  ctx.pending('四個異常依完整口徑能被網站抓出', '由階段 3 盲測（stage3-blind）以答案檔逐項比對；A4 大額退貨不在必要報表清單（第 3 輪 V2 建議已記錄）');
  ctx.pending('Excel 實際開啟顯示（前導零）', '需使用者目視確認');
};
