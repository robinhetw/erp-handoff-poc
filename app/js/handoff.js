// AI 交接包：只含代號、比率與彙總。先組成結構化表格 → 外洩自檢 → 才轉成文字。
import { RULES, TEXT_FIELDS_FOR_LEAK } from './config.js';
import { fmtDate } from './parse.js';

const HIDE = '樣本少，不提供';
const SELF_HIDE = '不提供（自檢）';
const fmtMoney = (n) => `${Math.round(n).toLocaleString('en-US')} 元`;
const fmtPct = (m) => (m === null ? '不適用' : `${(m * 100).toFixed(1)}%`);
const fmtPp = (pp) => (pp === null ? '—' : Math.abs(pp) < 0.05 ? '0.0' : `${pp > 0 ? '+' : '−'}${Math.abs(pp).toFixed(1)}`);
const roundTo = (n, unit) => Math.round(n / unit) * unit;

// 儲存格型別：code（代號）、month、money（元）、pct、pp、count、days、flag、label（固定文字）
const C = {
  code: (v) => ({ t: 'code', v }),
  month: (v) => ({ t: 'month', v }),
  money: (v) => ({ t: 'money', v }),
  pct: (v) => ({ t: 'pct', v }),
  pp: (v) => ({ t: 'pp', v }),
  count: (v) => ({ t: 'count', v }),
  days: (v) => ({ t: 'days', v }),
  flag: (v) => ({ t: 'flag', v }),
  label: (v) => ({ t: 'label', v }),
};
const show = (c) => {
  if (c.hidden) return c.hidden;
  switch (c.t) {
    case 'money': return fmtMoney(c.v);
    case 'pct': return fmtPct(c.v);
    case 'pp': return fmtPp(c.v);
    case 'count': return `${c.v}`;
    case 'days': return `${c.v} 天`;
    case 'flag': return c.v ? '是' : '否';
    default: return String(c.v);
  }
};

const RULE_LABEL = { drop: `較前月降 ≥${RULES.marginDropPp} 個百分點`, neg: '當月毛利率為負' };

/**
 * 組出交接包的結構化表格（尚未自檢）。
 */
export function buildHandoffTables(report, pseudo, pendingList) {
  const { months, total, byEntity, flags, overdue, belowCost } = report;
  const code = (ubn) => pseudo.customerByUbn.get(ubn);
  const isSmall = (c) => !c || c.effective < RULES.minSample;
  const flagSet = new Map(flags.map((f) => [`${f.ubn}|${f.month}`, f]));
  const tables = [];

  tables.push({
    title: '全公司逐月（金額四捨五入到萬元）',
    head: ['月份', '收入', '毛利', '毛利率'],
    rows: months.map((k) => {
      const t = total[k];
      return [C.month(k), C.money(roundTo(t.rev, RULES.totalRound)), C.money(roundTo(t.rev - t.cost, RULES.totalRound)), C.pct(t.margin)];
    }),
  });

  const custRows = [];
  const ents = [...byEntity.values()].sort((a, b) => code(a.ubn).localeCompare(code(b.ubn)));
  for (const e of ents) {
    months.forEach((k, i) => {
      const c = e.m[k];
      if (!c) return;
      const small = isSmall(c);
      const prevSmall = i === 0 || isSmall(e.m[months[i - 1]]);
      const rev = C.money(c.rev);
      const mg = C.pct(c.margin);
      if (small) { rev.hidden = HIDE; mg.hidden = HIDE; }
      const pp = C.pp(small || prevSmall ? null : c.changePp);
      const row = [C.code(code(e.ubn)), C.month(k), rev, mg, pp, C.flag(flagSet.has(`${e.ubn}|${k}`))];
      row.meta = { rev: c.rev, margin: c.margin, small };
      custRows.push(row);
    });
  }
  tables.push({ title: '各客戶逐月（樣本少＝有效筆數少於 3）', head: ['客戶代號', '月份', '收入', '毛利率', '較前月（百分點）', '毛利異常'], rows: custRows });

  tables.push({
    title: '毛利異常清單',
    head: ['客戶代號', '月份', '觸發規則'],
    rows: flags.map((f) => [C.code(code(f.ubn)), C.month(f.month),
      C.label([f.why.some((w) => w.startsWith('較前月')) && RULE_LABEL.drop, f.margin < 0 && RULE_LABEL.neg].filter(Boolean).join('；'))])
      .sort((a, b) => a[0].v.localeCompare(b[0].v) || a[1].v.localeCompare(b[1].v)),
  });

  tables.push({
    title: '逾期清單（筆數以訂單計；金額四捨五入到千元）',
    head: ['客戶代號', '逾期筆數（訂單）', '逾期金額', '最長逾期天數'],
    rows: [...overdue.values()].sort((a, b) => b.amount - a.amount).map((o) => {
      const amt = C.money(roundTo(o.amount, RULES.overdueRound));
      if (o.lines < RULES.minSample) amt.hidden = HIDE;
      return [C.code(code(o.ubn)), C.count(o.orders.size), amt, C.days(o.maxDays)];
    }),
  });

  const bcCust = new Map();
  const bcRep = new Map();
  for (const b of belowCost) {
    bcCust.set(b.rec.ubn, (bcCust.get(b.rec.ubn) || 0) + 1);
    const r = bcRep.get(b.rec.rep) || { n: 0, loss: 0 };
    r.n++; r.loss += b.loss; bcRep.set(b.rec.rep, r);
  }
  tables.push({
    title: '低於成本出貨：依客戶（只給筆數，以明細列計）',
    head: ['客戶代號', '筆數'],
    rows: [...bcCust.entries()].sort((a, b) => b[1] - a[1] || code(a[0]).localeCompare(code(b[0]))).map(([u, n]) => [C.code(code(u)), C.count(n)]),
  });
  tables.push({
    title: '低於成本出貨：依業務員（虧損合計＝數量×(單位成本−單價)）',
    head: ['業務代號', '筆數', '虧損合計'],
    rows: [...bcRep.entries()].sort((a, b) => b[1].loss - a[1].loss).map(([rep, r]) => {
      const loss = C.money(r.loss);
      if (r.n < RULES.minSample) loss.hidden = HIDE;
      return [C.code(pseudo.repByName.get(rep)), C.count(r.n), loss];
    }),
  });

  const reasonCount = new Map();
  for (const p of pendingList) reasonCount.set(p.reasons[0], (reasonCount.get(p.reasons[0]) || 0) + 1);
  tables.push({
    title: '待處理（未納入計算）',
    head: ['原因', '筆數'],
    rows: [...reasonCount.entries()].map(([r, n]) => [C.label(r), C.count(n)]),
  });
  return tables;
}

/** 收集上傳檔的原始值，供外洩自檢使用 */
export function collectRawValues(records, pendingList) {
  const all = [...records, ...pendingList.map((p) => p.rec)];
  const texts = new Set();
  const notes = new Set();
  const prices = new Set();
  for (const r of all) {
    for (const k of TEXT_FIELDS_FOR_LEAK) {
      const v = String(r.raw[k] ?? '').trim();
      if (v.length >= 4 && !/^\d{1,6}$/.test(v)) texts.add(v);
    }
    for (const frag of String(r.note || '').split(/[\s,，。；;、：:!！?？()（）「」"'\n\r]+/)) if (frag.trim().length >= 4) notes.add(frag.trim());
    for (const v of [r.priceRaw, r.price, r.cost]) {
      if (typeof v === 'number' && Number.isFinite(v) && v > 0) { prices.add(v); prices.add(Math.round(v)); }
    }
  }
  return { texts: [...texts, ...notes], prices: [...prices] };
}

/**
 * 外洩自檢。會直接修改 tables（把命中的金額格改成「不提供（自檢）」）。
 * @returns {{ blocked: boolean, textHits: number, moneyHidden: number, impliedHidden: number }}
 */
export function leakCheck(tables, raw) {
  const priceSet = new Set(raw.prices.map((p) => Math.round(p * 100)));
  const isPrice = (n) => priceSet.has(Math.round(n * 100));
  let moneyHidden = 0;
  let impliedHidden = 0;

  for (const tb of tables) {
    for (const row of tb.rows) {
      // 1. 顯示出來的金額：數值相等比對
      for (const c of row) {
        if (c.t === 'money' && !c.hidden && isPrice(c.v)) { c.hidden = SELF_HIDE; moneyHidden++; }
      }
      // 2. 隱含值：收入 ×（1 − 毛利率）≈ 成本、收入 × 毛利率 ≈ 毛利。
      //    毛利率顯示到 0.1%，所以推算值的誤差範圍是 收入 × 0.05%；只有誤差範圍 ≤ 1 元時才可能「精確還原」。
      if (row.meta && !row.meta.small && row.meta.margin !== null && !row[2].hidden) {
        const rev = row.meta.rev;
        const m = Math.round(row.meta.margin * 1000) / 1000;
        const hw = rev * 0.0005 + 0.5;
        if (hw <= 1.5) {
          const near = (x) => raw.prices.some((p) => Math.abs(p - x) <= hw);
          if (near(rev * (1 - m)) || near(rev * m)) {
            row[2].hidden = SELF_HIDE; row[3].hidden = SELF_HIDE; row[4] = C.pp(null);
            impliedHidden++;
          }
        }
      }
    }
  }

  // 3. 文字值：只比對資料格（代號、月份、數字、判定），不比對固定標題與提示詞
  const dataText = tables.flatMap((tb) => tb.rows.flatMap((row) => row.filter((c) => c.t !== 'label').map(show))).join('\n');
  const textHits = raw.texts.filter((v) => dataText.includes(v)).length;
  return { blocked: textHits > 0, textHits, moneyHidden, impliedHidden };
}

export const PROMPT = `你是協助中小企業管理部的月結分析助理。以下是本月 ERP 月結的「去識別化彙總」，客戶以 C 開頭代號、業務員以 S 開頭代號表示。
請寫一份給老闆看的月結摘要（300 字以內）與 3 項下一步建議。規則：
1. 只能使用代號，不要猜測或編造任何真實身分。
2. 只能引用下方資料中的數字，不要自行重算或推估；資料寫「不提供」的地方就說「資料不足」。
3. 措辭中性，不指責個人；建議要具體到「誰（代號）、做什麼」。
4. 資料寫「樣本少」代表交易筆數太少，不要據此下結論。`;

/** 把（已自檢的）表格轉成可複製的交接包文字 */
export function renderHandoff(tables, report) {
  const lines = ['【AI 交接包】', PROMPT, '', '===資料開始===',
    `結帳基準日：${fmtDate(report.cutoff)}`,
    `資料期間：${report.months[0] || '—'} ～ ${report.months[report.months.length - 1] || '—'}`];
  for (const tb of tables) {
    lines.push('', `[${tb.title}]`, tb.head.join(' | '));
    if (!tb.rows.length) lines.push('（無）');
    for (const row of tb.rows) lines.push(row.map(show).join(' | '));
  }
  lines.push('===資料結束===');
  return lines.join('\n');
}

export { show as showCell };
